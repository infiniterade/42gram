// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { AbiCoder, keccak256, concat } from 'ethers';
import { StandardMerkleTree } from '@openzeppelin/merkle-tree';
import { readFileSync } from 'node:fs';
import { ListError, batches, buildList, decide, loadList, makeTree } from '../src/list.mjs';
import { syntheticSnapshot } from '../src/synthetic.mjs';

const A = '0x' + '11'.repeat(20);
const B = '0x' + '22'.repeat(20);
const C = '0x' + '33'.repeat(20);
const LONG51 = '123456789012345678901234567890123456789012345678901';

const snap = (entries) => ({ chainId: 766, contract: '0x864f08Af11F6DC2c0De42562e4664d4f033D393f', block: 100, entries });
const e = (tokenId, name, owner = A, ownerIsContract = false) => ({ tokenId, name, owner, ownerIsContract });

test('delivers wallet-held names with their QL1 IDs and leaves contract-held names out', () => {
  const { deliver, left, firstMintId } = decide(snap([
    e(3, 'neptune'), e(1, 'elonmusk', B), e(1983, LONG51, C), e(2, 'held', '0x' + '44'.repeat(20), true)
  ]));
  assert.deepEqual(deliver.map((d) => [d.tokenId, d.name]), [[1n, 'elonmusk'], [3n, 'neptune'], [1983n, LONG51]]);
  assert.deepEqual(left.map((x) => [x.tokenId, x.reason]), [[2n, 'contract-owner']]);
  assert.equal(firstMintId, 1984n, 'after the highest QL1 ID, delivered or not');
});

test('names follow caw.is: a-z and 0-9, 1 to 255 characters', () => {
  const { deliver, left } = decide(snap([
    e(1, 'z'.repeat(255)), e(2, 'z'.repeat(256)), e(3, 'Upper'), e(4, 'with_underscore'), e(5, 'ok'),
    e(6, 'gone', '0x' + '00'.repeat(20))
  ]));
  assert.deepEqual(deliver.map((d) => d.tokenId), [1n, 5n]);
  assert.deepEqual(left.map((x) => [x.tokenId, x.reason]),
    [[2n, 'invalid-name'], [3n, 'invalid-name'], [4n, 'invalid-name'], [6n, 'no-owner']]);
});

test('a broken snapshot stops the build instead of producing a list that cannot finish', () => {
  assert.throws(() => decide(snap([e(1, 'a'), e(1, 'b')])), /appears twice/);
  assert.throws(() => decide(snap([e(1, 'a'), e(2, 'a')])), /Name appears twice/);
  assert.throws(() => decide(snap([e(0, 'a')])), /1 or more/);
  assert.throws(() => decide(snap([e(1, 'a', 'nobody')])), /not an address/);
  assert.throws(() => decide(snap([{ tokenId: 1, name: 'a', owner: A }])), /Owner type/);
  assert.throws(() => decide(snap([])), ListError);
  assert.throws(() => decide(snap([e(1, 'a', A, true)])), /Nothing to deliver/);
});

test('names in the exclude list are left out with their reason, checked against the snapshot', () => {
  const why = 'With the previous developer; the operator mints it.';
  const exclude = [{ tokenId: 1, name: 'elonmusk', why }, { tokenId: 2, name: 'donaldtrump', why }];
  const s = snap([e(1, 'elonmusk', B), e(2, 'donaldtrump', B), e(3, 'neptune'), e(4, 'held', C, true)]);
  const { deliver, left, firstMintId } = decide(s, exclude);
  assert.deepEqual(deliver.map((d) => d.name), ['neptune']);
  assert.deepEqual(left.map((x) => [x.tokenId, x.reason]), [[1n, 'excluded'], [2n, 'excluded'], [4n, 'contract-owner']]);
  assert.equal(left[0].why, why);
  assert.equal(firstMintId, 5n);
  const list = buildList(s, exclude);
  assert.deepEqual(list.leftOut.counts, { excluded: 2, 'contract-owner': 1 });
  assert.equal(list.leftOut.names[0].why, why);

  assert.throws(() => decide(s, [{ tokenId: 1, name: 'donaldtrump', why }]), /snapshot has elonmusk/);
  assert.throws(() => decide(s, [{ tokenId: 9, name: 'nobody', why }]), /does not have/);
  assert.throws(() => decide(s, [{ tokenId: 1, name: 'elonmusk' }]), /needs tokenId, name and why/);
  assert.throws(() => decide(s, [exclude[0], exclude[0]]), /Excluded twice/);
});

test('exclude.json leaves out elonmusk (#1) and donaldtrump (#2) and mints them at launch', () => {
  const exclude = JSON.parse(readFileSync(new URL('../exclude.json', import.meta.url), 'utf8'));
  assert.deepEqual(exclude.map((x) => [x.tokenId, x.name, x.mintAtLaunch]), [[1, 'elonmusk', true], [2, 'donaldtrump', true]]);
  assert.ok(exclude.every((x) => x.why.length > 20));
});

