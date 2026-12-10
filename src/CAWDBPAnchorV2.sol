// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

/// @title CAWDBP Anchor V2 — STRICT-DA v1 reference implementation
/// @notice A canonical, append-only anchor for IIDP-style ERC-721 NFT accounts.
/// @dev Implements the proposed CAWDBProtocol AWP-0001 on-chain interface.
///      Full DAG-CBOR / EIP-712 / owner-revision / sequence validation is OFF-CHAIN.
///      The transfer history and signed envelopes MUST be independently verified by indexers.
///      Experimental code. Not audited and not suitable for mainnet deployment.
contract CAWDBPAnchorV2 {
    uint256 public constant MAX_ENVELOPE_BYTES = 8192;

    error DirectEOAOnly();
    error EmptyCollectionList();
    error InvalidCollection(address collection);
    error DuplicateCollection(address collection);
    error CollectionNotAllowed(address collection);
    error NotTokenOwner(address expectedOwner, address caller);
    error InvalidEnvelopeLength(uint256 length);
    error CommitmentMismatch(bytes32 expected, bytes32 actual);
    error CommitIndexMismatch(uint64 expected, uint64 actual);
    error CommitIndexOverflow();

    /// @notice Immutable-in-practice allowlist set once in constructor (no administrator).
    mapping(address collection => bool) public allowedCollection;

    /// @notice Next successful on-chain commit index for a specific NFT account.
    /// @dev This index is NOT the signed event sequence. Invalid envelopes still consume indices.
    mapping(address collection => mapping(uint256 tokenId => uint64)) public nextCommitIndex;

    /// @notice One log is emitted per successful publishEvent transaction.
    event EventCommitted(
        address indexed nftContract,
        uint256 indexed tokenId,
        uint64 indexed commitIndex,
        bytes32 eventCommitment
    );

    constructor(address[] memory collections) {
        if (collections.length == 0) revert EmptyCollectionList();

        for (uint256 i; i < collections.length; ++i) {
            address collection = collections[i];
            if (collection == address(0) || collection.code.length == 0) {
                revert InvalidCollection(collection);
            }
            if (allowedCollection[collection]) revert DuplicateCollection(collection);
            allowedCollection[collection] = true;
        }
    }

    /// @notice Publish a signed envelope's exact bytes in transaction calldata.
    /// @dev The call MUST originate directly from the current ERC-721 owner EOA.
    ///      Neither this contract nor this event proves envelope signature validity.
    ///      A compliant node MUST recover the envelopeBytes from transaction input,
    ///      strictly re-encode/check the ABI, inspect historical NFT Transfers, and
    ///      validate CBOR, EIP-712 signatures, nonces and account sequence.
    function publishEvent(
        address nftContract,
        uint256 tokenId,
        uint64 expectedCommitIndex,
        bytes32 eventCommitment,
        bytes calldata envelopeBytes
    ) external {
        // Scope restriction for STRICT-DA v1; contract wallets and relayers are unsupported.
        if (msg.sender != tx.origin) revert DirectEOAOnly();
        if (!allowedCollection[nftContract]) revert CollectionNotAllowed(nftContract);

        address owner = IERC721(nftContract).ownerOf(tokenId);
        if (owner != msg.sender) revert NotTokenOwner(owner, msg.sender);

        uint256 length = envelopeBytes.length;
        if (length == 0 || length > MAX_ENVELOPE_BYTES) {
            revert InvalidEnvelopeLength(length);
        }

        bytes32 actual = keccak256(envelopeBytes);
        if (actual != eventCommitment) revert CommitmentMismatch(eventCommitment, actual);

        uint64 nextIndex = nextCommitIndex[nftContract][tokenId];
        if (expectedCommitIndex != nextIndex) {
            revert CommitIndexMismatch(nextIndex, expectedCommitIndex);
        }
        if (nextIndex == type(uint64).max) revert CommitIndexOverflow();

        nextCommitIndex[nftContract][tokenId] = nextIndex + 1;
        emit EventCommitted(nftContract, tokenId, nextIndex, eventCommitment);
    }
}
