// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";

/// @notice TEST ONLY: a transferable ERC-721 with permissionless minting and
///         the transferRevision getter AnchorV4Bound requires (the same
///         semantics as CawNamesV2: mint revision is zero, every later
///         transfer, including self-transfer, increments it).
/// @dev Not an identity verifier. Never use this mock as a production IIDP contract.
contract MockRevisionNFT is ERC721 {
    mapping(uint256 => uint64) public transferRevision;

    constructor() ERC721("Mock Revision", "mREV") {}

    function mint(address to, uint256 tokenId) external {
        _safeMint(to, tokenId);
    }

    function _update(address to, uint256 tokenId, address auth) internal override returns (address oldOwner) {
        oldOwner = super._update(to, tokenId, auth);
        if (oldOwner != address(0)) transferRevision[tokenId] += 1;
    }
}
