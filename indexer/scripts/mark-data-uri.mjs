// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Print the CawNames constructor argument for a corner image, e.g.
 *   node scripts/mark-data-uri.mjs path/to/mark.svg
 * and pass the printed value as the second constructor argument.
 */
import { markDataUriFromFile } from '../src/mark-data-uri.mjs';

const path = process.argv[2];
if (!path) {
  console.error('usage: node scripts/mark-data-uri.mjs <mark.svg|mark.png>');
  process.exit(2);
}
process.stdout.write(await markDataUriFromFile(path) + '\n');
