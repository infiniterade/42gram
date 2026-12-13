// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Small line icons drawn as inline SVG elements (no HTML strings, no files),
 * so they follow the text colour and work under the strict CSP.
 */
const SVG = 'http://www.w3.org/2000/svg';
const SHAPES = {
  reply: [['path', { d: 'M20.5 11.5a8 8 0 0 1-11.7 7.1L3.5 20l1.3-4.6a8 8 0 1 1 15.7-3.9z' }]],
  like: [['path', { d: 'M12 20.3s-7.4-4.5-9.2-9.1C1.5 8 3.4 4.6 6.8 4.6c2.1 0 3.7 1.2 5.2 3 1.5-1.8 3.1-3 5.2-3 3.4 0 5.3 3.4 4 6.6-1.8 4.6-9.2 9.1-9.2 9.1z' }]],
  recaw: [
    ['path', { d: 'M16.5 2.5l4 4-4 4' }], ['path', { d: 'M3.5 11.5v-2a3 3 0 0 1 3-3h14' }],
    ['path', { d: 'M7.5 21.5l-4-4 4-4' }], ['path', { d: 'M20.5 12.5v2a3 3 0 0 1-3 3h-14' }]
  ],
  follow: [
    ['circle', { cx: '9', cy: '8', r: '3.6' }], ['path', { d: 'M2.5 19.5v-.5a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v.5' }],
    ['path', { d: 'M19 8v6' }], ['path', { d: 'M16 11h6' }]
  ],
  following: [['path', { d: 'M4.5 12.5l4.5 4.5L19.5 6.5' }]],
  home: [['path', { d: 'M3.5 10.5L12 3.5l8.5 7' }], ['path', { d: 'M5.5 9v11h13V9' }], ['path', { d: 'M10 20v-6h4v6' }]],
  search: [['circle', { cx: '10.5', cy: '10.5', r: '6.5' }], ['path', { d: 'M15.5 15.5l5 5' }]],
  bookmark: [['path', { d: 'M6.5 3.5h11v17l-5.5-4-5.5 4z' }]],
  // 共有 (CAWGRAM, 2026-12-12): an arrow up out of a tray.
  share: [['path', { d: 'M12 3.5v11' }], ['path', { d: 'M7.5 8L12 3.5 16.5 8' }], ['path', { d: 'M4.5 13.5v5a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-5' }]],
  pin: [['path', { d: 'M9 3.5h6l-1 6 3.5 3.5v1.5h-11V13L10 9.5z' }], ['path', { d: 'M12 14.5v6' }]],
  bell: [['path', { d: 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z' }], ['path', { d: 'M10 21h4' }]],
  user: [['circle', { cx: '12', cy: '8', r: '4' }], ['path', { d: 'M4 20.5v-.5a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v.5' }]],
  // メンション (2026-12-09): an at sign.
  mention: [['circle', { cx: '12', cy: '12', r: '3.8' }], ['path', { d: 'M15.8 8.5v4.8a2.6 2.6 0 0 0 5.2 0V12a9 9 0 1 0-3.6 7.2' }]],
  info: [['circle', { cx: '12', cy: '12', r: '9' }], ['path', { d: 'M12 11v5.5' }], ['path', { d: 'M12 7.5v.01' }]],
  settings: [
    ['circle', { cx: '12', cy: '12', r: '3.2' }],
    ['path', { d: 'M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.2 5.2l2.1 2.1M16.7 16.7l2.1 2.1M18.8 5.2l-2.1 2.1M7.3 16.7l-2.1 2.1' }]
  ],
  compose: [['path', { d: 'M4 20h4.2L19 9.2a2.9 2.9 0 0 0-4.2-4.2L4 15.8z' }], ['path', { d: 'M13.5 6.5l4 4' }]],
  // 42GRAM BBS: two speech bubbles (one is 「返信」).
  board: [
    ['path', { d: 'M5 3.5h9a2 2 0 0 1 2 2v5.5a2 2 0 0 1-2 2H9l-3.5 3v-3H5a2 2 0 0 1-2-2V5.5a2 2 0 0 1 2-2z' }],
    ['path', { d: 'M19 8.5a2 2 0 0 1 2 2V16a2 2 0 0 1-2 2h-.5v3L15 18h-4a2 2 0 0 1-2-2v-.5' }]
  ],
  // 「CAW NAME 切替」: a person and two arrows going opposite ways.
  switch: [
    ['circle', { cx: '8.5', cy: '8', r: '3.5' }], ['path', { d: 'M2.5 19.5v-.5a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v.5' }],
    ['path', { d: 'M16 8.5h5.5' }], ['path', { d: 'M19.5 6.5l2 2-2 2' }],
    ['path', { d: 'M21.5 14H16' }], ['path', { d: 'M18 12l-2 2 2 2' }]
  ],
  // 「CAW NAME をミント」: a person and a plus.
  addUser: [
    ['circle', { cx: '9', cy: '8', r: '3.5' }], ['path', { d: 'M3 19.5v-.5a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v.5' }],
    ['path', { d: 'M18.5 8v6' }], ['path', { d: 'M15.5 11h6' }]
  ],
  // 「アバターを作る」 (42gAvatarMaker): a square pixel face.
  avatar: [
    ['rect', { x: '4', y: '3.5', width: '16', height: '17', rx: '2' }], ['path', { d: 'M9 10v1.5' }], ['path', { d: 'M15 10v1.5' }],
    ['path', { d: 'M9 16h6' }]
  ],
  image: [
    ['rect', { x: '3', y: '4', width: '18', height: '16', rx: '3' }], ['circle', { cx: '8.5', cy: '9.5', r: '1.8' }],
    ['path', { d: 'M21 15.5l-5-5-9.5 9.5' }]
  ]
};

/** An icon element; `filled` fills closed shapes (a liked heart). */
export function icon(name, { filled = false, doc = document } = {}) {
  const svg = doc.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const [tag, attrs] of SHAPES[name] || []) {
    const shape = doc.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(attrs)) shape.setAttribute(key, value);
    if (filled) shape.setAttribute('fill', 'currentColor');
    svg.append(shape);
  }
  return svg;
}
