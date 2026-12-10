// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";

/// @notice TEST ONLY: a transferable ERC-721 with permissionless minting.
/// @dev Not an identity verifier. Never use this mock as a production IIDP contract.
contract MockIIDPNFT is ERC721 {
    error NotTokenOwner();

    constructor() ERC721("Mock IIDP", "mIIDP") {}

    function mint(address to, uint256 tokenId) external {
        _safeMint(to, tokenId);
    }

    function burn(uint256 tokenId) external {
        if (ownerOf(tokenId) != msg.sender) revert NotTokenOwner();
        _burn(tokenId);
    }
}
