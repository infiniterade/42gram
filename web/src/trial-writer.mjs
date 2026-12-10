// SPDX-License-Identifier: AGPL-3.0-or-later
import { hasDelegation, isBoundFormat } from '../../shared/bound-envelope.mjs';
import { sizeTipCaw } from '../../shared/tip-size.mjs';
// Writing to an Infinite Drive trial anchor from a page on this PC. Shared by
// the post page (/post/) and the IDGRAM screen for CAW NAME TEST, so both
// apply exactly the same checks. The owner signs and sends in their own
// wallet; nothing here holds a key.
//
// Before signing, and again just before sending, everything the event depends
// on is checked against the chain: chain id and genesis, both contracts' code,
// the Indexer lag (at most MAX_LAG blocks with no log in between), the block
// hash, the NFT owner, the commit index and the history. A send whose answer
// is lost stops new sends until the chain shows the outcome (pendingVerdict).
//
// Reads go through this PC's server to the RPC the Indexer reads (`readUrl`,
// see indexer/real-post-trial/chain-reads.mjs), not through the wallet: MetaMask
// keeps its block number for about 20 s, which on a ~5 s chain made the page
// stop with "the wallet has not received the latest block". The wallet is used
// to check it is on Infinite Drive (chain id and genesis), to sign and to send.
import { BrowserProvider, Contract, Interface, JsonRpcProvider, getAddress, getBytes, keccak256 } from 'ethers';
import { decode as decodeCbor, encode as encodeCbor } from '@ipld/dag-cbor';
import { accountHistory, deriveWriteContext } from './protocol.mjs';
import { signMainnetEvent } from './mainnet-trial-signature.mjs';
import { gapVerdict, pendingVerdict } from './trial-guards.mjs';
import { SKIP_REASONS, anchorV3Interface, anchorV4Interface, anchorV4BoundInterface, handedVerdict, itemOf, keptItem, skippedIn, validatorClient, validatorWords } from './anchor-v3.mjs';
import { costLines, paymentFor, priceOf } from './caw-payments.mjs';
import { covers, isNoCap, notLiveWords, readDelegation } from './posting-key.mjs';
import { T } from './i18n/index.mjs';

// What a check needs from the Indexer: `resync(want(token, ...events))` asks for this CAW NAME's
// history and these events' records (idgram-write, indexer/src/page-views.mjs). A page that reads
// the whole snapshot (idgram-state) can ignore it.
const want = (token, ...events) => ({ token: token === undefined || token === null ? null : String(token), events: events.filter(Boolean) });

const nftAbi = ['function transferRevision(uint256) view returns(uint64)', 'function ownerOf(uint256) view returns(address)', 'function nameOf(uint256) view returns(string)'];
const anchorAbi = ['function nextCommitIndex(address,uint256) view returns(uint64)', 'function publishEvent(address,uint256,uint64,bytes32,bytes)'];
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const assert = (x, message) => { if (!x) throw new Error(message); };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const SENDING_NOW = T('送り役（バリデーター）がいまチェーンに送っているところなので、やめられません。少し待って「前の送信結果を確認」を押してください。送られた記録は取り消せません。');
const SENT_BEFORE_CANCEL = T('この記録は、送り役（バリデーター）がすでに送っていました。チェーンに記録されています（CAW は、その分とチップが引かれています）。チェーンの記録は取り消せないので、投稿を表示から消したいときは、投稿の「…」→「削除」を使ってください。');
const HAND_BACK_FAILED = T('バリデーターの送信待ちには戻せませんでした（つながらないか、受け付けられませんでした）。少し待って「前の送信結果を確認」を押すか、もう一度「自分で送る」を押してください。');
/** True for "the person said no in the wallet". */
export function isRejection(error) {
  return error?.code === 4001 || error?.code === 'ACTION_REJECTED' || error?.info?.error?.code === 4001;
}

/**
 * The wallet has not allowed this site to ask for this (EIP-1193 4100), for example
 * when the site was connected without 42 Chain among its networks. The wallet
 * refuses before making a transaction, so nothing was sent.
 */
export function isUnauthorized(error) {
  return error?.code === 4100 || error?.info?.error?.code === 4100 || error?.error?.code === 4100;
}
/** The words when the wallet said no to signing an event (nothing was sent). */
export const SIGN_REJECTED = T('MetaMaskで署名が拒否されました。何も送信していません。');

/**
 * The body inside a kept envelope (DAG-CBOR { v, body, auth, sig }), checked
 * against the body digest its signature covers, so signing it again cannot
 * change what was written.
 */
export function bodyOfEnvelope(envelopeHex, bodyDigest) {
  let decoded;
  try { decoded = decodeCbor(getBytes(envelopeHex)); } catch { decoded = null; }
  const body = decoded?.body;
  assert(body && typeof body === 'object' && same(keccak256(encodeCbor(body)), bodyDigest),
    T('送信待ちの記録の中身を読み取れません。「送るのをやめる」を押してから、もう一度投稿してください。'));
  return body;
}
export const UNAUTHORIZED = T('MetaMask が、このサイトに 42 Chain での送信や署名を許可していません。送信していません。MetaMask でこのサイトとの接続をいったん解除し、42 Chain を選んだまま「ウォレットをつなぐ」からつなぎ直してください。');

/**
 * contracts: { chainId, genesis, nft, nftCodeHash, anchor, anchorCodeHash, anchorVersion? }
 * kinds: the event kinds this page may sign.
 * validatorUrl: Anchor V3 / V4. The owner signs; the validator sends (handOver).
 * Anchor V4 also signs a caw.is payment (quote() before signing): the action
 * cost and a tip to the validator, paid from the CAW deposited in the name.
 */
