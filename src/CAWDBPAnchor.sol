// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

/// @title CAWDBP Anchor
/// @notice An append-only document hash registry gated by ownership of an IIDP NFT.
/// @dev The IIDP contract is a trusted, immutable dependency. Approval to transfer an NFT
/// does not grant permission to anchor. Historical entries survive transfers and burns.
contract CAWDBPAnchor {
    struct AnchorRecord {
        bytes32 documentHash;
        address submitter;
        uint256 timestamp;
    }

    error InvalidIIDPContract(address iidp);
    error EmptyDocumentHash();
    error NotTokenOwner(uint256 tokenId, address caller);
    error DocumentAlreadyAnchored(uint256 tokenId, bytes32 documentHash);
    error AnchorNotFound(uint256 tokenId, uint256 index);

    event DocumentAnchored(
        uint256 indexed tokenId,
        uint256 indexed index,
        address indexed submitter,
        bytes32 documentHash,
        uint256 timestamp
    );

    IERC721 public immutable iidp;

    mapping(uint256 tokenId => AnchorRecord[]) private _anchors;
    mapping(uint256 tokenId => mapping(bytes32 documentHash => bool)) public isAnchored;

    constructor(address iidpAddress) {
        if (iidpAddress.code.length == 0) revert InvalidIIDPContract(iidpAddress);
        iidp = IERC721(iidpAddress);
    }

    /// @notice Register a nonzero document hash under an NFT owned by the caller.
    /// @dev Hash uniqueness is per token. Errors from the trusted IIDP's ownerOf propagate.
    /// @return index The zero-based position in this token's permanent history.
    function anchor(uint256 tokenId, bytes32 documentHash) external returns (uint256 index) {
        if (documentHash == bytes32(0)) revert EmptyDocumentHash();
        if (iidp.ownerOf(tokenId) != msg.sender) revert NotTokenOwner(tokenId, msg.sender);
        if (isAnchored[tokenId][documentHash]) revert DocumentAlreadyAnchored(tokenId, documentHash);

        index = _anchors[tokenId].length;
        isAnchored[tokenId][documentHash] = true;
        _anchors[tokenId].push(
            AnchorRecord({documentHash: documentHash, submitter: msg.sender, timestamp: block.timestamp})
        );

        emit DocumentAnchored(tokenId, index, msg.sender, documentHash, block.timestamp);
    }

    /// @notice Number of entries, including entries made by previous owners.
    function anchorCount(uint256 tokenId) external view returns (uint256) {
        return _anchors[tokenId].length;
    }

    /// @notice Read a permanent entry without requiring current ownership or token existence.
    function getAnchor(uint256 tokenId, uint256 index) external view returns (AnchorRecord memory) {
        if (index >= _anchors[tokenId].length) revert AnchorNotFound(tokenId, index);
        return _anchors[tokenId][index];
    }
}
