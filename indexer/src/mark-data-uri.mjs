// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Turn the CAW NAME card's mark image into the constructor argument of
 * CawNames: a base64 data URI for an .svg or .png file. CawNames accepts at
 * most MAX_MARK_LENGTH bytes; "" means the built-in at-sign mark.
 */
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

export const MAX_MARK_LENGTH = 16_384;
const TYPES = { '.svg': 'image/svg+xml', '.png': 'image/png' };

export async function markDataUriFromFile(path) {
  if (!path) return '';
  const type = TYPES[extname(path).toLowerCase()];
  if (!type) throw new Error('Mark image must be an .svg or .png file: ' + path);
  const bytes = await readFile(path);
  if (bytes.length === 0) throw new Error('Mark image is empty: ' + path);
  const uri = 'data:' + type + ';base64,' + bytes.toString('base64');
  if (uri.length > MAX_MARK_LENGTH) {
    throw new Error(`Mark image is too large: ${uri.length} > ${MAX_MARK_LENGTH} bytes as a data URI ` +
      `(about ${Math.floor((MAX_MARK_LENGTH - 30) * 3 / 4)} bytes of file). Optimise the SVG (e.g. svgo) or shrink the PNG.`);
  }
  return uri;
}
