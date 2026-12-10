// SPDX-License-Identifier: AGPL-3.0-or-later
// Copies what the names-trial page deploys (ABI, creation code, runtime code,
// immutable positions) out of the Foundry build into web/src/names-trial-artifacts.json.
//   forge build && node web/scripts/names-trial-artifacts.mjs          (write)
//   forge build && node web/scripts/names-trial-artifacts.mjs --check  (fail when the record and the build disagree)
//
// The file is now a frozen record: these trial contracts are already on chain, and the
// pages and tests know them by their exact code (names-trial-contracts.mjs keeps their
// code hashes; names-airdrop-trial.mjs finds a placed launcher only when its code is
// exactly the recorded one). Writing it again would make them unrecognised, so --check
// compares the record with the build like this (2026-12-10):
//   - Every contract: same ABI and the same immutable positions as the build.
//   - TestCAW, CAW NAME TEST, Anchor V2/V3/V4: the same code as the build, except the
//     metadata hash at the end of the code. That hash covers the source text, and the
//     license line in these sources changed after they were placed (MIT → GPL-3.0-or-later,
//     2026-11-24); the code itself must not differ.
//   - CAW NAME TEST V2 and its launcher (the delivery trial, placed 2026-11-20): their code
//     also differs from the build in one place, the NFT description that CawNamesV2 changed
//     on 2026-11-26 ("caw.is username." → the new wording). The recorded code is checked
//     against the fingerprints below instead, so the record cannot change unnoticed.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const CONTRACTS = { token: ['TestCAW.sol', 'TestCAW'], names: ['TrialCawNames.sol', 'TrialCawNames'], anchor: ['CAWDBPAnchorV2.sol', 'CAWDBPAnchorV2'],
  anchorV3: ['CAWDBPAnchorV3.sol', 'CAWDBPAnchorV3'], anchorV4: ['CAWDBPAnchorV4.sol', 'CAWDBPAnchorV4'],
  // The delivery trial (/airdrop/): the launcher places CAW NAME TEST V2 (TrialCawNamesV2).
  launcherV2: ['TrialCawNamesV2Launcher.sol', 'TrialCawNamesV2Launcher'], namesV2: ['TrialCawNamesV2.sol', 'TrialCawNamesV2'] };
// sha256 of the recorded creation code and runtime code (hex text as in the JSON).
const FROZEN = {
  namesV2: { bytecode: 'd105b8672c329658191a3a8528357d704555f829f62796435be249ac77c61e5a', runtime: '88c98ec2e7d40c9185091ffd8ea7efbfb8878a6abafcd2ac0db91a7bb3c34048' },
  launcherV2: { bytecode: 'f8dbd2f0b8b7f8ddc685338d0c0a88a03b66bf24c1a6292a293a872b51f7f651', runtime: 'b81010d7db25c1faa0213c19370a4d0b9e57df3101e34ba988e189e7bd536b31' },
};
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

// solc's metadata at the end of the code (and of any contract code inside it):
// {"ipfs": <34-byte hash of the metadata>, "solc": <version>}, then its length (0x0033).
// Only the hash is blanked; the solc version and everything else must still match.
const METADATA = /a264697066735822([0-9a-f]{68})64736f6c6343([0-9a-f]{6})0033/g;
function withoutMetadataHash(hex) {
  return hex.replace(METADATA, (whole, hash, version, offset) =>
    offset % 2 ? whole : 'a264697066735822' + '0'.repeat(68) + '64736f6c6343' + version + '0033');
}
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

if (process.argv.includes('--check')) {
  const record = JSON.parse(readFileSync(target, 'utf8'));
  const problems = [];
  for (const key of ['solc', 'evmVersion', 'optimizerRuns']) {
    if (record[key] !== result[key]) problems.push(`${key}: the record has ${record[key]}, the build ${result[key]}`);
  }
  for (const [key, built] of Object.entries(result)) {
    if (typeof built !== 'object') continue;
    const saved = record[key];
    if (!saved) { problems.push(`${key}: missing from the record`); continue; }
    if (saved.contract !== built.contract) problems.push(`${key}: the record names ${saved.contract}, the build ${built.contract}`);
    if (JSON.stringify(saved.abi) !== JSON.stringify(built.abi)) problems.push(`${key}: the ABI differs from the build`);
    if (JSON.stringify(saved.immutables) !== JSON.stringify(built.immutables)) problems.push(`${key}: the immutable positions differ from the build`);
    if (FROZEN[key]) {
      for (const part of ['bytecode', 'runtime']) {
        if (sha256(saved[part]) !== FROZEN[key][part]) problems.push(`${key}: the recorded ${part} is not the one placed by the delivery trial`);
      }
    } else {
      for (const part of ['bytecode', 'runtime']) {
        if (withoutMetadataHash(saved[part]) !== withoutMetadataHash(built[part])) problems.push(`${key}: the ${part} differs from the build (not only the metadata hash)`);
      }
    }
  }
  const extra = Object.keys(record).filter((key) => !(key in result));
  if (extra.length) problems.push('not in the build: ' + extra.join(', '));
  if (problems.length) {
    console.error('web/src/names-trial-artifacts.json and the Foundry build disagree:\n  ' + problems.join('\n  '));
    console.error('The file records trial contracts already on chain; see the notes at the top of web/scripts/names-trial-artifacts.mjs before writing it again.');
    process.exit(1);
  }
  console.log('names-trial record matches the Foundry build (TestCAW, CAW NAME TEST, Anchor V2/V3/V4: same code but the metadata hash; CAW NAME TEST V2 and launcher: the recorded code).');
} else {
  writeFileSync(target, JSON.stringify(result) + '\n');
  console.log('Wrote', target.pathname);
}
