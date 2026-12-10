// SPDX-License-Identifier: AGPL-3.0-or-later
import { JsonRpcProvider } from 'ethers';
import { saveProfile } from '../src/profile-client.mjs';
const provider = new JsonRpcProvider('http://127.0.0.1:18545', 31337, { cacheTimeout: -1 });
if ((await provider.getNetwork()).chainId !== 31337n) throw new Error('Refusing non-test chain');
const signer = await provider.getSigner(0);
const owner = await signer.getAddress();
try {
  await saveProfile('/local-only', signer, { account: 'cawdbp:eip155:31337:0x1111111111111111111111111111111111111111:3', owner, name: '表示名', bio: '', avatar: null }, async () => new Response(JSON.stringify({ profile: { owner, name: '表示名', bio: '' } }), { status: 200 }));
  console.log('PROFILE_SIGNING_PASS');
} catch (error) {
  console.log(JSON.stringify({ message: error.shortMessage || error.message, code: error.code, rpcMessage: error.info?.error?.message }, null, 2));
  process.exitCode = 1;
}
