// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFollowInput } from '../src/handles.mjs';

test('the follow box reads "#8", "8", "@name" and "@name@42Chain", full-width and capitals too', () => {
  assert.deepEqual(parseFollowInput('#8'), { tokenId: 8n });
  assert.deepEqual(parseFollowInput(' 8 '), { tokenId: 8n });
  assert.deepEqual(parseFollowInput('＃８'), { tokenId: 8n });
  assert.deepEqual(parseFollowInput('# 12'), { tokenId: 12n });
  assert.deepEqual(parseFollowInput('@elonresearch'), { name: 'elonresearch', label: null });
  assert.deepEqual(parseFollowInput('elonresearch'), { name: 'elonresearch', label: null });
  assert.deepEqual(parseFollowInput('@ElonMusk'), { name: 'elonmusk', label: null });
  assert.deepEqual(parseFollowInput('＠ｅｌｏｎｍｕｓｋ'), { name: 'elonmusk', label: null });
  assert.deepEqual(parseFollowInput('@ElonMusk@42Chain'), { name: 'elonmusk', label: '42Chain' });
  // "@124" is the CAW NAME "124", not the number 124.
  assert.deepEqual(parseFollowInput('@124'), { name: '124', label: null });
  for (const bad of ['', '   ', '#', '#abc', '#-1', '@', '@elon musk', 'エロン', '#8a']) assert.equal(parseFollowInput(bad), null, bad);
});
