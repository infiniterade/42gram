// SPDX-License-Identifier: AGPL-3.0-or-later
// Validator on Cloudflare Workers: HTTP API + a Cron Trigger that sends batches.
// Settings: wrangler.toml [vars]. Wallet key: `npx wrangler secret put VALIDATOR_PRIVATE_KEY`
// (typed by the owner; never stored in files or shown in logs).
import { parseEther } from 'ethers';
import { createValidator } from './validator.mjs';
import { d1, sqlStore } from './sql-store.mjs';
import { ethersChain } from './chain.mjs';
import { handle, readConfig } from './http.mjs';

// A fresh validator (and chain connection) for every request and every Cron run:
// Cloudflare does not let one request finish work (a promise) that another
// request started, so nothing that talks to the network is shared between them.
// Everything that must last is in D1.
function build(env) {
  const { config, allowedOrigins, rpcUrl } = readConfig(env, parseEther);
  if (!env.VALIDATOR_PRIVATE_KEY) throw new Error('VALIDATOR_PRIVATE_KEY secret is not set');
  const chain = ethersChain({
    rpcUrl, chainId: config.chainId, anchorAddress: config.anchorAddress, privateKey: String(env.VALIDATOR_PRIVATE_KEY).trim(), // a pasted or piped key may end with a newline
    anchorVersion: config.anchorVersion, anchorFormat: config.anchorFormat, validatorName: config.validatorName
  });
  return { validator: createValidator({ config, store: sqlStore(d1(env.DB)), chain }), allowedOrigins };
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export default {
  async fetch(request, env) {
    const { validator, allowedOrigins } = build(env);
    return handle(request, validator, { allowedOrigins });
  },
  // Cron runs once a minute. Inside one run, keep sending for about 50 seconds so
  // a post waits seconds, not a minute. Waiting does not use CPU time.
  async scheduled(controller, env) {
    const { validator } = build(env);
    const until = Date.now() + Number(env.CRON_SECONDS || 50) * 1000;
    for (;;) {
      const result = await validator.flush();
      if (result.state !== 'IDLE') console.log('flush', JSON.stringify(result));
      if (['BUSY', 'DAILY_LIMIT', 'LOW_BALANCE', 'SEND_UNCERTAIN'].includes(result.state)) break;
      if (Date.now() + 6000 > until) break;
      await sleep(result.state === 'IDLE' ? 6000 : 3000);
    }
  }
};
