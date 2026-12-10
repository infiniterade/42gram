// SPDX-License-Identifier: AGPL-3.0-or-later
// Copies what the names-trial page deploys (ABI, creation code, runtime code,
// immutable positions) out of the Foundry build into web/src/names-trial-artifacts.json.
//   forge build && node web/scripts/names-trial-artifacts.mjs          (write)
//   forge build && node web/scripts/names-trial-artifacts.mjs --check  (fail when out of date)
import { readFileSync, writeFileSync } from 'node:fs';

const CONTRACTS = { token: ['TestCAW.sol', 'TestCAW'], names: ['TrialCawNames.sol', 'TrialCawNames'], anchor: ['CAWDBPAnchorV2.sol', 'CAWDBPAnchorV2'],
  anchorV3: ['CAWDBPAnchorV3.sol', 'CAWDBPAnchorV3'], anchorV4: ['CAWDBPAnchorV4.sol', 'CAWDBPAnchorV4'],
  // The delivery trial (/airdrop/): the launcher places CAW NAME TEST V2 (TrialCawNamesV2).
  launcherV2: ['TrialCawNamesV2Launcher.sol', 'TrialCawNamesV2Launcher'], namesV2: ['TrialCawNamesV2.sol', 'TrialCawNamesV2'] };
const out = new URL('../../out/', import.meta.url);
const target = new URL('../src/names-trial-artifacts.json', import.meta.url);
const result = { solc: '0.8.30', evmVersion: 'cancun', optimizerRuns: 200 };
for (const [key, [file, name]] of Object.entries(CONTRACTS)) {
  const json = JSON.parse(readFileSync(new URL(file + '/' + name + '.json', out), 'utf8'));
  const immutables = Object.values(json.deployedBytecode.immutableReferences || {}).flat()
    .map(({ start, length }) => ({ start, length })).sort((a, b) => a.start - b.start);
  if (!/^0x[0-9a-f]+$/.test(json.bytecode.object) || !/^0x[0-9a-f]+$/.test(json.deployedBytecode.object)) throw new Error('Unlinked or missing bytecode: ' + name);
  result[key] = { contract: name, abi: json.abi, bytecode: json.bytecode.object, runtime: json.deployedBytecode.object, immutables };
}
const text = JSON.stringify(result) + '\n';
if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== text) {
    console.error('web/src/names-trial-artifacts.json is out of date. Run: forge build && node web/scripts/names-trial-artifacts.mjs');
    process.exit(1);
  }
  console.log('names-trial artifacts match the Foundry build.');
} else {
  writeFileSync(target, text);
  console.log('Wrote', target.pathname, text.length, 'bytes');
}
