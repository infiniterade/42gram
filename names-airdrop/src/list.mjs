// SPDX-License-Identifier: AGPL-3.0-or-later
// The delivery list for CawNamesV2: which QL1 CAW NAMEs are delivered on
// Infinite Drive at launch, to whom, and with which token IDs.
//
// Input is a snapshot of the QL1 CawName contract at one block (see
// scripts/snapshot-ql1.mjs). Output is an OpenZeppelin StandardMerkleTree over
// [tokenId, owner, name] ("uint256", "address", "string"); its root is written
// into CawNamesV2 at deployment, and the tree file is published so that anyone
// can rebuild the root and every proof.
//
// Rules (decided 2026-11-15):
// - Every QL1 name is delivered to its owner at the snapshot block, free, with
//   the same token ID.
// - Names are a-z and 0-9, 1-255 characters, as on caw.is.
// - A name whose owner is a contract at the snapshot block is not delivered
//   (the same address on Infinite Drive is usually not the same program). It
//   becomes an ordinary free name there.
// - Names listed in exclude.json are not delivered, each with the reason
//   written there. Each entry names both the token ID and the name, and the
//   build stops if the snapshot does not have exactly that pair.
// - Entries marked "mintAtLaunch" are minted for the operator when CawNamesV2
//   is deployed, at the normal price, before any delivery, with their QL1
//   token IDs (elonmusk #1 and donaldtrump #2: with the previous developer on
//   QL1, not copied). Their names and IDs can never also be on the list.
// - New names minted on Infinite Drive get IDs after the highest QL1 ID.
import { StandardMerkleTree } from '@openzeppelin/merkle-tree';
import { getAddress } from 'ethers';

export const LEAF_ENCODING = ['uint256', 'address', 'string'];
export const NAME = /^[a-z0-9]{1,255}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

export class ListError extends Error {}

/** Checks the exclude list: [{ tokenId, name, why }], each ID and name once. */
export function readExclusions(exclude = []) {
  if (!Array.isArray(exclude)) throw new ListError('The exclude list must be an array.');
  const byId = new Map();
  const names = new Set();
  for (const x of exclude) {
    const tokenId = BigInt(x?.tokenId ?? 0);
    if (tokenId <= 0n || typeof x.name !== 'string' || typeof x.why !== 'string' || !x.why.trim()) {
      throw new ListError('Each excluded name needs tokenId, name and why: ' + JSON.stringify(x));
    }
    if (byId.has(tokenId) || names.has(x.name)) throw new ListError('Excluded twice: #' + tokenId + ' ' + x.name);
    if (x.mintAtLaunch !== undefined && typeof x.mintAtLaunch !== 'boolean') {
      throw new ListError('mintAtLaunch must be true or false: ' + x.name);
    }
    if (x.mintAtLaunch && !NAME.test(x.name)) throw new ListError('A launch name must be a valid name: ' + x.name);
    byId.set(tokenId, x);
    names.add(x.name);
  }
  return byId;
}

/**
 * Checks a snapshot and decides what is delivered.
 * @param {{ chainId: number, contract: string, block: number, entries: Array<{ tokenId: number|string, name: string, owner: string, ownerIsContract: boolean }> }} snapshot
 * @param {Array<{ tokenId: number, name: string, why: string }>} exclude names not to deliver (exclude.json)
 * @returns {{ deliver: Array<{ tokenId: bigint, owner: string, name: string }>, left: Array<{ tokenId: bigint, owner: string, name: string, reason: string }>, firstMintId: bigint }}
 */
export function decide(snapshot, exclude = []) {
  if (!snapshot || !Array.isArray(snapshot.entries) || snapshot.entries.length === 0) {
    throw new ListError('The snapshot has no names.');
  }
  const excluded = readExclusions(exclude);
  const excludedSeen = new Set();
  const ids = new Set();
  const names = new Map();
  const deliver = [];
  const left = [];
  let highest = 0n;
  for (const entry of snapshot.entries) {
    const tokenId = BigInt(entry.tokenId);
    if (tokenId <= 0n) throw new ListError('Token ID must be 1 or more: ' + entry.tokenId);
    if (ids.has(tokenId)) throw new ListError('Token ID appears twice: ' + tokenId);
    ids.add(tokenId);
    if (tokenId > highest) highest = tokenId;
    if (typeof entry.name !== 'string') throw new ListError('Name missing for #' + tokenId);
    if (names.has(entry.name)) {
      throw new ListError('Name appears twice: ' + entry.name + ' (#' + names.get(entry.name) + ', #' + tokenId + ')');
    }
    names.set(entry.name, tokenId);
    if (typeof entry.owner !== 'string' || !ADDRESS.test(entry.owner)) {
      throw new ListError('Owner is not an address for #' + tokenId);
    }
    if (typeof entry.ownerIsContract !== 'boolean') {
      throw new ListError('Owner type (wallet or contract) missing for #' + tokenId);
    }
    const item = { tokenId, owner: getAddress(entry.owner), name: entry.name };
    const exclusion = excluded.get(tokenId);
    if (exclusion) {
      if (exclusion.name !== entry.name) {
        throw new ListError('exclude.json says #' + tokenId + ' is ' + exclusion.name + ', but the snapshot has ' + entry.name);
      }
      excludedSeen.add(tokenId);
      left.push({ ...item, reason: 'excluded', why: exclusion.why, mintAtLaunch: exclusion.mintAtLaunch === true });
    } else if (item.owner === ZERO_ADDRESS) left.push({ ...item, reason: 'no-owner' });
    else if (!NAME.test(entry.name)) left.push({ ...item, reason: 'invalid-name' });
    else if (entry.ownerIsContract) left.push({ ...item, reason: 'contract-owner' });
    else deliver.push(item);
  }
  for (const [tokenId, x] of excluded) {
    if (!excludedSeen.has(tokenId)) throw new ListError('exclude.json names #' + tokenId + ' ' + x.name + ', which the snapshot does not have');
  }
  deliver.sort((a, b) => (a.tokenId < b.tokenId ? -1 : 1));
  left.sort((a, b) => (a.tokenId < b.tokenId ? -1 : 1));
  if (deliver.length === 0) throw new ListError('Nothing to deliver.');
  const launchNames = left.filter((x) => x.mintAtLaunch).map((x) => ({ tokenId: x.tokenId.toString(), name: x.name }));
  return { deliver, left, firstMintId: highest + 1n, launchNames };
}

