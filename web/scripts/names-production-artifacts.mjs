// SPDX-License-Identifier: AGPL-3.0-or-later
// Copies what the production placement pages deploy (ABI, creation code,
// runtime code, immutable positions) out of the Foundry build into three
// files under web/src/ (one per contract, so each stays small enough to
// handle on its own), together with the mark data URI (assets/caw-mark.png)
// the names page passes to CawNamesV2:
//   names-production-artifacts-launcher.json  CawNamesV2Launcher + the mark
//   names-production-artifacts-names.json     CawNamesV2
//   names-production-artifacts-anchor.json    CAWDBPAnchorV4Bound
//   testnet-token-artifact.json               TestCAWFaucet (the testnet's testCAW, docs/TESTNET.md)
//   forge build && node web/scripts/names-production-artifacts.mjs          (write)
//   forge build && node web/scripts/names-production-artifacts.mjs --check  (fail when out of date)
//
// CawNamesV2 and CAWDBPAnchorV4Bound carry immutables, so their runtime code
// is only complete once the deployment values are written in. Each immutable
// position is therefore given the name of the variable it belongs to: the
// names are read from the contract source in declaration order and matched to
// the artifact's immutable references, whose keys (solc AST ids) ascend in
// that same order for these single-file contracts. The counts must agree, or
// this script refuses to write anything. The placement pages rebuild the
// expected runtime from the named values (names-production-core.mjs), and the
// mapping was confirmed against a local Anvil placement of the exact
// production settings (see docs/PRODUCTION_PLACEMENT.md).
import { readFileSync, writeFileSync } from 'node:fs';
import { markDataUriFromFile } from '../../indexer/src/mark-data-uri.mjs';

const CONTRACTS = {
  launcher: ['CawNamesV2Launcher.sol', 'CawNamesV2Launcher', null],
  names: ['CawNamesV2.sol', 'CawNamesV2', '../../src/CawNamesV2.sol'],
  anchorBound: ['CAWDBPAnchorV4Bound.sol', 'CAWDBPAnchorV4Bound', '../../src/CAWDBPAnchorV4Bound.sol'],
  faucet: ['TestCAWFaucet.sol', 'TestCAWFaucet', '../../src/trial/TestCAWFaucet.sol']
};
const out = new URL('../../out/', import.meta.url);
const header = { solc: '0.8.30', evmVersion: 'cancun', optimizerRuns: 200 };

/** The immutable variable names of a contract source, in declaration order. */
function immutableNames(sourceUrl) {
  const source = readFileSync(sourceUrl, 'utf8');
  return [...source.matchAll(/^\s*\w+(?:\s*<[^>]*>)?(?:\s+public)?\s+immutable\s+(?:public\s+)?(\w+)\s*;/gm)].map((m) => m[1]);
}

function immutablesOf(json, sourceUrl, contract) {
  const refs = json.deployedBytecode.immutableReferences || {};
  const keys = Object.keys(refs).sort((a, b) => Number(a) - Number(b));
  if (!keys.length) return [];
  if (!sourceUrl) throw new Error(contract + ' has immutables but no source to name them from');
  const names = immutableNames(new URL(sourceUrl, import.meta.url));
  if (names.length !== keys.length) {
    throw new Error(contract + ': ' + names.length + ' immutable declarations in source but ' +
      keys.length + ' immutable references in the build; refusing to guess the mapping');
  }
  return keys.flatMap((key, i) => refs[key].map(({ start, length }) => {
    if (length !== 32) throw new Error(contract + ': unexpected immutable length ' + length);
    return { start, length, name: names[i] };
  })).sort((a, b) => a.start - b.start);
}

const built = {};
for (const [key, [file, name, source]] of Object.entries(CONTRACTS)) {
  const json = JSON.parse(readFileSync(new URL(file + '/' + name + '.json', out), 'utf8'));
  if (!/^0x[0-9a-f]+$/.test(json.bytecode.object) || !/^0x[0-9a-f]+$/.test(json.deployedBytecode.object)) throw new Error('Unlinked or missing bytecode: ' + name);
  built[key] = { contract: name, abi: json.abi, bytecode: json.bytecode.object, runtime: json.deployedBytecode.object,
    immutables: immutablesOf(json, source, name) };
}
const mark = await markDataUriFromFile(new URL('../../assets/caw-mark.png', import.meta.url).pathname);
const files = {
  'names-production-artifacts-launcher.json': { ...header, launcher: built.launcher, mark },
  'names-production-artifacts-names.json': { ...header, names: built.names },
  'names-production-artifacts-anchor.json': { ...header, anchorBound: built.anchorBound },
  'testnet-token-artifact.json': { ...header, token: built.faucet }
};
const check = process.argv.includes('--check');
for (const [name, content] of Object.entries(files)) {
  const target = new URL('../src/' + name, import.meta.url);
  const text = JSON.stringify(content) + '\n';
  if (check) {
    if (readFileSync(target, 'utf8') !== text) {
      console.error('web/src/' + name + ' is out of date. Run: forge build && node web/scripts/names-production-artifacts.mjs');
      process.exit(1);
    }
  } else {
    writeFileSync(target, text);
    console.log('Wrote', target.pathname, text.length, 'bytes');
  }
}
if (check) console.log('names-production artifacts match the Foundry build.');
