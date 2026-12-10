// SPDX-License-Identifier: AGPL-3.0-or-later
// Switches the wallet to 42 Chain (421018), or to the 42 Chain Testnet
// (421018001) on the testnet site. By default it only asks the wallet to
// switch to a network it already has (the trial pages on this PC). The 42GRAM
// screen passes { add: true }: when the wallet does not know the chain yet (a
// new user, or a newly made wallet), it offers to add it with the fixed
// settings of chains.mjs (never anything taken from a page or a link), then
// checks the chain again.
import { T } from './i18n/index.mjs';
import { CHAINS, walletChainParams } from './chains.mjs';

export const CHAIN_42 = Object.freeze({
  ...walletChainParams(CHAINS.mainnet),
  rpcUrls: Object.freeze([CHAINS.mainnet.rpc]),
  nativeCurrency: Object.freeze({ ...CHAINS.mainnet.currency }),
  blockExplorerUrls: Object.freeze([CHAINS.mainnet.explorer])
});
// Whether the wallet said no itself (then nothing more is asked of it).
const refused = (e) => e?.code === 4001 || e?.data?.originalError?.code === 4001 || /reject|denied|cancel/i.test(String(e?.message || ''));
// A request already waiting in the wallet: asking again only stacks another one.
const pending = (e) => e?.code === -32002;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Switches the wallet to the chain. With { add }, a wallet that does not take the switch is asked to add
 * the chain: MetaMask says 4902 ("Unrecognized chain ID"), but wallets' own browsers on phones answer in
 * their own words (2026-12-09, a tester: "Invalid chain id: 0x19183991" with 「チェーンは存在しません」), so
 * any answer but the user's own no (or a request still waiting) is taken as "not known yet". Some wallets add
 * without switching, and on phones the new chain shows a moment late: after adding, it switches once more and
 * reads the chain a few times. A wallet that cannot add it gets the settings to type in by hand.
 */
export async function selectInfiniteDrive(provider, { add = false, chain = CHAINS.mainnet, pause = wait } = {}) {
  if (!provider || typeof provider.request !== 'function') throw new Error(T('MetaMaskが見つかりません。'));
  const params = walletChainParams(chain);
  const selected = async () => BigInt(await provider.request({ method: 'eth_chainId' })) === chain.id;
  let added = false;
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: params.chainId }] });
  } catch (error) {
    if (!add || refused(error) || pending(error)) throw error;
    try {
      await provider.request({ method: 'wallet_addEthereumChain', params: [params] });
    } catch (addError) {
      if (refused(addError) || pending(addError)) throw addError;
      throw new Error(handSettings(chain, addError?.message || error?.message));
    }
    added = true;
  }
  let ok = await selected();
  if (!ok && added) {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: params.chainId }] }).catch(() => {});
    for (let i = 0; i < 3 && !(ok = await selected()); i++) await pause(700);
  }
  if (!ok) {
    throw new Error(chain.testnet ? T('42 Chain Testnet に切り替わりませんでした。') : T('42 Chainに切り替わりませんでした。'));
  }
  return { added };
}

/** What to type into a wallet that cannot add the chain itself (the fixed settings of chains.mjs). */
export function handSettings(chain, said = '') {
  return T('このウォレットに {name} を追加できませんでした。ウォレットのネットワーク設定で次のとおり追加してから、もう一度お試しください。ネットワーク名：{name}／RPC：{rpc}／チェーンID：{id}／通貨：{symbol}／エクスプローラー：{explorer}',
    { name: chain.name, rpc: chain.rpc, id: String(chain.id), symbol: chain.currency.symbol, explorer: chain.explorer })
    + (said ? T('（ウォレットの返事：{said}）', { said: String(said).slice(0, 120) }) : '');
}
