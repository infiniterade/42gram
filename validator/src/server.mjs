// SPDX-License-Identifier: AGPL-3.0-or-later
// Validator on a PC: the same code as the Cloudflare Worker, with node:sqlite
// and a timer instead of D1 and a Cron Trigger.
//
//   VALIDATOR_PRIVATE_KEY=… node src/server.mjs validator.json
//
// validator.json holds the same settings as wrangler.toml [vars] (see README).
// The private key is never in validator.json: it is read from the key file made
// by indexer/real-post-trial/new-validator-wallet.mjs (~/idgram-validator/
// validator-key.txt, or VALIDATOR_KEY_FILE), or from VALIDATOR_PRIVATE_KEY.
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { parseEther } from 'ethers';
import { createValidator } from './validator.mjs';
import { nodeSqlite, sqlStore } from './sql-store.mjs';
import { ethersChain } from './chain.mjs';
import { handle, readConfig } from './http.mjs';

export function startServer({ env, port = 8790, host = '127.0.0.1', database = ':memory:', flushSeconds = 10, chain, log = console.log }) {
  const { config, allowedOrigins, rpcUrl } = readConfig(env, parseEther);
  if (!chain && !env.VALIDATOR_PRIVATE_KEY) throw new Error('VALIDATOR_PRIVATE_KEY is not set');
  chain ||= ethersChain({
    rpcUrl, chainId: config.chainId, anchorAddress: config.anchorAddress, privateKey: env.VALIDATOR_PRIVATE_KEY,
    anchorVersion: config.anchorVersion, anchorFormat: config.anchorFormat, validatorName: config.validatorName
  });
  const db = new DatabaseSync(database);
  const validator = createValidator({ config, store: sqlStore(nodeSqlite(db)), chain });
  const server = createServer(async (req, res) => {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 64 * 1024) { res.writeHead(413).end(); return; }
      chunks.push(chunk);
    }
    const request = new Request('http://' + (req.headers.host || host) + req.url, {
      method: req.method,
      headers: Object.fromEntries(['content-type', 'origin'].filter((k) => req.headers[k]).map((k) => [k, String(req.headers[k])])),
      body: ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? undefined : Buffer.concat(chunks)
    });
    const response = await handle(request, validator, { allowedOrigins });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  let timer = null, stopped = false;
  async function tick() {
    let next = flushSeconds;
    try {
      const result = await validator.flush();
      if (result.state !== 'IDLE') log('flush ' + JSON.stringify(result));
      if (['SENT', 'WAITING_FOR_RECEIPT', 'WAITING_FOR_BLOCK'].includes(result.state)) next = Math.min(flushSeconds, 3);
    } catch (error) {
      log('flush error ' + (error.shortMessage || error.message));
    }
    if (!stopped) timer = setTimeout(tick, next * 1000);
  }
  return new Promise((resolve) => server.listen(port, host, () => {
    timer = setTimeout(tick, 1000);
    resolve({
      validator, server, url: 'http://' + host + ':' + server.address().port,
      async close() { stopped = true; clearTimeout(timer); await new Promise((r) => server.close(r)); db.close(); }
    });
  }));
}

// Started directly (also on Windows, where the path is C:\…): run the server.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  if (!file) { console.error('usage: node src/server.mjs validator.json'); process.exit(2); }
  const settings = JSON.parse(readFileSync(file, 'utf8'));
  if (Object.keys(settings).some((key) => /PRIVATE|SECRET/i.test(key))) {
    console.error('validator.json に秘密鍵を書かないでください。'); process.exit(2);
  }
  // VALIDATOR_KEY_FILE may start with ~/ (the home folder), as in validator.rehearsal.example.json.
  const keyFile = settings.VALIDATOR_KEY_FILE ? String(settings.VALIDATOR_KEY_FILE).replace(/^~(?=[\\/])/, homedir())
    : join(homedir(), 'idgram-validator', 'validator-key.txt');
  let key = process.env.VALIDATOR_PRIVATE_KEY;
  if (!key && existsSync(keyFile)) key = readFileSync(keyFile, 'utf8').trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(key || '')) {
    console.error('送り役の鍵が見つかりません（' + keyFile + '）。new-validator-wallet.mjs で作ってください。'); process.exit(2);
  }
  const env = { ...settings, VALIDATOR_PRIVATE_KEY: key };
  const running = await startServer({
    env, port: Number(settings.PORT || 8790), database: settings.DATABASE || 'validator.sqlite',
    flushSeconds: Number(settings.FLUSH_SECONDS || 10)
  });
  console.log('validator ' + running.validator.config.chainId + ' listening on ' + running.url +
    ' (wallet ' + (await running.validator.health()).address + ')');
}
