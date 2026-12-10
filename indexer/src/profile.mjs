// SPDX-License-Identifier: AGPL-3.0-or-later
import { isBoundFormat } from '../../shared/bound-envelope.mjs';
// The network profile (which chain, contracts and blocks an Indexer reads), its
// fingerprint, and JSON-RPC access. No Node-only modules: the PC Indexer and the
// Cloudflare Indexer (a Worker) both use this file.
import { sha256, toUtf8Bytes } from 'ethers';
import { VerificationError } from './core.mjs';

function bad(code, message) { throw new VerificationError(code, message); }
function assertHash(value, name) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value || '')) bad('INVALID_NETWORK_PROFILE', name);
}
function assertAddress(value, name) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(value || '')) bad('INVALID_NETWORK_PROFILE', name);
}
/** The anchor ABI a snapshot was read with. V2 keeps its original label. */
export function anchorAbiVersion(profile) {
  if (isBoundFormat(profile.anchorVersion || 2, profile.anchorFormat)) return 'AWP-0001-v4-' + profile.anchorFormat;
  const version = profile.anchorVersion || 2;
  return version === 2 ? 'AWP-0001-draft.1' : 'AWP-0001-v' + version + '-draft.1';
}
export function validateProfile(config) {
  if (!config || !Number.isSafeInteger(config.chainId) || config.chainId <= 0) {
    bad('INVALID_NETWORK_PROFILE', 'chainId');
  }
  isBoundFormat(config.anchorVersion || 2, config.anchorFormat);
  assertHash(config.genesisBlockHash, 'genesisBlockHash');
  assertAddress(config.anchorAddress, 'anchorAddress');
  assertHash(config.anchorRuntimeCodeHash, 'anchorRuntimeCodeHash');
  if (!Number.isSafeInteger(config.anchorDeploymentBlock) || config.anchorDeploymentBlock < 0) {
    bad('INVALID_NETWORK_PROFILE', 'anchorDeploymentBlock');
  }
  // 2 = the owner sends each event (CAWDBPAnchorV2); 3 = batches sent by anyone
  // (CAWDBPAnchorV3); 4 = V3 plus caw.is payments (CAWDBPAnchorV4).
  if (config.anchorVersion !== undefined && ![2, 3, 4].includes(config.anchorVersion)) {
    bad('INVALID_NETWORK_PROFILE', 'anchorVersion must be 2, 3 or 4');
  }
  if (!Array.isArray(config.collections) || !config.collections.length) {
    bad('INVALID_NETWORK_PROFILE', 'collections');
  }
  for (const item of config.collections) {
    assertAddress(item.address, 'collection address');
    assertHash(item.runtimeCodeHash, 'collection runtimeCodeHash');
    if (!Number.isSafeInteger(item.deploymentBlock) || item.deploymentBlock < 0) {
      bad('INVALID_NETWORK_PROFILE', 'collection deploymentBlock');
    }
  }
  const addrs = config.collections.map((c) => c.address.toLowerCase());
  if (new Set(addrs).size !== addrs.length || addrs.includes(config.anchorAddress.toLowerCase())) {
    bad('INVALID_NETWORK_PROFILE', 'duplicate or colliding addresses');
  }
  if (!Number.isSafeInteger(config.chunkSize) || config.chunkSize < 1 || config.chunkSize > 1000) {
    bad('INVALID_NETWORK_PROFILE', 'chunkSize 1..1000 required');
  }
  if (!Number.isSafeInteger(config.maxBlockCount) || config.maxBlockCount < 1) {
    bad('INVALID_NETWORK_PROFILE', 'maxBlockCount');
  }
  if (!Number.isSafeInteger(config.confirmations) || config.confirmations < 0) {
    bad('INVALID_NETWORK_PROFILE', 'confirmations');
  }
  return config;
}
export function createRpc(rpcUrl, fetcher = fetch) {
  if (!rpcUrl || !/^https?:\/\//i.test(rpcUrl)) bad('INVALID_RPC_URL');
  let serial = 0;
  return async (method, params = []) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetcher(rpcUrl, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++serial, method, params }),
        signal: controller.signal
      });
      if (!res.ok) bad('SOURCE_UNAVAILABLE', 'RPC HTTP ' + res.status);
      const payload = await res.json();
      if (payload.error || payload.result == null) {
        bad('SOURCE_UNAVAILABLE', method + ': ' + JSON.stringify(payload.error || 'missing result'));
      }
      return payload.result;
    } finally { clearTimeout(timeout); }
  };
}
// Bind a database to *all* identity and history settings, not just the Anchor.
export function profileFingerprint(profile) {
  validateProfile(profile);
  const collections = profile.collections.map(c => ({
    address: c.address.toLowerCase(), runtimeCodeHash: c.runtimeCodeHash.toLowerCase(),
    deploymentBlock: c.deploymentBlock
  })).sort((a, b) => a.address < b.address ? -1 : a.address > b.address ? 1 : 0);
  const stable = JSON.stringify({ version: 1, chainId: profile.chainId,
    genesisBlockHash: profile.genesisBlockHash.toLowerCase(),
    anchorAddress: profile.anchorAddress.toLowerCase(),
    anchorRuntimeCodeHash: profile.anchorRuntimeCodeHash.toLowerCase(),
    anchorDeploymentBlock: profile.anchorDeploymentBlock, confirmations: profile.confirmations, collections,
    // Only V3+ profiles carry the field, so existing V2 databases keep their fingerprint.
    ...(profile.anchorVersion >= 3 ? { anchorVersion: profile.anchorVersion } : {}),
    ...(profile.anchorFormat ? { anchorFormat: profile.anchorFormat } : {}) });
  return sha256(toUtf8Bytes(stable)).slice(2); // the same hex digest as node:crypto's sha256
}

