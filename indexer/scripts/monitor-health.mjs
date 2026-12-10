// SPDX-License-Identifier: AGPL-3.0-or-later
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Private local probe only. An external notification service is still needed.
export async function checkHealth(port, fetcher = fetch) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('INVALID_PORT');
  const response = await fetcher(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(5000) });
  if (response.status !== 200) throw new Error('API_UNHEALTHY');
  const data = await response.json();
  if (data?.status !== 'READY' || !Number.isSafeInteger(data.publishedAtMs) ||
      !Number.isSafeInteger(data.asOfBlockNumber)) throw new Error('API_INVALID_HEALTH');
  return data;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const data = await checkHealth(Number(process.env.CAWDBP_PORT || '8787'));
    console.log(JSON.stringify({ status: data.status, asOfBlockNumber: data.asOfBlockNumber, publishedAtMs: data.publishedAtMs }));
  } catch {
    console.error('CAWDBP health check failed');
    process.exitCode = 1;
  }
}