export function createTrialWriter({ ethereum, contracts: C, kinds, pendingKey, readUrl, validatorUrl = null,
  storage = globalThis.localStorage, now = () => Date.now(), fetcher }) {
  let wallet = null, signer = null, account = null;
  // v3: the validator mode (V3 and V4). v4: with caw.is payments.
  const v4 = C.anchorVersion === 4;
  const bound = isBoundFormat(C.anchorVersion, C.anchorFormat);
  // Bound v3: a posting key this browser keeps may sign for the name (docs/DELEGATION.md).
  const delegating = bound && hasDelegation(C.anchorVersion, C.anchorFormat);
  const paymentInterface = bound ? anchorV4BoundInterface : anchorV4Interface;
  const v3 = C.anchorVersion === 3 || v4;
  assert(!v3 || validatorUrl, T('バリデーターの場所が設定されていません。'));
  // The validator events are handed to. The viewer may choose another one, or none
  // (V4: 「自分で送る」 from the start, useValidator(null)); audit 10.
  const client = (base) => validatorClient(base, fetcher ? { fetcher } : {});
  let validatorBase = v3 ? validatorUrl : null;
  let validator = v3 ? client(validatorBase) : null;
  let direct = false;
  /** The validator an event waiting there was handed to (it may not be the one chosen now). */
  const validatorOf = (lock) => (lock?.validator && lock.validator !== validatorBase ? client(lock.validator) : validator);
  const reader = new JsonRpcProvider(readUrl, Number(C.chainId), { staticNetwork: true, batchMaxCount: 1, cacheTimeout: -1 });
  const anchorInterface = new Interface(anchorAbi);
  /** Hands a kept event back to the validator (with its envelope seal, if any). True when it is in line again. */
  async function handedBack(kept, to = validator) {
    const answer = await to.hand(kept.envelope, kept.envelopeSeal).catch(() => ({ reached: false }));
    return answer.reached && (answer.status === 200 || answer.status === 202) &&
      ['queued', 'sending', 'committed'].includes(answer.body?.status);
  }

  function pending() {
    const raw = storage.getItem(pendingKey);
    if (!raw) return null;
    try { const value = JSON.parse(raw); return value && typeof value === 'object' ? value : { broken: true }; }
    catch { return { broken: true }; }
  }
  const keep = (value) => storage.setItem(pendingKey, JSON.stringify(value));
  const release = () => storage.removeItem(pendingKey);

  async function onChain() {
    assert(ethereum, T('MetaMaskが見つかりません。'));
    assert(BigInt(await ethereum.request({ method: 'eth_chainId' })) === C.chainId, T('MetaMaskを42 Chainに切り替えてください。'));
  }

  /**
   * Connects the wallet. With `switchChain` (the page passes one that asks the
   * wallet to switch to 42 Chain, adding it if missing), a wallet on another
   * chain is switched right after connecting, so one press of 「ウォレットをつなぐ」 is enough.
   */
  async function connect({ switchChain = null } = {}) {
    assert(ethereum, T('MetaMaskが見つかりません。'));
    await ethereum.request({ method: 'eth_requestAccounts' });
    if (switchChain && BigInt(await ethereum.request({ method: 'eth_chainId' })) !== C.chainId) await switchChain();
    assert(BigInt(await ethereum.request({ method: 'eth_chainId' })) === C.chainId,
      T('MetaMaskが42 Chainを選んでいません。「42 Chainに切り替える」を押してから、もう一度つないでください。'));
    // Made after any switch, so it is bound to 42 Chain from the start.
    const provider = new BrowserProvider(ethereum);
    const genesis = await provider.send('eth_getBlockByNumber', ['0x0', false]);
    assert(same(genesis?.hash, C.genesis), T('接続先のチェーンが 42 Chain と一致しません。'));
    const nextSigner = await provider.getSigner();
    wallet = provider; signer = nextSigner; account = getAddress(await nextSigner.getAddress());
    return account;
  }
  /**
   * Picks up a connection this site already has in the wallet, without asking
   * (eth_accounts never opens a window): after a reload, or when the wallet
   * changes its account or network. null when the site has no account in the
   * wallet, or the wallet is not on this chain. Nothing is signed or sent.
   */
  async function restore() {
    if (!ethereum) return null;
    const accounts = await ethereum.request({ method: 'eth_accounts' });
    if (!Array.isArray(accounts) || !accounts.length || !/^0x[0-9a-fA-F]{40}$/.test(accounts[0] || '')) return null;
    if (BigInt(await ethereum.request({ method: 'eth_chainId' })) !== C.chainId) return null;
    const provider = new BrowserProvider(ethereum);
    const genesis = await provider.send('eth_getBlockByNumber', ['0x0', false]);
    if (!same(genesis?.hash, C.genesis)) return null;
    const nextSigner = await provider.getSigner(getAddress(accounts[0]));
    wallet = provider; signer = nextSigner; account = getAddress(await nextSigner.getAddress());
    return account;
  }
  function forget() { wallet = signer = account = null; }

  /** The name of a token of this collection (read from the NFT). */
  async function nameOf(token) {
    return new Contract(C.nft, nftAbi, reader).nameOf(BigInt(token));
  }

  /**
   * Everything an event's signature depends on, checked against the chain.
   * `key` (bound-v3): { address, signer } of a posting key this browser keeps;
   * the event is then signed by the key for the name's holder, with no wallet,
   * and its permission is read from the chain here (live now, under the name's
   * revision and the delegate epoch). Without `key`, the connected wallet signs.
   */
  async function verify(snapshot, token, { key = null } = {}) {
    if (key) {
      assert(delegating, T('この画面では、投稿用の鍵は使えません。'));
      assert(!direct, T('「自分で送る」を選んでいるため、この端末の鍵では書けません（取引を送るには MetaMask が要ります）。設定の「送り役」で送り役を選ぶか、MetaMask をつないでください。'));
    } else {
      assert(wallet && signer && account, T('先にウォレットをつないでください。'));
      await onChain();
      const accounts = await ethereum.request({ method: 'eth_accounts' });
      assert(accounts.length && same(accounts[0], account), T('ウォレットが変わりました。つなぎ直してください。'));
    }
    assert(String(snapshot?.chainId) === String(C.chainId) && same(snapshot.anchorAddress, C.anchor), T('読み取り先が一致しません。'));
    // The wallet sends the transaction, so it must be on Infinite Drive itself
    // (genesis is block 0, which never changes, so the wallet's cache does not matter).
    if (!key) {
      const genesis = await wallet.send('eth_getBlockByNumber', ['0x0', false]);
      assert(same(genesis?.hash, C.genesis), T('MetaMaskの接続先のチェーンが 42 Chain と一致しません。'));
    }
    const readerGenesis = await reader.send('eth_getBlockByNumber', ['0x0', false]);
    assert(same(readerGenesis?.hash, C.genesis), T('このパソコンの読み取り先のチェーンが 42 Chain と一致しません。'));
    const [nftCode, anchorCode] = await Promise.all([reader.getCode(C.nft), reader.getCode(C.anchor)]);
    assert(same(keccak256(nftCode), C.nftCodeHash) && same(keccak256(anchorCode), C.anchorCodeHash), T('コントラクトを確認できません。'));
    const asOf = Number(snapshot.asOfBlockNumber);
    const readHead = async () => Number(BigInt(await reader.send('eth_blockNumber', [])));
    let head = await readHead();
    // The Indexer read the same RPC a moment ago; a node behind a load balancer can lag a little.
    for (let i = 0; head < asOf && i < 5; i++) { await sleep(2000); head = await readHead(); }
    const gap = await gapVerdict({ send: (method, params) => reader.send(method, params), asOf, head, addresses: [C.nft, C.anchor] });
    assert(gap !== 'wallet-behind', T('チェーンの読み取り先がまだ最新ブロックを受け取っていません。少し待って、もう一度お試しください。'));
    assert(gap !== 'too-far', T('Indexerが最新ブロックに追いついていません。もう一度お試しください。'));
    // Anchor V4 Bound: records of OTHER accounts after the snapshot do not matter (2026-12-09, the owner: with more
    // users a write would almost never get through). What the contract checks for this account is read from
    // the chain itself just below: the holder, the transfer revision, the next number and the last record.
    // Older anchors keep the strict rule (the snapshot must describe the newest block).
    assert(gap === 'ok' || (gap === 'activity' && bound), T('読み取りのあとにチェーンで新しい記録がありました。もう一度お試しください。'));
    const block = await reader.getBlock(asOf);
    assert(block && same(block.hash, snapshot.asOfBlockHash), T('読み取り先のブロックが一致しません。もう一度お試しください。'));
    const latest = head === asOf ? block : await reader.getBlock(head);
    assert(latest && Number.isSafeInteger(latest.timestamp), T('最新ブロックを確認できません。'));
    const nft = new Contract(C.nft, nftAbi, reader);
    const anchor = new Contract(C.anchor, v4 ? paymentInterface : anchorAbi, reader);
    const holder = getAddress(await nft.ownerOf(BigInt(token)));
    if (!key) assert(same(holder, account), T('この CAW NAME は、つないだウォレットの持ち物ではありません。「CAW NAME を切り替える」から、ウォレットが持っている CAW NAME でログインしてください。'));
    // The holder is the signed owner; with a posting key, the key signs for them.
    const owner = key ? holder : account;
    const ctx = deriveWriteContext({ snapshot, chainId: Number(C.chainId), nftContract: C.nft, tokenId: BigInt(token), owner,
      chainHead: asOf, anchorVersion: v4 ? 4 : 2 });
    if (bound) assert(await nft.transferRevision(BigInt(token)) === ctx.revision, T('譲渡履歴が変わりました。更新してやり直してください。'));
    const index = await anchor.nextCommitIndex(C.nft, BigInt(token));
    assert(index === BigInt(accountHistory(snapshot, ctx.accountRef).events), T('履歴が一致しません。'));
    if (v4) {
      // The contract takes the next event only with this number and this previous event.
      assert(index === ctx.sequence && same(await anchor.lastCommitment(C.nft, BigInt(token)), ctx.previousEventDigest), T('履歴が一致しません。'));
    }
    let delegation = null;
    if (key) {
      // The contract checks the same when the event lands (revision, epoch, expiry; scope and cap in quote).
      delegation = await readDelegation({ reader, contracts: C, tokenId: token, key: key.address });
      if (delegation.state !== 'live' || delegation.revision !== ctx.revision) {
        throw Object.assign(new Error(notLiveWords(delegation.state) + T('設定の「この端末で投稿する」で確かめてください。')), { code: 'DELEGATE_NOT_LIVE' });
      }
    }
    return { token: BigInt(token), ctx, block, index, now: latest.timestamp, snapshot, owner, key, delegation };
  }

  /**
   * V4: what this event will pay before it is signed: the caw.is action cost,
   * the validator's tip (its floor, from the validator) and the name's balance.
   * Stops here when the deposited CAW is not enough.
   */
  async function quote({ verified, body, self = false }) {
    assert(v4, T('この画面では使えません。'));
    let tip = 0n;
    // Bound v2 signs the validator name the tip may be paid to; the default is
    // the author's own name (自分で送る, or a health answer without one).
    let validatorName = { contract: C.nft, tokenId: verified.token };
    // 自分で送る (as the chosen way, or signing a waiting event again to send it
    // oneself): the owner's own name is the sender, so no tip is needed (a tip
    // would come back anyway).
    assert(!verified.key || (!direct && !self), T('投稿用の鍵で署名した記録は、送り役が送ります。'));
    if (!direct && !self) {
      const health = await validator.health();
      assert(health.reached && health.status === 200 && /^\d+$/.test(String(health.body?.minTipCaw ?? '')),
        T('バリデーター（送り役）につながらないため、チップの額を決められません。少し待つか、「設定」で別の送り役か「自分で送る」を選んでください。'));
      tip = BigInt(health.body.minTipCaw);
      // Larger events cost the validator more to send: it may ask more per
      // started KB of body (shared/tip-size.mjs; a validator without it asks nothing more).
      const perKb = health.body.tipPerKbCaw ?? '0', free = health.body.tipFreeBodyBytes ?? 0;
      assert(/^\d+$/.test(String(perKb)) && Number.isSafeInteger(free) && free >= 0,
        T('バリデーター（送り役）のチップの決まりを読めません。少し待つか、「設定」で別の送り役か「自分で送る」を選んでください。'));
      tip += sizeTipCaw(encodeCbor(body).length, BigInt(perKb), free);
      assert((health.body.anchorFormat || null) === (C.anchorFormat || null), T('送り役の署名形式が画面の設定と一致しません。'));
      // The validator itself names the name tips may be paid to in its health
      // answer; without one, the author's own name stays the signed validator.
      if (health.body?.validatorName?.contract && health.body?.validatorName?.tokenId !== undefined) {
        validatorName = { contract: health.body.validatorName.contract, tokenId: BigInt(health.body.validatorName.tokenId) };
      }
    }
    const payment = { ...paymentFor(body, { snapshot: verified.snapshot }), tip };
    const price = priceOf(payment.action, tip);
    const { lines, total } = costLines(payment.action, tip);
    const need = total * 10n ** 18n;
    const readBalance = () => new Contract(C.anchor, anchorV4Interface, reader).balanceOf(C.nft, verified.token);
    let balance = await readBalance();
    // A Deposit made a moment ago (on 42GRAM, or in the other tab) may be in a block the node behind
    // `reader` has not received yet (2026-12-09): read again a little later before saying it is not enough.
    for (let i = 0; balance < need && i < 2; i++) { await sleep(2500); balance = await readBalance(); }
    assert(balance >= need, T('この CAW NAME に Deposit した CAW が足りません（必要 {x} CAW、残高 {x2} CAW）。「CAW Deposit」で Deposit してから、もう一度お試しください。何も送信していません。', { x: total.toLocaleString('en-US'), x2: ((balance + 5n * 10n ** 17n) / 10n ** 18n).toLocaleString('en-US') }));
    // A posting key: the kind within its scope, and today's CAW within its cap (the contract and the
    // Indexer check the same). `code` lets the page sign with MetaMask instead, when it is connected.
    let keyLeft = null, keyNoCap = false;
    if (verified.key) {
      const d = verified.delegation;
      if (!covers(d.scope, body.kind)) throw Object.assign(new Error(T('この端末の鍵には、この種類の記録を任せていません。')), { code: 'DELEGATE_SCOPE' });
      if (total > d.left) {
        throw Object.assign(new Error(T('この端末の鍵で今日使える CAW の上限に達します（今日の残り {left} CAW、この記録 {total} CAW）。UTC の日付が変わる（日本時間の 9 時）と戻ります。何も送信していません。',
          { left: d.left.toLocaleString('en-US'), total: total.toLocaleString('en-US') })), { code: 'DELEGATE_LIMIT' });
      }
      keyLeft = d.left - total;
      keyNoCap = isNoCap(d.dailyCap);
    }
    return { payment, price, lines, total, balance, validatorName, keyLeft, keyNoCap };
  }

  /** Asks the wallet to sign the event (nothing is sent), then estimates the fee. */
  async function sign({ verified, body, quoted = null }) {
    assert(!pending(), T('前の送信の結果を確認するまで、新しい記録は止めています。「前の送信結果を確認」を押してください。'));
    const signed = await signEvent({ verified, body, quoted });
    // V3: nothing to pay; the validator sends it.
    if (v3) return { token: verified.token, ctx: verified.ctx, index: verified.index, signed, maxFee: 0n, owner: verified.owner, key: verified.key };
    const args = [C.nft, verified.token, verified.index, signed.commitment, signed.bytes];
    const data = anchorInterface.encodeFunctionData('publishEvent', args);
    const [gas, fee] = await Promise.all([reader.estimateGas({ to: C.anchor, data, from: account }), reader.getFeeData()]);
    const unit = fee.maxFeePerGas ?? fee.gasPrice;
    assert(unit != null, T('ネットワーク手数料を見積もれません。'));
    return { token: verified.token, ctx: verified.ctx, index: verified.index, signed, args, maxFee: gas * unit };
  }
  /** The wallet's signature(s) for one event (Bound: the event and its envelope seal). Nothing is sent. */
  async function signEvent({ verified, body, quoted }) {
    assert(!v4 || quoted?.payment, T('先に CAW の支払いを確かめてください。'));
    let signed;
    try {
      // A posting key signs in the page (no wallet window); the holder stays the signed owner.
      signed = await signMainnetEvent({ signer: verified.key ? verified.key.signer : signer, nft: C.nft, anchor: C.anchor, kinds,
        owner: verified.owner ?? account, token: verified.token,
        ctx: verified.ctx, block: verified.block, body, nonce: crypto.getRandomValues(new Uint8Array(32)),
        payment: v4 ? quoted.payment : null, anchorFormat: C.anchorFormat, chainId: BigInt(C.chainId),
        validatorName: v4 ? (quoted.validatorName ?? { contract: C.nft, tokenId: verified.token }) : null,
        signerAddress: verified.key ? verified.key.address : null });
    } catch (error) {
      if (isRejection(error)) throw new Error(SIGN_REJECTED);
      if (isUnauthorized(error)) throw new Error(UNAUTHORIZED);
      throw error;
    }
    return signed;
  }

  /**
   * Re-checks everything with a fresh snapshot (`resync()` brings the Indexer
   * on this PC to the head and returns its snapshot), then sends. Resolves when
   * the Indexer on this PC shows the event as valid.
   */
  /** Everything checked again with a fresh snapshot, just before the event leaves the page. */
  async function recheck(p, resync, stillSame) {
    const v = await verify(await resync(want(p.token)), p.token, { key: p.key ?? null });
    assert(v.index === p.index && v.ctx.sequence === p.ctx.sequence && v.ctx.revision === p.ctx.revision &&
      same(v.ctx.previousEventDigest, p.ctx.previousEventDigest), T('署名のあとに履歴が変わりました。もう一度やり直してください。'));
    assert(BigInt(v.now) + 60n < p.signed.fields.expiresAt, T('署名の期限が近いか、切れています。もう一度やり直してください。'));
    assert(stillSame(), T('内容が変わりました。もう一度やり直してください。'));
    return v;
  }

  async function send(prepared, { resync, onStatus = () => {}, stillSame = () => true }) {
    assert(!v3, T('この画面では、記録はバリデーターに渡します。'));
    assert(!pending(), T('前の送信の結果を確認するまで、新しい記録は止めています。「前の送信結果を確認」を押してください。'));
    const p = prepared;
    onStatus(T('送信の直前に、チェーンと履歴をもう一度確かめています…'));
    await recheck(p, resync, stillSame);
    // Build and estimate first: a transaction that cannot succeed stops here, before anything is locked.
    const request = { to: C.anchor, data: anchorInterface.encodeFunctionData('publishEvent', p.args) };
    request.gasLimit = (await reader.estimateGas({ ...request, from: account })) * 12n / 10n;
    onStatus(T('MetaMaskで送信先と手数料を確認してください。高リスクの警告が出たら、拒否してください。'));
    // Kept before asking the wallet: a lost answer may still mean it sent.
    const lock = { account, token: String(p.token), commitment: p.signed.commitment, index: String(p.index), sentAt: now() };
    keep(lock);
    let hash;
    try { hash = await signer.sendUncheckedTransaction(request); }
    catch (error) {
      if (isRejection(error)) { release(); throw new Error(T('MetaMaskで拒否されました。送信していません。')); }
      throw error;
    }
    lock.hash = hash; keep(lock);
    onStatus(T('取引を送信しました。再送せず、チェーンへの記録を待っています…'), hash);
    const receipt = await receiptOf(hash, (nonce) => { lock.nonce = nonce; keep(lock); });
    if (receipt && receipt.status === 0) {
      release();
      throw new Error(T('取引はチェーン上で失敗し、記録されていません（手数料はかかっています）。'));
    }
    assert(receipt && receipt.status === 1, T('取引の結果を確認できません。'));
    const after = await resync(want(p.token, p.signed.commitment));
    const indexed = after.anchors.find((x) => same(x.eventCommitment, p.signed.commitment));
    assert(indexed?.admission === 'VALID_PENDING_FINALITY', T('記録は送信されましたが、Indexerでの確認は終わっていません。再送しないでください。'));
    release();
    return { hash, snapshot: after, commitment: p.signed.commitment };
  }

  // ---- Anchor V3: hand the signed event to the validator ---------------

  /** The chain's newest block time (the contract checks deadlines against it). */
  async function chainTime() {
    const block = await reader.getBlock('latest');
    return block ? BigInt(block.timestamp) : null;
  }

  /** Waits until the Indexer on this PC shows the event; true when it does. */
  async function waitIndexed(commitment, resync, token, seconds = 60) {
    for (const end = now() + seconds * 1000; ;) {
      const snapshot = await resync(want(token, commitment));
      const indexed = snapshot.anchors.find((x) => same(x.eventCommitment, commitment));
      if (indexed) return indexed;
      if (now() >= end) return null;
      await sleep(2000);
    }
  }

  /**
   * V3: checks everything again, hands the signed event to the validator and
   * waits (up to `waitSeconds`) until the Indexer on this PC shows it. The
   * owner pays nothing. If it takes longer, the page keeps it as 「送信待ち」:
   * no new event until 「前の送信結果を確認」 or 「自分で送る」 settles it.
   */
  async function handOver(prepared, { resync, onStatus = () => {}, stillSame = () => true, waitSeconds = 120 }) {
    assert(v3, T('この画面では使えません。'));
    assert(!pending(), T('前の記録の結果を確認するまで、新しい記録は止めています。「前の送信結果を確認」を押してください。'));
    const p = prepared;
    onStatus(T('渡す直前に、チェーンと履歴をもう一度確かめています…'));
    await recheck(p, resync, stillSame);
    // Kept before handing over: a lost answer may still mean the validator has it.
    assert(!direct, T('「自分で送る」を選んでいます。'));
    // account: the name's holder (the signed owner), also when a posting key signed (key: its address).
    const lock = { via: 'validator', validator: validatorBase, account: p.owner ?? account, token: String(p.token), commitment: p.signed.commitment,
      index: String(p.index), item: keptItem(p.signed), expiresAt: String(p.signed.fields.expiresAt), handedAt: now(),
      ...(p.key ? { key: p.key.address } : {}) };
    keep(lock);
    onStatus(T('バリデーターに渡しています…（手数料はかかりません）'));
    const answer = await validator.hand(p.signed.bytes, p.signed.envelopeSeal);
    // A refusal (4xx) means the validator does not have it: nothing is waiting.
    if (answer.reached && answer.status >= 400 && answer.status < 500) {
      release();
      throw new Error(validatorWords(answer.body?.error));
    }
    // No answer, or the validator was not reachable: it may or may not have it.
    assert(answer.reached && (answer.status === 202 || answer.status === 200),
      T('バリデーターにつながらないか、返事を確認できません（送信待ち）。再送せず、少し待って「前の送信結果を確認」を押してください。急ぐときは「自分で送る」で、あなたのウォレットから送れます（手数料はあなたが払います）。'));
    onStatus(T('バリデーターが受け付けました。チェーンへの記録を待っています…（送信待ち）'));
    for (const end = now() + waitSeconds * 1000; now() < end; await sleep(2000)) {
      const state = await validator.status(p.signed.commitment);
      const status = state.reached && state.status === 200 ? state.body?.status : null;
      if (status === 'queued' && state.body?.held) onStatus(T('{validatorWords}（送信待ち）', { validatorWords: validatorWords(state.body.held) }));
      if (['skipped', 'rejected', 'expired', 'failed'].includes(status)) {
        release();
        throw new Error(T('記録されませんでした。{validatorWords}', { validatorWords: validatorWords(state.body?.reason || status.toUpperCase()) }));
      }
      if (status === 'committed') {
        onStatus(T('チェーンに記録されました。Indexerでの確認を待っています…'), state.body.txHash);
        const indexed = await waitIndexed(p.signed.commitment, resync, p.token);
        assert(indexed, T('記録はチェーンに届きましたが、Indexerでの確認は終わっていません。少し待って「前の送信結果を確認」を押してください。'));
        assert(indexed.admission === 'VALID_PENDING_FINALITY', T('記録はチェーンに届きましたが、Indexerは有効な記録として扱っていません（{reason}）。', { reason: indexed.reason }));
        release();
        return { hash: state.body.txHash, snapshot: await resync(want(p.token, p.signed.commitment)), commitment: p.signed.commitment, publisher: indexed.publisher };
      }
    }
    throw new Error(T('バリデーターがまだチェーンに送っていません（送信待ち）。再送せず、少し待って「前の送信結果を確認」を押してください。急ぐときは「自分で送る」で、あなたのウォレットから送れます（手数料はあなたが払います）。'));
  }

  /**
   * V3 「自分で送る」: the waiting event, sent from the owner's own wallet
   * (the owner pays the gas). Only while the validator has not started on it.
   */
  /** 自分で送る will sign the waiting event again with the owner's own name (Bound v2, signed for the validator's name). */
  function resignNeeded() {
    const auth = pending()?.via === 'validator' ? pending().item?.auth : null;
    return Boolean(auth?.validatorContract !== undefined &&
      !(same(auth.validatorContract, C.nft) && String(auth.validatorTokenId) === String(pending().token)));
  }

  async function sendOwn({ resync, onStatus = () => {} }) {
    const lock = pending();
    assert(v3 && lock?.via === 'validator', T('自分で送る記録はありません。'));
    assert(wallet && signer && account, T('先にウォレットをつないでください。'));
    assert(same(account, lock.account), T('つないだウォレットが、署名したウォレットと違います。'));
    await onChain();
    onStatus(T('いまの状態を、チェーンとIndexerとバリデーターで確かめています…'));
    const first = await checkPending({ resync });
    if (first.verdict === 'recorded' || first.verdict === 'failed') return { ...first, settled: true };
    assert(first.validatorState !== 'sending' && first.validatorState !== 'committed',
      T('バリデーターがいま送っています。二重に送らないよう、少し待って「前の送信結果を確認」を押してください。'));
    let item = itemOf(lock.item);
    // Bound v2: only the holder of the validator name in the signature may send
    // the event (publishEvents reverts for anyone else). An event signed for the
    // validator's name is therefore signed again with the owner's own name: the
    // same body, the same place in the history, a new window. Nothing changes
    // until that is signed; the waiting event leaves the validator's line only
    // just before the owner's own send.
    const resign = item.auth.validatorContract !== undefined &&
      !(same(item.auth.validatorContract, C.nft) && String(item.auth.validatorTokenId) === String(lock.token));
    let fresh = null;
    if (resign) {
      onStatus(T('自分の名前で署名し直す前に、チェーンと履歴をもう一度確かめています…'));
      const verified = await verify(await resync(want(lock.token)), BigInt(lock.token));
      assert(String(verified.index) === String(lock.index), T('送信待ちのあとに履歴が変わりました。「前の送信結果を確認」を押してください。'));
      const body = bodyOfEnvelope(lock.item.envelope, lock.item.auth.bodyDigest);
      const quoted = await quote({ verified, body, self: true });
      onStatus(T('MetaMaskで「署名」を2回してください（内容と、その封）。自分の名前で署名し直します。まだ何も送信しません。'));
      let signed;
      try { signed = await signEvent({ verified, body, quoted }); }
      catch (error) {
        if (error.message === SIGN_REJECTED) {
          throw new Error(T('MetaMaskで署名が拒否されました。何も送信していません（送り役の送信待ちのままです）。'));
        }
        throw error;
      }
      fresh = { signed, kept: keptItem(signed) };
      item = itemOf(fresh.kept);
    } else {
      const time = await chainTime();
      assert(time != null && time + 60n < BigInt(lock.expiresAt), T('署名の期限が近いか、切れています。もう一度やり直してください。'));
    }
    // The same interface as the send itself: Anchor V4 Bound's items carry the envelope seal (audit 11).
    const reason = Number(await new Contract(C.anchor, v4 ? paymentInterface : anchorV3Interface, reader).checkEvent(item));
    assert(reason === 0, T('記録できません。{validatorWords}', { validatorWords: validatorWords(SKIP_REASONS[reason]) }));
    // The call names the validator the event was signed for: the owner's own name
    // (signed again above, or chosen as the validator), or, before Bound v2,
    // simply the owner's own name.
    const submitValidator = item.auth.validatorContract !== undefined
      ? [item.auth.validatorContract, BigInt(item.auth.validatorTokenId)] : [C.nft, BigInt(lock.token)];
    const request = { to: C.anchor, data: v4
      ? paymentInterface.encodeFunctionData('publishEvents', [...submitValidator, [item]])
      : anchorV3Interface.encodeFunctionData('publishEvents', [[item]]) };
    request.gasLimit = (await reader.estimateGas({ ...request, from: account })) * 12n / 10n;
    // Out of the validator's line first, so the same event is not sent twice. If
    // it cannot be reached, it cannot send it either; if it has started, stop.
    const out = await validatorOf(lock).withdraw(lock.commitment);
    const outState = out.reached && out.status === 200 ? out.body?.status : null;
    assert(outState !== 'sending' && outState !== 'committed',
      T('バリデーターがいま送っています。二重に送らないよう、少し待って「前の送信結果を確認」を押してください。'));
    // Back in the validator's line when the owner's own send does not happen.
    // Anchor V4 Bound: the validator checks the envelope seal before it puts an event
    // back, so the seal goes with it (audit 11). True when the validator took it back.
    const handBack = async () => (outState === 'withdrawn' ? handedBack(lock.item, validatorOf(lock)) : true);
    onStatus(T('MetaMaskで送信先と手数料を確認してください。高リスクの警告が出たら、拒否してください。'));
    // Signed again: the lock follows the new event, and keeps the waiting one,
    // which goes back to the validator if the owner's own send does not happen.
    const own = fresh
      ? { via: 'own', validator: lock.validator, account: lock.account, token: lock.token, index: lock.index,
        commitment: fresh.signed.commitment, item: fresh.kept, expiresAt: String(fresh.signed.fields.expiresAt), sentAt: now(),
        resigned: { commitment: lock.commitment, item: lock.item, expiresAt: lock.expiresAt, handedAt: lock.handedAt } }
      : { ...lock, via: 'own', sentAt: now() };
    keep(own);
    let hash;
    try { hash = await signer.sendUncheckedTransaction(request); }
    catch (error) {
      if (isRejection(error)) {
        keep(lock);
        throw new Error((await handBack()) ? T('MetaMaskで拒否されました。自分では送っていません（バリデーターの送信待ちに戻しました）。')
          : T('MetaMaskで拒否されました。自分では送っていません。') + HAND_BACK_FAILED);
      }
      throw error;
    }
    own.hash = hash; keep(own);
    onStatus(T('取引を送信しました。再送せず、チェーンへの記録を待っています…'), hash);
    const receipt = await receiptOf(hash, (nonce) => { own.nonce = nonce; keep(own); });
    assert(receipt, T('取引の結果を確認できません。再送せず、少し待って「前の送信結果を確認」を押してください。'));
    if (Number(receipt.status) === 0) {
      keep(lock); // the validator may still send it
      throw new Error(T('自分で送った取引はチェーン上で失敗しました（手数料はかかっています）。') +
        ((await handBack()) ? T('バリデーターの送信待ちに戻しました。') : HAND_BACK_FAILED));
    }
    const skipped = skippedIn(receipt, C.anchor, own.commitment);
    if (skipped) { release(); throw new Error(T('記録されませんでした。{validatorWords}', { validatorWords: validatorWords(skipped) })); }
    const indexed = await waitIndexed(own.commitment, resync, lock.token);
    assert(indexed?.admission === 'VALID_PENDING_FINALITY', T('記録は送信されましたが、Indexerでの確認は終わっていません。再送しないでください。'));
    release();
    return { hash, snapshot: await resync(want(lock.token, own.commitment)), commitment: own.commitment, settled: true, verdict: 'recorded', indexed };
  }

  /**
   * 「送るのをやめる」: the event waiting at the validator is taken out of its
   * line (the same withdraw as 「自分で送る」, but nothing is sent after it) and
   * the stop is lifted, so a new event can be signed. Only while the validator
   * has not started on it. Sends no transaction and asks the wallet for nothing.
   * An event that was never recorded costs no CAW.
   */
  async function cancelHanded({ resync }) {
    const lock = pending();
    assert(v3 && lock?.via === 'validator', T('やめられる記録はありません。'));
    const first = await checkHanded(lock, resync);
    // Already sent by the validator before the press: said as it is (it reached the chain), not as a failure.
    if (first.verdict === 'recorded') return { ...first, sentBeforeCancel: true };
    if (first.verdict === 'failed') return first;
    if (first.validatorState === 'committed') return { ...first, sentBeforeCancel: true };
    assert(first.validatorState !== 'sending' && first.validatorState !== 'committed', SENDING_NOW);
    const out = await validatorOf(lock).withdraw(lock.commitment);
    const state = out.reached && out.status === 200 ? out.body?.status : null;
    // Never heard of, long after it was handed: the hand-over did not reach the
    // validator, and nobody else has the signed event.
    const neverReached = out.reached && out.status === 404 && out.body?.error === 'NOT_FOUND' &&
      now() - Number(lock.handedAt || 0) > 120000;
    if (state === 'withdrawn' || neverReached) { release(); return { via: 'validator', verdict: 'cancelled' }; }
    if (state === 'committed') return { ...(await checkHanded(pending(), resync)), sentBeforeCancel: true };
    if (['skipped', 'rejected', 'expired', 'failed'].includes(state)) {
      release();
      return { via: 'validator', verdict: 'failed', reason: out.body.reason || state.toUpperCase() };
    }
    assert(state !== 'sending', SENDING_NOW);
    throw new Error(T('送り役（バリデーター）から返事がなく、やめられませんでした。少し待ってもう一度押してください。署名の期限が過ぎれば、この記録は送られずに終わります。'));
  }

  /**
   * While an event waits at the validator: a light read (the validator and the
   * chain's clock, not the Indexer). True when a full checkPending may settle it.
   */
  async function handedMoved() {
    const lock = pending();
    if (!(v3 && lock?.via === 'validator')) return false;
    const answer = await validatorOf(lock).status(lock.commitment);
    const state = answer.reached && answer.status === 200 ? answer.body?.status : null;
    if (['committed', 'skipped', 'rejected', 'expired', 'failed'].includes(state)) return true;
    const time = await chainTime().catch(() => null);
    return time != null && /^\d+$/.test(String(lock.expiresAt)) && time > BigInt(lock.expiresAt);
  }

  /**
   * V4 「自分で送る」 from the start (no validator chosen): checks everything
   * again and sends the signed event from the owner's own wallet, naming the
   * owner's own name as the sender (the owner pays the 42; a tip would come
   * back to the same name). Resolves when the Indexer shows it.
   */
  async function sendDirect(prepared, { resync, onStatus = () => {}, stillSame = () => true }) {
    assert(v4 && direct && !prepared.key, T('この画面では使えません。'));
    assert(!pending(), T('前の記録の結果を確認するまで、新しい記録は止めています。「前の送信結果を確認」を押してください。'));
    const p = prepared;
    onStatus(T('送信の直前に、チェーンと履歴をもう一度確かめています…'));
    await recheck(p, resync, stillSame);
    const kept = keptItem(p.signed);
    const item = itemOf(kept);
    const reason = Number(await new Contract(C.anchor, paymentInterface, reader).checkEvent(item));
    assert(reason === 0, T('記録できません。{validatorWords}', { validatorWords: validatorWords(SKIP_REASONS[reason]) }));
    const request = { to: C.anchor, data: paymentInterface.encodeFunctionData('publishEvents', [C.nft, p.token, [item]]) };
    request.gasLimit = (await reader.estimateGas({ ...request, from: account })) * 12n / 10n;
    onStatus(T('MetaMaskで送信先と手数料を確認してください。高リスクの警告が出たら、拒否してください。'));
    // Kept before asking the wallet: a lost answer may still mean it sent.
    const lock = { via: 'own', direct: true, account, token: String(p.token), commitment: p.signed.commitment, index: String(p.index),
      item: kept, expiresAt: String(p.signed.fields.expiresAt), sentAt: now() };
    keep(lock);
    let hash;
    try { hash = await signer.sendUncheckedTransaction(request); }
    catch (error) {
      if (isRejection(error)) { release(); throw new Error(T('MetaMaskで拒否されました。送信していません。')); }
      throw error;
    }
    lock.hash = hash; keep(lock);
    onStatus(T('取引を送信しました。再送せず、チェーンへの記録を待っています…'), hash);
    const receipt = await receiptOf(hash, (nonce) => { lock.nonce = nonce; keep(lock); });
    assert(receipt, T('取引の結果を確認できません。再送せず、少し待って「前の送信結果を確認」を押してください。'));
    if (Number(receipt.status) === 0) { release(); throw new Error(T('取引はチェーン上で失敗し、記録されていません（手数料はかかっています）。')); }
    const skipped = skippedIn(receipt, C.anchor, lock.commitment);
    if (skipped) { release(); throw new Error(T('記録されませんでした。{validatorWords}', { validatorWords: validatorWords(skipped) })); }
    const indexed = await waitIndexed(lock.commitment, resync, lock.token);
    assert(indexed?.admission === 'VALID_PENDING_FINALITY', T('記録は送信されましたが、Indexerでの確認は終わっていません。再送しないでください。'));
    release();
    return { hash, snapshot: await resync(want(lock.token, lock.commitment)), commitment: lock.commitment, indexed };
  }

  /**
   * Which validator new events are handed to: an https URL, or null for
   * 「自分で送る」 from the start (V4 only). Events already waiting stay with the
   * validator they were handed to.
   */
  function useValidator(base) {
    assert(v3, T('この画面では使えません。'));
    if (base === null) { assert(v4, T('この画面では使えません。')); direct = true; return; }
    direct = false;
    validatorBase = String(base).replace(/\/+$/, '');
    validator = client(validatorBase);
  }

  /**
   * Bound v3: a transaction the name's holder sends to the anchor from the
   * connected wallet (posting keys: setDelegate, revokeDelegate,
   * revokeAllDelegates; `data` from posting-key.mjs). Checked first: the wallet
   * on 42 Chain and holding the name, both contracts' code; then estimated, so a
   * call that would fail stops before MetaMask. Moves no CAW. Resolves once the
   * chain has the receipt. Sending the same again does no harm (setting a key
   * again replaces it; taking it back again changes nothing).
   */
  async function holderTransaction({ token, data, onStatus = () => {} }) {
    assert(delegating, T('この画面では、投稿用の鍵は使えません。'));
    assert(wallet && signer && account, T('先にウォレットをつないでください。'));
    await onChain();
    const accounts = await ethereum.request({ method: 'eth_accounts' });
    assert(accounts.length && same(accounts[0], account), T('ウォレットが変わりました。つなぎ直してください。'));
    const genesis = await wallet.send('eth_getBlockByNumber', ['0x0', false]);
    assert(same(genesis?.hash, C.genesis), T('MetaMaskの接続先のチェーンが 42 Chain と一致しません。'));
    const [nftCode, anchorCode] = await Promise.all([reader.getCode(C.nft), reader.getCode(C.anchor)]);
    assert(same(keccak256(nftCode), C.nftCodeHash) && same(keccak256(anchorCode), C.anchorCodeHash), T('コントラクトを確認できません。'));
    assert(same(await new Contract(C.nft, nftAbi, reader).ownerOf(BigInt(token)), account),
      T('この CAW NAME は、つないだウォレットの持ち物ではありません。持ち主のウォレットでつないでください。'));
    const request = { to: C.anchor, data };
    request.gasLimit = (await reader.estimateGas({ ...request, from: account })) * 12n / 10n;
    onStatus(T('MetaMaskで送信先と手数料を確認してください。高リスクの警告が出たら、拒否してください。'));
    let hash;
    try { hash = await signer.sendUncheckedTransaction(request); }
    catch (error) {
      if (isRejection(error)) throw new Error(T('MetaMaskで拒否されました。送信していません。'));
      if (isUnauthorized(error)) throw new Error(UNAUTHORIZED);
      throw error;
    }
    onStatus(T('取引を送信しました。再送せず、チェーンへの記録を待っています…'), hash);
    const receipt = await receiptOf(hash, () => {});
    assert(receipt, T('取引の結果をまだ確認できません。再送せず、少し待ってから画面を更新して確かめてください。'));
    assert(Number(receipt.status) === 1, T('取引はチェーン上で失敗しました（手数料はかかっています）。'));
    return { hash, receipt };
  }
  /** Bound v3: one posting key's permission as the chain has it now (posting-key.mjs readDelegation). */
  function readKey(token, address) {
    assert(delegating, T('この画面では、投稿用の鍵は使えません。'));
    return readDelegation({ reader, contracts: C, tokenId: token, key: address });
  }

  /** V3: what happened to the event handed to the validator (lock.via 'validator'). */
  async function checkHanded(lock, resync) {
    const answer = await validatorOf(lock).status(lock.commitment);
    const time = await chainTime().catch(() => null);
    // The Indexer is read last, so it has seen at least what the reads above saw.
    const snapshot = await resync(want(lock.token, lock.commitment));
    const indexed = snapshot.anchors.find((x) => same(x.eventCommitment, lock.commitment));
    const { verdict, reason } = handedVerdict({ indexed, validator: answer, chainTime: time, expiresAt: lock.expiresAt });
    if (verdict === 'recorded' || verdict === 'failed') release();
    return { via: 'validator', verdict, reason, indexed,
      validatorState: answer.reached && answer.status === 200 ? answer.body?.status : null,
      held: answer.reached && answer.status === 200 ? answer.body?.held || null : null,
      // Only the validator's own answer counts; a 5xx is this PC's server saying it could not reach it.
      reached: answer.reached && answer.status < 500 };
  }

  /** Waits (up to 3 minutes) for the receipt, reading through this PC's server. */
  async function receiptOf(hash, onNonce) {
    let nonceKnown = false;
    for (const end = now() + 180000; now() < end; await sleep(2000)) {
      if (!nonceKnown) {
        const sent = await reader.getTransaction(hash).catch(() => null);
        if (sent) { nonceKnown = true; onNonce(sent.nonce); }
      }
      const receipt = await reader.getTransactionReceipt(hash).catch(() => null);
      if (receipt) return receipt;
    }
    return null;
  }

  /**
   * After a send whose result is unknown: reads the chain and the Indexer and
   * lifts the stop only when the outcome is certain. Sends nothing.
   * Returns { verdict, indexed } (verdict 'none' when nothing was waiting).
   */
  async function checkPending({ resync }) {
    const lock = pending();
    if (!lock) return { verdict: 'none' };
    assert(!lock.broken && /^0x[0-9a-f]{64}$/i.test(lock.commitment || '') && /^0x[0-9a-f]{40}$/i.test(lock.account || ''),
      T('前の送信の記録を読み取れません。'));
    if (v3 && lock.via === 'validator') return checkHanded(lock, resync);
    const receipt = lock.hash ? await reader.getTransactionReceipt(lock.hash) : null;
    const known = Boolean(receipt) || (lock.hash ? Boolean(await reader.getTransaction(lock.hash)) : false);
    const [latestNonce, pendingNonce, chainIndex] = await Promise.all([
      reader.getTransactionCount(lock.account, 'latest'), reader.getTransactionCount(lock.account, 'pending'),
      new Contract(C.anchor, anchorAbi, reader).nextCommitIndex(C.nft, BigInt(lock.token))]);
    // The Indexer is read last, so it has seen at least what the chain reads above saw.
    const snapshot = await resync(want(lock.token, lock.commitment, lock.resigned?.commitment));
    const indexed = snapshot.anchors.find((x) => same(x.eventCommitment, lock.commitment));
    // Signed again for the owner's own send: the waiting event it replaced may have
    // been recorded instead (the same place in the history takes only one).
    const before = lock.resigned && !indexed ? snapshot.anchors.find((x) => same(x.eventCommitment, lock.resigned.commitment)) : null;
    if (before) { release(); return { via: 'own', verdict: 'recorded', indexed: before, receipt: Boolean(receipt), hash: lock.hash || null }; }
    let verdict = pendingVerdict({ pending: lock, indexed, receipt, known, latestNonce, pendingNonce, chainIndex, now: now() });
    if (v3 && lock.via === 'own') {
      // A V3 receipt can be a success that skipped the event.
      const skipped = !indexed && receipt && Number(receipt.status) === 1 ? skippedIn(receipt, C.anchor, lock.commitment) : null;
      if (skipped) { release(); return { via: 'own', verdict: 'failed', reason: skipped, receipt: true, hash: lock.hash }; }
      // Not sent, replaced or failed: it is the validator's again (sent directly from the
      // start, there is no validator: the stop is lifted and it can be signed again).
      if (!lock.direct && ['not-sent', 'replaced', 'failed'].includes(verdict)) {
        // Signed again: the waiting event it replaced is the one that goes back.
        const back = lock.resigned
          ? { via: 'validator', validator: lock.validator, account: lock.account, token: lock.token, index: lock.index,
            commitment: lock.resigned.commitment, item: lock.resigned.item, expiresAt: lock.resigned.expiresAt, handedAt: lock.resigned.handedAt }
          : { ...lock, via: 'validator', hash: undefined, nonce: undefined, sentAt: undefined };
        keep(back);
        await handedBack(back.item, validatorOf(back)); // back in the validator's line (checkHanded below shows where it stands)
        return checkHanded(pending(), resync);
      }
    }
    if (verdict !== 'wait') release();
    return { verdict, indexed, receipt: Boolean(receipt), hash: lock.hash || null };
  }

  return {
    connect, restore, forget, nameOf, verify, quote, sign, send, handOver, sendOwn, resignNeeded, cancelHanded, handedMoved, sendDirect, useValidator,
    checkPending, pending, reader, v3, v4, delegating, holderTransaction, readKey, chainTime,
    get direct() { return direct; }, get validatorBase() { return validatorBase; },
    get account() { return account; }, get provider() { return wallet; }, get signer() { return signer; }
  };
}

