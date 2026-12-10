// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title CAWDBP Anchor V4 (experimental, unaudited)
/// @notice Anchor V3 plus caw.is economics. CAW (testCAW during the trial) is
///         deposited into names; each anchored event pays the caw.is action
///         cost from the signer's name and an optional tip to the validator's
///         name. The payment fields are part of the owner's EIP-712 signature,
///         so the validator cannot change them.
/// @dev    Costs and splits are the caw.is baselines (CawActions.sol), in whole
///         CAW: CAW (post) 5,000, all to depositors; LIKE 2,000, 80% receiver /
///         20% depositors; RECAW 4,000, 50/50; FOLLOW 30,000, 80/20; UNLIKE and
///         UNFOLLOW 0; OTHER 0, but 1,000 to the validator when it carries no
///         tip. The caw.is ETH cap is dormant without a price oracle, as here.
///         "Depositors" is the caw.is reward multiplier over every deposited
///         balance (CawProfileLedger.spendAndDistribute), ported as written.
///
///         Unlike V3, the contract also fixes each account's order: an event is
///         anchored only if its sequence equals the number of events anchored
///         for that account so far and its previousEventDigest is the
///         commitment of the last one. A signed event can therefore be paid for
///         at most once, whoever sends it. In V4 the indexer counts sequence the
///         same way (anchored events, valid or not), as caw.is burns a cawonce
///         for every applied action. Body rules stay with the indexer.
///
///         Domain "CAWDBProtocol" version "2"; envelope version 2 carries the
///         four payment fields in `auth`. No owner, no admin, nothing to change
///         after deployment. Contract wallets are not supported.
contract CAWDBPAnchorV4 {
    using SafeERC20 for IERC20;

    uint256 public constant MAX_ENVELOPE_BYTES = 8192;
    uint256 public constant MAX_BATCH = 256;
    uint256 private constant ONE = 1e18; // one whole CAW
    uint256 private constant PRECISION = 1e18;

    // Action kinds, numbered as caw.is ActionType (6 = WITHDRAW is not an event here).
    uint8 public constant ACTION_CAW = 0;
    uint8 public constant ACTION_LIKE = 1;
    uint8 public constant ACTION_UNLIKE = 2;
    uint8 public constant ACTION_RECAW = 3;
    uint8 public constant ACTION_FOLLOW = 4;
    uint8 public constant ACTION_UNFOLLOW = 5;
    uint8 public constant ACTION_OTHER = 7;

    bytes32 public constant EVENT_TYPEHASH = keccak256(
        "CAWDBEvent(uint256 chainId,address nftContract,uint256 tokenId,uint64 transferRevision,"
        "uint64 ownershipBlock,bytes32 ownershipBlockHash,address owner,uint64 sequence,"
        "bytes32 previousEventDigest,bytes32 nonce,uint64 expiresAt,bytes32 bodyDigest,"
        "uint8 action,address receiverContract,uint256 receiverTokenId,uint64 tip)"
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
        uint8 action;
        address receiverContract;
        uint256 receiverTokenId;
        uint64 tip; // whole CAW to the validator's name
    }

    struct SignedEvent {
        Auth auth;
        bytes signature;
        bytes envelope;
    }

    /// @dev What one event moves, in CAW wei.
    struct Price {
        uint256 cost; // the caw.is action cost, paid by the signer's name
        uint256 toDepositors; // part of `cost` spread over all depositors
        uint256 toReceiver; // part of `cost` credited to the receiver's name
        uint256 toValidator; // tip (or the 1,000 CAW OTHER floor), paid on top of `cost`
    }

    // Reasons an event is skipped (0 = it would be anchored). 1-7 as in V3.
    uint8 public constant OK = 0;
    uint8 public constant SKIP_COLLECTION = 1;
    uint8 public constant SKIP_CHAIN = 2;
    uint8 public constant SKIP_EXPIRED = 3;
    uint8 public constant SKIP_ENVELOPE = 4;
    uint8 public constant SKIP_SIGNATURE = 5;
    uint8 public constant SKIP_NOT_OWNER = 6;
    uint8 public constant SKIP_INDEX_FULL = 7;
    uint8 public constant SKIP_SEQUENCE = 8;
    uint8 public constant SKIP_PAYMENT = 9;
    uint8 public constant SKIP_LOW_BALANCE = 10;

    /// @notice The deposited token: testCAW in the trial, CAW at launch.
    IERC20 public immutable token;

    mapping(address collection => bool) public allowedCollection;

    /// @notice Events anchored per account so far; the sequence the next event must carry.
    mapping(address collection => mapping(uint256 tokenId => uint64)) public nextCommitIndex;

    /// @notice Commitment of the account's last anchored event (zero before the first).
    mapping(address collection => mapping(uint256 tokenId => bytes32)) public lastCommitment;

    /// @dev caw.is `cawOwnership`: balances are shares scaled by `rewardMultiplier`.
    mapping(address collection => mapping(uint256 tokenId => uint256)) private _shares;

    /// @notice Sum of deposits minus withdrawals (caw.is `totalCaw`), in wei.
    uint256 public totalCaw;

    /// @notice caw.is reward multiplier; grows when CAW is spread over depositors.
    uint256 public rewardMultiplier = PRECISION;

    event EventCommitted(
        address indexed nftContract,
        uint256 indexed tokenId,
        uint64 indexed commitIndex,
        bytes32 eventCommitment
    );
    event EventSkipped(uint256 indexed itemIndex, bytes32 eventCommitment, uint8 reason);
    event Paid(
        address indexed nftContract,
        uint256 indexed tokenId,
        uint64 indexed commitIndex,
        uint8 action,
        address receiverContract,
        uint256 receiverTokenId,
        uint256 cost,
        uint256 toValidator
    );
    event BatchPublished(
        address indexed validatorContract,
        uint256 indexed validatorTokenId,
        address indexed sender,
        uint256 published
    );
    event Deposited(
        address indexed collection, uint256 indexed tokenId, address indexed from, uint256 amount
    );
    event Withdrawn(address indexed collection, uint256 indexed tokenId, address indexed to, uint256 amount);

    error EmptyCollectionList();
    error InvalidCollection(address collection);
    error DuplicateCollection(address collection);
    error InvalidToken();
    error EmptyBatch();
    error BatchTooLarge(uint256 items);
    error NotValidatorOwner();
    error NoSuchName();
    error NotOwner();
    error ZeroAmount();
    error InsufficientBalance();

    constructor(IERC20 depositToken, address[] memory collections) {
        if (address(depositToken).code.length == 0) revert InvalidToken();
        if (collections.length == 0) revert EmptyCollectionList();
        token = depositToken;
        for (uint256 i; i < collections.length; ++i) {
            address collection = collections[i];
            if (collection == address(0) || collection.code.length == 0) {
                revert InvalidCollection(collection);
            }
            if (allowedCollection[collection]) revert DuplicateCollection(collection);
            allowedCollection[collection] = true;
        }
    }

    // ---------------------------------------------------------------- deposits

    /// @notice CAW credited to a name, in wei.
    function balanceOf(address collection, uint256 tokenId) public view returns (uint256) {
        return _shares[collection][tokenId] * rewardMultiplier / PRECISION;
    }

    /// @notice Deposit `amount` of the token into a name. Anyone may deposit into any name.
    function deposit(address collection, uint256 tokenId, uint256 amount) external {
        if (!allowedCollection[collection]) revert InvalidCollection(collection);
        if (_holder(collection, tokenId) == address(0)) revert NoSuchName();
        if (amount == 0) revert ZeroAmount();
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = token.balanceOf(address(this)) - before;
        if (received == 0) revert ZeroAmount();
        totalCaw += received;
        _add(collection, tokenId, received);
        emit Deposited(collection, tokenId, msg.sender, received);
    }

    /// @notice The name's current owner takes `amount` out to their own wallet.
    function withdraw(address collection, uint256 tokenId, uint256 amount) external {
        if (!allowedCollection[collection]) revert InvalidCollection(collection);
        if (_holder(collection, tokenId) != msg.sender) revert NotOwner();
        if (amount == 0) revert ZeroAmount();
        uint256 balance = balanceOf(collection, tokenId);
        if (amount > balance) revert InsufficientBalance();
        totalCaw -= amount;
        _setBalance(collection, tokenId, balance - amount);
        token.safeTransfer(msg.sender, amount);
        emit Withdrawn(collection, tokenId, msg.sender, amount);
    }

    // ------------------------------------------------------------------ events

    /// @notice Anchor a batch of signed events and settle their payments. Anyone
    ///         may call, naming a validator name the caller holds; tips go there.
    ///         An owner sending their own events names their own name.
    /// @return reasons One reason per item (0 = anchored). Simulate with eth_call
    ///         to see what a batch would do before sending it.
    function publishEvents(address validatorContract, uint256 validatorTokenId, SignedEvent[] calldata items)
        external
        returns (uint8[] memory reasons)
    {
        uint256 count = items.length;
        if (count == 0) revert EmptyBatch();
        if (count > MAX_BATCH) revert BatchTooLarge(count);
        if (
            !allowedCollection[validatorContract]
                || _holder(validatorContract, validatorTokenId) != msg.sender
        ) {
            revert NotValidatorOwner();
        }
        reasons = new uint8[](count);
        uint256 published;
        for (uint256 i; i < count; ++i) {
            SignedEvent calldata item = items[i];
            bytes32 commitment = keccak256(item.envelope);
            uint8 reason = _check(item);
            if (reason != OK) {
                reasons[i] = reason;
                emit EventSkipped(i, commitment, reason);
                continue;
            }
            Auth calldata a = item.auth;
            uint64 index = nextCommitIndex[a.nftContract][a.tokenId];
            nextCommitIndex[a.nftContract][a.tokenId] = index + 1;
            lastCommitment[a.nftContract][a.tokenId] = commitment;
            emit EventCommitted(a.nftContract, a.tokenId, index, commitment);
            _pay(a, index, validatorContract, validatorTokenId);
            ++published;
        }
        emit BatchPublished(validatorContract, validatorTokenId, msg.sender, published);
    }

    /// @notice What publishEvents would do with this single event now (0 = anchor it).
    ///         For several events of one account, simulate publishEvents instead.
    function checkEvent(SignedEvent calldata item) external view returns (uint8) {
        return _check(item);
    }

    /// @notice What an event of this kind moves, in CAW wei. `ok` is false for an unknown kind.
    function priceOf(uint8 action, uint64 tip) public pure returns (Price memory p, bool ok) {
        ok = true;
        if (action == ACTION_CAW) {
            p.cost = 5_000 * ONE;
            p.toDepositors = p.cost;
        } else if (action == ACTION_LIKE) {
            p.cost = 2_000 * ONE;
            p.toDepositors = p.cost / 5;
            p.toReceiver = p.cost - p.toDepositors;
        } else if (action == ACTION_RECAW) {
            p.cost = 4_000 * ONE;
            p.toDepositors = p.cost / 2;
            p.toReceiver = p.cost - p.toDepositors;
        } else if (action == ACTION_FOLLOW) {
            p.cost = 30_000 * ONE;
            p.toDepositors = p.cost / 5;
            p.toReceiver = p.cost - p.toDepositors;
        } else if (action == ACTION_UNLIKE || action == ACTION_UNFOLLOW) {
            // no charge, as in caw.is; the validator's tip floor keeps them from being free
        } else if (action == ACTION_OTHER) {
            if (tip == 0) p.toValidator = 1_000 * ONE;
        } else {
            ok = false;
        }
        p.toValidator += uint256(tip) * ONE;
    }

    /// @notice The EIP-712 digest the owner signs for these fields.
    function eventDigest(Auth calldata a) public view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(
                DOMAIN_TYPEHASH, keccak256("CAWDBProtocol"), keccak256("2"), block.chainid, address(this)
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
        if (_holder(a.nftContract, a.tokenId) != a.owner) return SKIP_NOT_OWNER;
        uint64 index = nextCommitIndex[a.nftContract][a.tokenId];
        if (index == type(uint64).max) return SKIP_INDEX_FULL;
        if (a.sequence != index || a.previousEventDigest != lastCommitment[a.nftContract][a.tokenId]) {
            return SKIP_SEQUENCE;
        }
        (Price memory p, bool ok) = priceOf(a.action, a.tip);
        if (!ok || !_receiverOk(a)) return SKIP_PAYMENT;
        if (balanceOf(a.nftContract, a.tokenId) < p.cost + p.toValidator) return SKIP_LOW_BALANCE;
        return OK;
    }

    /// @dev LIKE, RECAW and FOLLOW name an existing name of an allowed collection
    ///      (the post's author, the followed account); FOLLOW not oneself. Every
    ///      other kind leaves the receiver empty.
    function _receiverOk(Auth calldata a) private view returns (bool) {
        uint8 action = a.action;
        if (action == ACTION_LIKE || action == ACTION_RECAW || action == ACTION_FOLLOW) {
            if (!allowedCollection[a.receiverContract]) return false;
            if (_holder(a.receiverContract, a.receiverTokenId) == address(0)) return false;
            if (
                action == ACTION_FOLLOW && a.receiverContract == a.nftContract
                    && a.receiverTokenId == a.tokenId
            ) {
                return false;
            }
            return true;
        }
        return a.receiverContract == address(0) && a.receiverTokenId == 0;
    }

    function _pay(Auth calldata a, uint64 index, address validatorContract, uint256 validatorTokenId)
        private
    {
        (Price memory p,) = priceOf(a.action, a.tip);
        // caw.is spends the action cost and the tip in two calls; the tip
        // distributes nothing, so one call gives the same result with one
        // rounding step instead of two (and the balance _check saw is enough).
        uint256 spend = p.cost + p.toValidator;
        if (spend > 0) _spendAndDistribute(a.nftContract, a.tokenId, spend, p.toDepositors);
        if (p.toReceiver > 0) _add(a.receiverContract, a.receiverTokenId, p.toReceiver);
        if (p.toValidator > 0) _add(validatorContract, validatorTokenId, p.toValidator);
        emit Paid(
            a.nftContract,
            a.tokenId,
            index,
            a.action,
            a.receiverContract,
            a.receiverTokenId,
            p.cost,
            p.toValidator
        );
    }

    // ---------------------------------------------------- caw.is ledger (ported)

    /// @dev CawProfileLedger.spendAndDistribute: the spender pays `spend`;
    ///      `distribute` of it raises every other depositor's balance in
    ///      proportion. If everyone else holds less than `distribute`, it goes
    ///      back to the spender (caps each raise at 2x). `totalCaw` is unchanged.
    function _spendAndDistribute(address collection, uint256 tokenId, uint256 spend, uint256 distribute)
        private
    {
        uint256 balance = balanceOf(collection, tokenId);
        if (balance < spend) revert InsufficientBalance(); // _check already made sure
        uint256 newBalance = balance - spend;
        uint256 denominator = totalCaw > balance ? totalCaw - balance : 0;
        if (denominator >= distribute && denominator > 0) {
            rewardMultiplier += rewardMultiplier * distribute / denominator;
        } else {
            newBalance += distribute;
        }
        _setBalance(collection, tokenId, newBalance);
    }

    function _add(address collection, uint256 tokenId, uint256 amount) private {
        _setBalance(collection, tokenId, balanceOf(collection, tokenId) + amount);
    }

    function _setBalance(address collection, uint256 tokenId, uint256 newBalance) private {
        _shares[collection][tokenId] = PRECISION * newBalance / rewardMultiplier;
    }

    // ----------------------------------------------------------------- helpers

    function _holder(address collection, uint256 tokenId) private view returns (address) {
        try IERC721(collection).ownerOf(tokenId) returns (address holder) {
            return holder;
        } catch {
            return address(0);
        }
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