test('launch names come from exclude.json and can never also be on the list', () => {
  const why = 'Minted by the operator at deployment.';
  const s = snap([e(1, 'elonmusk', B), e(2, 'donaldtrump', B), e(3, 'neptune'), e(4, 'kept', B)]);
  const list = buildList(s, [
    { tokenId: 1, name: 'elonmusk', why, mintAtLaunch: true },
    { tokenId: 2, name: 'donaldtrump', why, mintAtLaunch: true },
    { tokenId: 4, name: 'kept', why }
  ]);
  assert.deepEqual(list.deploy.launchNames, [{ tokenId: '1', name: 'elonmusk' }, { tokenId: '2', name: 'donaldtrump' }]);
  assert.equal(list.leftOut.names[0].mintAtLaunch, true);
  assert.equal(list.leftOut.names[2].mintAtLaunch, undefined);
  assert.ok(loadList(JSON.parse(JSON.stringify(list))));

  const clash = JSON.parse(JSON.stringify(list));
  clash.deploy.launchNames = [{ tokenId: '1', name: 'neptune' }];
  assert.throws(() => loadList(clash), /launch name is also on the list/);
  clash.deploy.launchNames = [{ tokenId: '3', name: 'elonmusk' }];
  assert.throws(() => loadList(clash), /launch ID is also on the list/);
  clash.deploy.launchNames = [{ tokenId: '1', name: 'elonmusk' }, { tokenId: '2', name: 'elonmusk' }];
  assert.throws(() => loadList(clash), /distinct/);
  clash.deploy.launchNames = [{ tokenId: '1', name: 'elonmusk' }, { tokenId: '1', name: 'donaldtrump' }];
  assert.throws(() => loadList(clash), /launch IDs/);
  clash.deploy.launchNames = [{ tokenId: '5', name: 'elonmusk' }];
  assert.throws(() => loadList(clash), /launch IDs/, 'not at or above firstMintId (5)');
  assert.throws(() => decide(s, [{ tokenId: 1, name: 'elonmusk', why, mintAtLaunch: 'yes' }]), /true or false/);
});

test('each leaf is what CawNamesV2 hashes: keccak256(keccak256(abi.encode(id, owner, name)))', () => {
  const tree = makeTree([{ tokenId: 1983n, owner: C, name: LONG51 }, { tokenId: 1n, owner: B, name: 'elonmusk' }]);
  const solidityLeaf = (id, owner, name) =>
    keccak256(keccak256(AbiCoder.defaultAbiCoder().encode(['uint256', 'address', 'string'], [id, owner, name])));
  for (const [index, value] of tree.entries()) {
    assert.equal(tree.leafHash(value), solidityLeaf(...value));
    // MerkleProof.verify: hash pairs in sorted order up to the root.
    let node = solidityLeaf(...value);
    for (const sibling of tree.getProof(index)) node = keccak256(node < sibling ? concat([node, sibling]) : concat([sibling, node]));
    assert.equal(node, tree.root);
  }
});

test('the published list loads back and refuses edits', () => {
  const list = buildList(snap([e(1, 'elonmusk', B), e(2, 'held', C, true), e(5, 'caw')]));
  assert.deepEqual(list.deploy.total, 2);
  assert.equal(list.deploy.firstMintId, '6');
  assert.deepEqual(list.leftOut.counts, { 'contract-owner': 1 });
  const json = JSON.parse(JSON.stringify(list));
  assert.equal(loadList(json).root, list.deploy.root);
  assert.equal(StandardMerkleTree.load(json.tree).root, list.deploy.root, 'plain OpenZeppelin tools agree');

  assert.throws(() => loadList({ ...json, deploy: { ...json.deploy, total: 3 } }), /total/);
  assert.throws(() => loadList({ ...json, deploy: { ...json.deploy, root: '0x' + 'ab'.repeat(32) } }), /root/);
  assert.throws(() => loadList({ ...json, deploy: { ...json.deploy, firstMintId: '5' } }), /firstMintId/);
  const edited = JSON.parse(JSON.stringify(json));
  edited.tree.values[0].value[1] = A;
  assert.throws(() => loadList(edited));
});

test('batches cover every listed name once, in ID order', () => {
  const list = buildList(syntheticSnapshot({ total: 1000, contractOwned: 2 }));
  const tree = loadList(list);
  const parts = batches(tree, 64);
  assert.equal(parts.length, Math.ceil(998 / 64));
  const ids = parts.flat().map((d) => d.tokenId);
  assert.equal(ids.length, 998);
  assert.equal(new Set(ids).size, 998);
  assert.deepEqual(ids, [...ids].sort((a, b) => (a < b ? -1 : 1)));
  for (const d of parts.flat().slice(0, 50)) {
    assert.ok(tree.verify([d.tokenId.toString(), d.owner, d.name], d.proof));
  }
});

test('the made-up snapshot looks like QL1', () => {
  const s = syntheticSnapshot();
  assert.equal(s.entries.length, 3927);
  assert.equal(new Set(s.entries.map((x) => x.name)).size, 3927);
  assert.equal(s.entries.filter((x) => x.name.length === 3).length, 2);
  assert.equal(s.entries.filter((x) => x.name.length === 51).length, 1);
  assert.equal(s.entries.filter((x) => x.ownerIsContract).length, 3);
  assert.deepEqual([s.entries[0].name, s.entries[1].name], ['elonmusk', 'donaldtrump']);
  const list = buildList(s);
  assert.equal(list.deploy.total, 3924);
  assert.equal(list.deploy.firstMintId, '3928');
});