/** The Merkle tree of the names to deliver. */
export function makeTree(deliver) {
  return StandardMerkleTree.of(deliver.map((d) => [d.tokenId.toString(), d.owner, d.name]), LEAF_ENCODING);
}

/**
 * Everything published and used at deployment: the snapshot facts, what is
 * delivered, what is left out and why, and the tree (with the root).
 */
export function buildList(snapshot, exclude = []) {
  const { deliver, left, firstMintId, launchNames } = decide(snapshot, exclude);
  const tree = makeTree(deliver);
  const counts = {};
  for (const item of left) counts[item.reason] = (counts[item.reason] || 0) + 1;
  return {
    format: 'cawnames-v2-airdrop/1',
    source: {
      chainId: snapshot.chainId,
      contract: snapshot.contract,
      block: snapshot.block,
      blockHash: snapshot.blockHash ?? null,
      blockTime: snapshot.blockTime ?? null,
      names: snapshot.entries.length
    },
    deploy: { root: tree.root, total: deliver.length, firstMintId: firstMintId.toString(), launchNames },
    leftOut: {
      counts,
      names: left.map((x) => ({
        tokenId: x.tokenId.toString(), owner: x.owner, name: x.name, reason: x.reason,
        ...(x.why ? { why: x.why } : {}), ...(x.mintAtLaunch ? { mintAtLaunch: true } : {})
      }))
    },
    tree: tree.dump()
  };
}

/** Loads a published list and checks that its tree and constructor values agree. */
export function loadList(list) {
  if (list?.format !== 'cawnames-v2-airdrop/1') throw new ListError('Not a CawNamesV2 delivery list.');
  const tree = StandardMerkleTree.load(list.tree);
  tree.validate();
  if (tree.root !== list.deploy.root) throw new ListError('The root does not match the tree.');
  let count = 0;
  let highest = 0n;
  for (const [, [id, owner, name]] of tree.entries()) {
    count += 1;
    if (BigInt(id) > highest) highest = BigInt(id);
    if (!NAME.test(name) || owner === ZERO_ADDRESS) throw new ListError('A listed name cannot be delivered: #' + id);
  }
  if (count !== list.deploy.total) throw new ListError('The total does not match the tree.');
  const launch = list.deploy.launchNames ?? [];
  if (!Array.isArray(launch)) throw new ListError('The launch names must be a list.');
  const launchIds = launch.map((x) => BigInt(x?.tokenId ?? 0));
  const launchNames = launch.map((x) => x?.name);
  if (new Set(launchNames).size !== launch.length || !launchNames.every((n) => typeof n === 'string' && NAME.test(n))) {
    throw new ListError('The launch names must be distinct, valid names.');
  }
  if (new Set(launchIds.map(String)).size !== launch.length || launchIds.some((id) => id <= 0n || id >= BigInt(list.deploy.firstMintId))) {
    throw new ListError('The launch IDs must be distinct and between 1 and firstMintId - 1.');
  }
  const listedNames = new Set([...tree.entries()].map(([, v]) => v[2]));
  const listedIds = new Set([...tree.entries()].map(([, v]) => BigInt(v[0]).toString()));
  for (const [i, name] of launchNames.entries()) {
    if (listedNames.has(name)) throw new ListError('A launch name is also on the list, so it could never be delivered: ' + name);
    if (listedIds.has(launchIds[i].toString())) {
      throw new ListError('A launch ID is also on the list, so it could never be delivered: #' + launchIds[i]);
    }
  }
  if (highest >= BigInt(list.deploy.firstMintId)) throw new ListError('A listed ID is not below firstMintId.');
  return tree;
}

/** The delivery batches: CawNamesV2.Drop values, in token-ID order. */
export function batches(tree, size = 100) {
  const drops = [];
  for (const [index, [id, owner, name]] of tree.entries()) {
    drops.push({ tokenId: BigInt(id), owner, name, proof: tree.getProof(index) });
  }
  drops.sort((a, b) => (a.tokenId < b.tokenId ? -1 : 1));
  const out = [];
  for (let i = 0; i < drops.length; i += size) out.push(drops.slice(i, i + size));
  return out;
}