/** Plain words for what checkPending found. */
export function pendingMessage({ verdict, indexed, receipt, via, reason, validatorState, reached, held, sentBeforeCancel }) {
  if (verdict === 'none') return { text: T('結果を確認していない送信はありません。'), ok: true };
  if (verdict === 'cancelled') return { ok: true, text: T('送るのをやめました。送り役（バリデーター）の順番待ちから外したので、この記録は送られません（CAW も引かれません）。止めていたのを解いたので、新しく投稿などができます。') };
  if (sentBeforeCancel && verdict === 'recorded' && indexed?.admission === 'VALID_PENDING_FINALITY') return { ok: true, recorded: true, text: SENT_BEFORE_CANCEL };
  if (sentBeforeCancel && verdict === 'wait') return { ok: false, waiting: true, text: T('この記録は、送り役（バリデーター）がすでに送っていました。Indexerがまだ読み取っていないので、少し待って「前の送信結果を確認」を押してください。チェーンの記録は取り消せません。') };
  if (via === 'validator' || (via === 'own' && verdict === 'failed' && reason)) {
    if (verdict === 'recorded') return indexed?.admission === 'VALID_PENDING_FINALITY'
      ? { ok: true, recorded: true, text: T('記録はチェーンに記録され、Indexerでも確認できました。最終確定は未確認です。') }
      : { ok: true, text: T('記録はチェーンに届きましたが、Indexerは有効な記録として扱っていません（{x}）。停止は解除しました。', { x: (indexed?.reason || indexed?.admission) }) };
    if (verdict === 'failed') return { ok: true, text: T('記録されませんでした。{validatorWords} 停止を解除しました。', { validatorWords: validatorWords(reason) }) };
    if (verdict === 'wait') return { ok: false, waiting: true, text: validatorState === 'committed'
      ? T('チェーンには記録されました。Indexerがまだ読み取っていません。少し待って、もう一度「前の送信結果を確認」を押してください。')
      : T('{x}バリデーターが送るのを待っています（送信待ち）。少し待って、もう一度「前の送信結果を確認」を押してください。急ぐときは「自分で送る」、やめるときは「送るのをやめる」も使えます。', { x: (held ? validatorWords(held) + ' ' : '') }) };
    return { ok: false, waiting: true, text: (reached ? T('バリデーターはこの記録を知らないと答えました。') : T('バリデーターにつながりません。')) +
      T('署名の期限が過ぎるまでは、記録される可能性があります（期限が過ぎれば、送られずに終わります）。') +
      T('再送せず、少し待ってもう一度確認するか、「{self}」か「{stop}」を使ってください。', { self: T('自分で送る'), stop: T('送るのをやめる') }) };
  }
  if (verdict === 'wait') return { ok: false, text: receipt
    ? T('取引はチェーンに記録されましたが、Indexerがまだ読み取っていません。少し待って、もう一度「前の送信結果を確認」を押してください。再送しないでください。')
    : T('前の送信の結果はまだ確定していません。数分待って、もう一度「前の送信結果を確認」を押してください。再送しないでください。') };
  if (verdict === 'recorded') return indexed?.admission === 'VALID_PENDING_FINALITY'
    ? { ok: true, recorded: true, text: T('前の送信はチェーンに記録され、Indexerでも確認できました。最終確定は未確認です。') }
    : { ok: true, text: T('前の送信はチェーンに記録されましたが、Indexerは有効な記録として扱っていません（{admission}）。停止は解除しました。', { admission: indexed?.admission }) };
  if (verdict === 'failed') return { ok: true, text: T('前の取引はチェーン上で失敗しており、記録されていません（手数料はかかっています）。停止を解除しました。') };
  if (verdict === 'replaced') return { ok: true, text: T('前の取引は別の取引に置き換えられ、記録されていません。停止を解除しました。') };
  return { ok: true, text: T('前の送信はチェーンに届いていませんでした。停止を解除しました。') };
}
