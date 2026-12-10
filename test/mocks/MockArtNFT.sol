// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

/// @notice TEST ONLY: a permissionless ERC-721 with on-chain SVG art, used to
///         try NFT profile icons on a disposable local chain.
contract MockArtNFT is ERC721 {
    constructor() ERC721("Mock Art", "mART") {}

    function mint(address to, uint256 tokenId) external {
        _safeMint(to, tokenId);
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        string memory hue = Strings.toString((tokenId * 67) % 360);
        string memory svg = string.concat(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">',
            '<rect width="100" height="100" fill="hsl(',
            hue,
            ',70%,55%)"/><circle cx="50" cy="44" r="22" fill="#fff" opacity=".85"/>',
            '<text x="50" y="88" fill="#fff" font-family="monospace" font-size="14" text-anchor="middle">#',
            Strings.toString(tokenId),
            "</text></svg>"
        );
        string memory json = string.concat(
            '{"name":"Mock Art #',
            Strings.toString(tokenId),
            '","image":"data:image/svg+xml;base64,',
            Base64.encode(bytes(svg)),
            '"}'
        );
        return string.concat("data:application/json;base64,", Base64.encode(bytes(json)));
    }
}
