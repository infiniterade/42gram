// SPDX-License-Identifier: AGPL-3.0-or-later
// Reads every QL1 CAW NAME at one block: token ID, name, owner, and whether the
// owner is a contract. Needs an archive node (state at an old block); the QL1
// reader in indexer/ql1 found that FoxxOne keeps it and mschihuahua does not.
import { AbiCoder, getAddress, toBeHex, zeroPadValue } from 'ethers';

export const QL1_CHAIN_ID = 766;
export const QL1_NAMES = '0x864f08Af11F6DC2c0De42562e4664d4f033D393f';
const TOTAL_SUPPLY = '0x18160ddd';
const TOKEN_URI = '0xc87b56dd';
const OWNER_OF = '0x6352211e';
const abi = AbiCoder.defaultAbiCoder();
const word = (n) => zeroPadValue(toBeHex(n), 32).slice(2);

export class SnapshotError extends Error {}

/** The name inside a QL1 name card (base64 JSON), exactly as written there. */
export function cardName(uri) {
  if (typeof uri !== 'string' || !uri.startsWith('data:application/json;base64,')) return null;
  try {
    const json = new TextDecoder().decode(Uint8Array.from(atob(uri.slice(29)), (c) => c.charCodeAt(0)));
    const name = JSON.parse(json)?.name;
    return typeof name === 'string' ? name : null;
  } catch {
    return null;
  }
}

/**
 * Code at an address means a contract, except an EIP-7702 delegation
 * (0xef0100 + address), which is still a key-controlled wallet.
 */
export function isContractCode(code) {
  if (typeof code !== 'string' || code === '0x' || code === '0x0' || code === '') return false;
  return !/^0xef0100[0-9a-fA-F]{40}$/.test(code);
}

/**
 * @param rpc { call(method, params), batch([{ method, params }]) } (indexer/ql1/src/rpc.mjs)
 * @param options.block block number to read at; the latest block when omitted
 */
export async function snapshotQl1(rpc, { block, contract = QL1_NAMES, onProgress = () => {} } = {}) {
  const chainId = Number(BigInt(await rpc.call('eth_chainId')));
  if (chainId !== QL1_CHAIN_ID) throw new SnapshotError('This RPC is chain ' + chainId + ', not QL1 (766).');
  const number = block ?? Number(BigInt(await rpc.call('eth_blockNumber')));
  const tag = toBeHex(number);
  const header = await rpc.call('eth_getBlockByNumber', [tag, false]);
  if (!header?.hash) throw new SnapshotError('Block ' + number + ' was not found.');
  const supply = Number(BigInt(await rpc.call('eth_call', [{ to: contract, data: TOTAL_SUPPLY }, tag])));
  if (!Number.isSafeInteger(supply) || supply <= 0) throw new SnapshotError('The name contract reports no names.');

  const ids = Array.from({ length: supply }, (_, i) => i + 1);
  const calls = [];
  for (const id of ids) {
    calls.push({ method: 'eth_call', params: [{ to: contract, data: TOKEN_URI + word(id) }, tag] });
    calls.push({ method: 'eth_call', params: [{ to: contract, data: OWNER_OF + word(id) }, tag] });
  }
  const answers = [];
  for (let i = 0; i < calls.length; i += 500) {
    answers.push(...(await rpc.batch(calls.slice(i, i + 500))));
    onProgress({ step: 'names', done: Math.min(supply, (i + 500) / 2), total: supply });
  }
  const entries = ids.map((id, i) => {
    const uri = abi.decode(['string'], answers[2 * i])[0];
    const name = cardName(uri);
    if (name === null) throw new SnapshotError('The card of #' + id + ' has no name.');
    const owner = getAddress(abi.decode(['address'], answers[2 * i + 1])[0]);
    return { tokenId: id, name, owner };
  });

  // An archive node is needed: a pruned node answers old-block calls with
  // errors (which rpc.batch throws), so reaching here means the state was read.
  const owners = [...new Set(entries.map((e) => e.owner))];
  const codes = await rpc.batch(owners.map((owner) => ({ method: 'eth_getCode', params: [owner, tag] })));
  const contractOwner = new Map(owners.map((owner, i) => [owner, isContractCode(codes[i])]));
  onProgress({ step: 'owners', done: owners.length, total: owners.length });

  return {
    chainId,
    contract: getAddress(contract),
    block: number,
    blockHash: header.hash,
    blockTime: Number(BigInt(header.timestamp)),
    entries: entries.map((e) => ({ ...e, ownerIsContract: contractOwner.get(e.owner) }))
  };
}
