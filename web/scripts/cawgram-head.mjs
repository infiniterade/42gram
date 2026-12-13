// SPDX-License-Identifier: AGPL-3.0-or-later
// The words in cawgram.html's <head> that a link preview or a search engine reads without running
// the page: the description and the OGP card (2026-12-12 audit). They name the 42 network the build
// reads, as the page itself does once it runs (cawgram.mjs). cawgram.html is written for the
// testnet; vite.cawgram.config.mjs passes the build's chain id here.
import { ID_NETWORKS } from '../src/cawgram-data.mjs';

const WRITTEN_FOR = ID_NETWORKS[421018001].label;

/** cawgram.html with the head's network named for `idChain` (left as written for a chain it does not know). */
export function cawgramHead(html, idChain) {
  const end = html.indexOf('</head>');
  if (end < 0) throw new Error('cawgram page: no </head>');
  const head = html.slice(0, end);
  // The description, og:title and og:description each name it.
  if (head.split(WRITTEN_FOR).length - 1 !== 3) throw new Error('cawgram page: expected the head to name ' + WRITTEN_FOR + ' three times');
  const network = Object.hasOwn(ID_NETWORKS, String(idChain)) ? ID_NETWORKS[String(idChain)] : null;
  if (!network || network.label === WRITTEN_FOR) return html;
  return head.replaceAll(WRITTEN_FOR, network.label) + html.slice(end);
}
