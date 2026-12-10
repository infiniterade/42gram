// SPDX-License-Identifier: AGPL-3.0-or-later
// A link that opens the profile editor with one NFT chosen as the icon (2026-12-10, the owner):
// 42gAvatarMaker's 「42GRAMで使う」 opens  <42GRAM>/#/icon/<contract>/<token ID>  for the avatar
// just made there (or the one picked in its 自分のアバター). The page then opens the profile
// editor and chooses that NFT in 「持っているNFTから選ぶ」. Nothing is saved by the link:
// 「保存する」 (a signature) still decides, and the profile service checks the holder and the
// picture as for any icon. Only an NFT of the connected wallet can be chosen this way.

const ICON_LINK = /^#\/icon\/(0x[0-9a-fA-F]{40})\/(\d{1,78})$/;
const MAX_TOKEN_ID = (1n << 256n) - 1n;

/** { contract, tokenId } of a #/icon/<contract>/<token ID> link, or null. tokenId: decimal, no leading zeros. */
export function parseIconLink(hash) {
  const match = ICON_LINK.exec(String(hash ?? ''));
  if (!match) return null;
  const tokenId = BigInt(match[2]);
  if (tokenId > MAX_TOKEN_ID) return null;
  return { contract: match[1], tokenId: tokenId.toString() };
}

/** The #/icon/... part of such a link. */
export function iconLinkHref(contract, tokenId) {
  const link = '#/icon/' + contract + '/' + BigInt(tokenId).toString();
  if (!parseIconLink(link)) throw new Error('not an NFT: ' + contract + ' #' + tokenId);
  return link;
}

/** The NFT of that link in the wallet's list (fetchOwnedNfts), or null. Contracts compare without letter case. */
export function findOwnedNft(list, contract, tokenId) {
  const want = String(contract).toLowerCase();
  return (Array.isArray(list) ? list : []).find((nft) =>
    String(nft?.contract).toLowerCase() === want && String(nft?.tokenId) === String(tokenId)) || null;
}
