// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

/// @title CAWDBP Anchor V3 (experimental, unaudited)
/// @notice Signed events of NFT accounts, published in batches by anyone: a
///         validator that pays the gas, or the owner. Each event is checked
///         here before it is anchored: the collection is allowed, the chain
///         is this one, the signature deadline has not passed, the envelope
///         fits, the EIP-712 signature is the owner's, and that owner holds
///         the NFT now. So nobody can anchor events for an account they do
///         not control, whoever pays for the transaction.
/// @dev    The rest of CIP-0001/0002 stays with the indexer, exactly as in V2:
///         sequence and previous event, transfer revision and checkpoint,
///         nonce reuse, canonical DAG-CBOR and the body schema. The envelope
///         bytes are in the transaction input (STRICT-DA). An event that fails
///         a check is skipped with a reason (EventSkipped); the rest of the
///         batch is still anchored. Signatures are verified against the same
///         typed data the indexer verifies (domain "CAWDBProtocol" v1, this
///         contract as verifyingContract). Contract wallets are not supported.
contract CAWDBPAnchorV3 {
    uint256 public constant MAX_ENVELOPE_BYTES = 8192;
    uint256 public constant MAX_BATCH = 256;

    bytes32 public constant EVENT_TYPEHASH = keccak256(
        "CAWDBEvent(uint256 chainId,address nftContract,uint256 tokenId,uint64 transferRevision,"
        "uint64 ownershipBlock,bytes32 ownershipBlockHash,address owner,uint64 sequence,"
        "bytes32 previousEventDigest,bytes32 nonce,uint64 expiresAt,bytes32 bodyDigest)"
    );
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    uint256 private constant HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    /// @dev The signed fields, in the order of the EIP-712 type (all static).
    struct Auth {
        uint256 chainId;
        address nftContract;
        uint256 tokenId;
        uint64 transferRevision;
        uint64 ownershipBlock;
        bytes32 ownershipBlockHash;
        address owner;
        uint64 sequence;
        bytes32 previousEventDigest;
        bytes32 nonce;
        uint64 expiresAt;
        bytes32 bodyDigest;
    }

    struct SignedEvent {
        Auth auth;
        bytes signature;
        bytes envelope;
    }

    // Reasons an event is skipped (0 = it would be anchored).
    uint8 public constant OK = 0;
    uint8 public constant SKIP_COLLECTION = 1;
    uint8 public constant SKIP_CHAIN = 2;
    uint8 public constant SKIP_EXPIRED = 3;
    uint8 public constant SKIP_ENVELOPE = 4;
    uint8 public constant SKIP_SIGNATURE = 5;
    uint8 public constant SKIP_NOT_OWNER = 6;
    uint8 public constant SKIP_INDEX_FULL = 7;

    mapping(address collection => bool) public allowedCollection;

    /// @dev Counts anchored events per account, as in V2. Not the signed sequence.
    mapping(address collection => mapping(uint256 tokenId => uint64)) public nextCommitIndex;

    event EventCommitted(
        address indexed nftContract,
        uint256 indexed tokenId,
        uint64 indexed commitIndex,
        bytes32 eventCommitment
    );
    event EventSkipped(uint256 indexed itemIndex, bytes32 eventCommitment, uint8 reason);

    error EmptyCollectionList();
    error InvalidCollection(address collection);
    error DuplicateCollection(address collection);
    error EmptyBatch();
    error BatchTooLarge(uint256 items);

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

    /// @notice Anchor a batch of signed events. Anyone may call.
    /// @return published How many events were anchored (the others were skipped).
    function publishEvents(SignedEvent[] calldata items) external returns (uint256 published) {
        uint256 count = items.length;
        if (count == 0) revert EmptyBatch();
        if (count > MAX_BATCH) revert BatchTooLarge(count);
        for (uint256 i; i < count; ++i) {
            SignedEvent calldata item = items[i];
            bytes32 commitment = keccak256(item.envelope);
            uint8 reason = _check(item);
            Auth calldata a = item.auth;
            uint64 index;
            if (reason == OK) {
                index = nextCommitIndex[a.nftContract][a.tokenId];
                if (index == type(uint64).max) reason = SKIP_INDEX_FULL;
            }
            if (reason != OK) {
                emit EventSkipped(i, commitment, reason);
                continue;
            }
            nextCommitIndex[a.nftContract][a.tokenId] = index + 1;
            emit EventCommitted(a.nftContract, a.tokenId, index, commitment);
            ++published;
        }
    }

    /// @notice What publishEvents would do with this event now (0 = anchor it).
    function checkEvent(SignedEvent calldata item) external view returns (uint8) {
        return _check(item);
    }

    /// @notice The EIP-712 digest the owner signs for these fields.
    function eventDigest(Auth calldata a) public view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(
                DOMAIN_TYPEHASH, keccak256("CAWDBProtocol"), keccak256("1"), block.chainid, address(this)
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", domain, keccak256(abi.encode(EVENT_TYPEHASH, a))));
    }

    function _check(SignedEvent calldata item) internal view returns (uint8) {
        Auth calldata a = item.auth;
        if (!allowedCollection[a.nftContract]) return SKIP_COLLECTION;
        if (a.chainId != block.chainid) return SKIP_CHAIN;
        if (block.timestamp > a.expiresAt) return SKIP_EXPIRED;
        uint256 length = item.envelope.length;
        if (length == 0 || length > MAX_ENVELOPE_BYTES) return SKIP_ENVELOPE;
        address signer = _recover(eventDigest(a), item.signature);
        if (signer == address(0) || signer != a.owner) return SKIP_SIGNATURE;
        try IERC721(a.nftContract).ownerOf(a.tokenId) returns (address holder) {
            if (holder != a.owner) return SKIP_NOT_OWNER;
        } catch {
            return SKIP_NOT_OWNER;
        }
        return OK;
    }

    /// @dev Canonical secp256k1 only (low s, v 27 or 28), as the indexer accepts.
    function _recover(bytes32 digest, bytes calldata signature) private pure returns (address) {
        if (signature.length != 65) return address(0);
        bytes32 r = bytes32(signature[0:32]);
        bytes32 s = bytes32(signature[32:64]);
        uint8 v = uint8(signature[64]);
        if ((v != 27 && v != 28) || uint256(s) == 0 || uint256(s) > HALF_N) return address(0);
        return ecrecover(digest, v, r, s);
    }
}
