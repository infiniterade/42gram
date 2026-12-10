// SPDX-License-Identifier: AGPL-3.0-or-later
import { isBoundFormat, hasDelegation, envelopeSealData, boundValidityWindow } from '../../shared/bound-envelope.mjs';
// Narrowly scoped signer for the isolated Infinite Drive experiments, not the local MVP.
import { encode } from '@ipld/dag-cbor';
import { getAddress, getBytes, hexlify, keccak256, toBeHex, verifyTypedData, zeroPadValue } from 'ethers';
import { EVENT_TYPES, EVENT_TYPES_V4, EVENT_TYPES_V4_BOUND } from './protocol.mjs';
export const TRIAL_CHAIN = 421018n;
// The 42 Chain Testnet (chains.mjs): the public testnet site signs for it.
export const TESTNET_CHAIN = 421018001n;
export const TRIAL_NFT = '0x2B8878725CC7906FADb40D315A97B68C4AF95040';
export const TRIAL_ANCHOR = '0x6ae18c4ed1672c52d3c3140a4288dbc752c0bf4d';
const fail = x => { throw new Error(x); };

/**
 * Signs one event for an Infinite Drive trial collection with the owner's
 * wallet (EIP-712), then builds the DAG-CBOR envelope. Only the kinds listed
 * in `kinds` are signed; supports Infinite Drive and isolated local Anvil 31337.
 * Anchor V4: `payment` { action, receiverContract, receiverTokenId, tip } is
 * signed too (domain version '2', envelope v 2).
 * V4 Bound v2: domain version '3', and the auth additionally signs the
 * validator name and issuedAt. `validatorName` is that name
 * ({ contract, tokenId }); when it is not given the author's own name is the
 * default validator (既定は自分の名前), as an owner submitting their own
 * events names their own name. issuedAt is the signing block's time and
 * expiresAt = issuedAt + TTL (the existing 900 s choice, clamped to 7 days).
 * The envelope seal is added only for the Bound format (anchorFormat set).
 * Bound v3 (posting keys, docs/DELEGATION.md): `signer` may be a posting key
 * the name's holder set; `owner` stays the holder (it is signed), and
 * `signerAddress` is the key's address, which both signatures must recover to.
 */
export async function signMainnetEvent({signer, nft, anchor, kinds, owner, token, ctx, block, body, nonce, payment = null, anchorFormat = null, chainId = TRIAL_CHAIN, validatorName = null, ttlSeconds = 900, signerAddress = null}) {
  if (!Array.isArray(kinds) || !kinds.includes(body?.kind) || !(nonce instanceof Uint8Array) || nonce.length !== 32 ||
    !/^0x[0-9a-f]{64}$/i.test(block?.hash || '') || !Number.isSafeInteger(block?.number) ||
    !Number.isSafeInteger(block?.timestamp)) fail('INVALID_TRIAL_EVENT');
  const bound=isBoundFormat(payment ? 4 : 3,anchorFormat);
  if (signerAddress && !hasDelegation(payment ? 4 : 3,anchorFormat)) fail('NO_POSTING_KEYS');
  const expected = getAddress(signerAddress || owner).toLowerCase();
  if (![TRIAL_CHAIN,TESTNET_CHAIN,31337n].includes(BigInt(chainId))) fail('UNSUPPORTED_SIGNING_CHAIN');
  const bodyDigest = keccak256(encode(body));
  const window = payment ? boundValidityWindow(block.timestamp, ttlSeconds) : null;
  const fields = { chainId:BigInt(chainId),nftContract:getAddress(nft),tokenId:BigInt(token),transferRevision:ctx.revision,
    ownershipBlock:BigInt(block.number),ownershipBlockHash:block.hash,owner:getAddress(owner),sequence:ctx.sequence,
    previousEventDigest:ctx.previousEventDigest,nonce:hexlify(nonce),expiresAt:payment ? window.expiresAt : BigInt(block.timestamp)+900n,bodyDigest };
  if (payment) {
    const {action,receiverContract,receiverTokenId,tip} = payment;
    if (!Number.isInteger(action) || action < 0 || action > 255 || BigInt(tip) < 0n || BigInt(tip) >= (1n << 64n)) fail('INVALID_PAYMENT');
    Object.assign(fields,{action,receiverContract:getAddress(receiverContract),receiverTokenId:BigInt(receiverTokenId),tip:BigInt(tip)});
  }
  if (payment) {
    // The validator name this event's tip may be paid to; default: the author's own name.
    const chosen = validatorName ?? { contract: nft, tokenId: token };
    Object.assign(fields,{validatorContract:getAddress(chosen.contract),validatorTokenId:BigInt(chosen.tokenId),issuedAt:window.issuedAt});
  }
  const types = payment ? EVENT_TYPES_V4_BOUND : EVENT_TYPES;
  const domain = {name:'CAWDBProtocol',version:payment ? '3' : '1',chainId:BigInt(chainId),verifyingContract:getAddress(anchor)};
  const signed = await signer.signTypedData(domain,types,fields);
  if (verifyTypedData(domain,types,fields,signed).toLowerCase() !== expected) fail('SIGNER_MISMATCH');
  const auth = {chainId:Number(chainId),nftContract:getBytes(fields.nftContract),tokenId:getBytes(zeroPadValue(toBeHex(fields.tokenId),32)),
    transferRevision:Number(fields.transferRevision),ownershipBlock:Number(fields.ownershipBlock),
    ownershipBlockHash:getBytes(fields.ownershipBlockHash),owner:getBytes(fields.owner),sequence:Number(fields.sequence),
    previousEventDigest:getBytes(fields.previousEventDigest),nonce:getBytes(fields.nonce),expiresAt:Number(fields.expiresAt),bodyDigest:getBytes(bodyDigest)};
  if (payment) Object.assign(auth,{action:fields.action,receiverContract:getBytes(fields.receiverContract),
    receiverTokenId:getBytes(zeroPadValue(toBeHex(fields.receiverTokenId),32)),
    tip:fields.tip <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(fields.tip) : fields.tip});
  if (payment) Object.assign(auth,{validatorContract:getBytes(fields.validatorContract),
    validatorTokenId:getBytes(zeroPadValue(toBeHex(fields.validatorTokenId),32)),issuedAt:Number(fields.issuedAt)});
  const bytes = encode({v:payment ? 2 : 1,body,auth,sig:getBytes(signed)});
  if (!bytes.length || bytes.length > 8192) fail('INVALID_ENVELOPE_SIZE');
  let envelopeSeal;
  if (bound) {
    const seal=envelopeSealData(fields,bytes,anchor,types);
    envelopeSeal=await signer.signTypedData(seal.domain,seal.types,seal.value);
    if (verifyTypedData(seal.domain,seal.types,seal.value,envelopeSeal).toLowerCase()!==expected) fail('SEAL_SIGNER_MISMATCH');
  }
  return {bytes:hexlify(bytes),commitment:keccak256(bytes),fields,signature:signed,...(bound?{envelopeSeal}:{})};
}

/** The ReCAW trial: CAWID on the first trial anchor, ReCAW and its undo only. */
export function signTrialEvent(args) {
  return signMainnetEvent({ ...args, nft: TRIAL_NFT, anchor: TRIAL_ANCHOR, kinds: ['post.recaw', 'post.unrecaw'] });
}
