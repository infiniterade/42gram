// SPDX-License-Identifier: AGPL-3.0-or-later
// CAW amounts on the screen. Balances are kept in wei (18 decimals); the
// screen shows them cut down, never rounded up, so it never shows more than
// a name or a wallet holds (0.6 CAW stays 0.6, not 1).
import { T } from './i18n/index.mjs';
export const ONE = 10n ** 18n;
const DECIMALS_SHOWN = 4;

/** "1,234.5678" for 1234.56789… CAW (truncated to 4 decimals); "0" for 0. */
export function cawText(wei) {
  const value = BigInt(wei);
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  const whole = (abs / ONE).toLocaleString('en-US');
  const fraction = (abs % ONE).toString().padStart(18, '0').slice(0, DECIMALS_SHOWN).replace(/0+$/, '');
  if (!fraction && abs % ONE !== 0n && abs < ONE) return T('{sign}0.0001 未満', { sign });
  return sign + whole + (fraction ? '.' + fraction : '');
}
