// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { MODES, modeOf, pickViewer, stateMatches, syncToHead, viewerTokens } from '../src/view-mode.mjs';

const ref = (id) => 'cawdbp:eip155:421018:0x2b8878725cc7906fadb40d315a97b68c4af95040:' + id;
const snapshot = (chainId) => ({ chainId, posts: [], anchors: [], transfers: [] });

test('the page attribute selects the mode; only two exact values leave the local test chain', () => {
  assert.equal(modeOf('mainnet-read'), MODES['mainnet-read']);
  for (const value of [undefined, '', 'local', 'mainnet', 'MAINNET-READ', 'mainnet-write', 'names-trial-read', 'NAMES-TRIAL', 'names']) {
    assert.equal(modeOf(value), MODES.local);
  }
  assert.equal(MODES['mainnet-read'].canWrite, false);
  assert.equal(MODES.local.chainId, 31337);
  assert.equal(MODES.local.nameKind, 'CAW NAME');
  assert.equal(MODES.local.mainnet, undefined);
  assert.equal(MODES['mainnet-read'].nameKind, 'CAWID');
  const names = MODES['names-trial'];
  assert.equal(modeOf('names-trial'), names);
  assert.equal(names.canWrite, true);
  assert.equal(names.mainnet, true);
  assert.equal(names.media, 'check');
  // Shared profiles come from the same photo server, once it answers for this chain.
  assert.equal(names.profiles, 'check');
  assert.equal(MODES['names-v3'].profiles, 'check');
  assert.equal(MODES['names-v4'].profiles, 'check');
  assert.equal(MODES['names-v4-public'].profiles, 'check');
  assert.equal(MODES['mainnet-read'].profiles, false);
  assert.equal(names.chainId, 421018);
  assert.equal(names.contracts.nft, '0x2c18e5b70723C345E02aB5937F8CF75d54DAe556');
  assert.equal(names.contracts.anchor, '0x24e81e8c67B67F7f9821523e015b9d78115826AB');
  assert.equal(names.pendingKey, 'cawdbp.names-post-trial.pending.v1');
  assert.equal(names.stateUrl, '/api/names-trial/idgram-state');
  assert.equal(names.syncUrl, '/api/names-trial/sync');
  assert.equal(names.chainUrl, '/api/names-trial/chain');
  assert.equal(names.nameKind, 'CAW NAME TEST');
  // The names trial reads only Infinite Drive answers.
  const good = { mode: 'MAINNET_READ_ONLY', profile: { chainId: 421018 }, snapshot: snapshot('421018') };
  assert.equal(stateMatches(names, good), true);
  assert.equal(stateMatches(names, { ...good, snapshot: snapshot('31337') }), false);
});

test('a page accepts only the state answer of its own mode and chain', () => {
  const main = MODES['mainnet-read'];
  const good = { mode: 'MAINNET_READ_ONLY', profile: { chainId: 421018 }, snapshot: snapshot('421018') };
  assert.equal(stateMatches(main, good), true);
  assert.equal(stateMatches(main, { ...good, mode: 'LOCAL_ONLY' }), false);
  assert.equal(stateMatches(main, { ...good, profile: { chainId: 31337 } }), false);
  assert.equal(stateMatches(main, { ...good, snapshot: snapshot('31337') }), false);
  assert.equal(stateMatches(main, { ...good, snapshot: null }), false);
  assert.equal(stateMatches(main, null), false);
  const local = { mode: 'LOCAL_ONLY', profile: { chainId: 31337 }, snapshot: snapshot(31337) };
  assert.equal(stateMatches(MODES.local, local), true);
  assert.equal(stateMatches(MODES.local, good), false);
  assert.equal(stateMatches(main, local), false);
});

test('viewer accounts come from the transfer history, smallest token first', () => {
  const transfers = [{ accountRef: ref(10) }, { accountRef: ref(2) }, { accountRef: ref(2) }, { accountRef: ref(1) }, { accountRef: 'bad' }, {}];
  assert.deepEqual(viewerTokens(transfers), ['1', '2', '10']);
  assert.deepEqual(viewerTokens(null), []);
  assert.equal(pickViewer('2', ['1', '2', '10']), '2');
  assert.equal(pickViewer('99', ['1', '2', '10']), '1');
  assert.equal(pickViewer(null, ['1', '2']), '1');
  assert.equal(pickViewer('2', []), null);
});

test('syncToHead repeats while the Indexer is catching up and stops on anything else', async () => {
  const answers = (list) => {
    const calls = [];
    const fetcher = async (url, options) => {
      calls.push({ url, options });
      const next = list.shift();
      if (next instanceof Error) throw next;
      return { ok: next.status === 200, status: next.status, json: async () => next.body };
    };
    return { calls, fetcher };
  };
  const syncing = { status: 503, body: { status: 'SYNCING' } };
  const ready = { status: 200, body: { status: 'READY' } };
  let run = answers([syncing, syncing, ready]);
  assert.equal(await syncToHead('/api/sync', { fetcher: run.fetcher }), 'ready');
  assert.equal(run.calls.length, 3);
  assert.equal(run.calls[0].options.method, 'POST');
  assert.equal(run.calls[0].options.headers['content-type'], 'application/json');
  assert.ok(run.calls[0].options.signal instanceof AbortSignal, 'each step has a time limit');
  // A step that never answers ends as failed instead of waiting forever.
  const silent = async (url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(options.signal.reason));
  });
  const keepAlive = setTimeout(() => {}, 5000); // Node does not wait for AbortSignal.timeout alone
  assert.equal(await syncToHead('/api/sync', { fetcher: silent, timeoutMs: 50 }), 'failed');
  clearTimeout(keepAlive);
  run = answers([syncing, syncing, syncing]);
  assert.equal(await syncToHead('/api/sync', { fetcher: run.fetcher, steps: 3 }), 'behind');
  run = answers([{ status: 503, body: { error: 'SYNC_FAILED' } }, ready]);
  assert.equal(await syncToHead('/api/sync', { fetcher: run.fetcher }), 'failed');
  assert.equal(run.calls.length, 1);
  run = answers([{ status: 403, body: { error: 'FORBIDDEN' } }]);
  assert.equal(await syncToHead('/api/sync', { fetcher: run.fetcher }), 'failed');
  run = answers([new Error('offline')]);
  assert.equal(await syncToHead('/api/sync', { fetcher: run.fetcher }), 'failed');
});

test('the published trial page talks to the three Cloudflare Workers and opens only on its own address', async () => {
  const { TRIAL_INDEXER, TRIAL_VALIDATOR, TRIAL_PHOTOS } = await import('../src/view-mode.mjs');
  const { assertTrialOrigin, TRIAL_HOST } = await import('../src/runtime-policy.mjs');
  const mode = modeOf('names-v4-public');
  assert.equal(mode.id, 'names-v4-public');
  assert.equal(mode.contracts, MODES['names-v4'].contracts, 'the same Anchor V4 trial');
  // Photos, display names and icons from the trial photo Worker, when it answers.
  assert.equal(mode.media, 'check');
  assert.equal(mode.profiles, 'check');
  assert.equal(mode.profileService, TRIAL_PHOTOS);
  // This PC's pages keep asking their own origin (/profiles-api/).
  for (const id of ['names-trial', 'names-v3', 'names-v4']) assert.equal(MODES[id].profileService, undefined);
  assert.equal(mode.stateUrl, TRIAL_INDEXER + '/api/names-v4/idgram-state');
  assert.equal(mode.syncUrl, TRIAL_INDEXER + '/api/names-v4/sync');
  assert.equal(mode.chainUrl, TRIAL_INDEXER + '/api/names-v4/chain');
  assert.equal(mode.validatorUrl, TRIAL_VALIDATOR);
  for (const url of [TRIAL_INDEXER, TRIAL_VALIDATOR, TRIAL_PHOTOS]) assert.match(url, /^https:\/\/[a-z0-9-]+\.infiniterade42\.workers\.dev$/);
  assert.equal(TRIAL_HOST, 'idgram-trial.pages.dev');
  assert.doesNotThrow(() => assertTrialOrigin({ protocol: 'https:', hostname: 'idgram-trial.pages.dev' }));
  assert.doesNotThrow(() => assertTrialOrigin({ protocol: 'http:', hostname: '127.0.0.1' }), 'a rehearsal on this PC');
  assert.throws(() => assertTrialOrigin({ protocol: 'http:', hostname: 'idgram-trial.pages.dev' }));
  assert.throws(() => assertTrialOrigin({ protocol: 'https:', hostname: 'idgram.pages.dev' }));
  assert.throws(() => assertTrialOrigin({ protocol: 'https:', hostname: '42g.pages.dev' }));
  assert.throws(() => assertTrialOrigin({ protocol: 'https:', hostname: 'abc.idgram-trial.pages.dev' }), 'not a preview address');
  assert.throws(() => assertTrialOrigin({ protocol: 'https:', hostname: 'idgram-trial.pages.dev.evil.test' }));
});
