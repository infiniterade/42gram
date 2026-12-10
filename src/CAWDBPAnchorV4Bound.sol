// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {RadixLedger as FractionalLedger} from "./RadixLedger.sol";

interface ITransferRevisionTrial {
    function transferRevision(uint256 tokenId) external view returns (uint64);
}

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
///         Depositor rewards retain 128 fractional bits below a token wei. Rewards
///         go to other funded holders regardless of their aggregate pool size;
///         rounding allocation differs (see RadixLedger).
///
///         Unlike V3, the contract also fixes each account's order: an event is
///         anchored only if its sequence equals the number of events anchored
///         for that account so far and its previousEventDigest is the
///         commitment of the last one. A signed event can therefore be paid for
///         at most once, whoever sends it. In V4 the indexer counts sequence the
///         same way (anchored events, valid or not), as caw.is burns a cawonce
///         for every applied action. Body rules stay with the indexer.
///
///         Domain "CAWDBProtocol" version "3"; envelope version 2 carries the
///         four payment fields in `auth`. Version 3 additionally signs the
///         validator name (the tip recipient) and bounds each event to a
///         signed validity window of at most MAX_EVENT_TTL, so a copied
///         event cannot be front-run for its tip and a signed event
///         cannot live forever or be stretched by waiting. No owner, no admin, nothing to change
///         after deployment. Contract wallets cannot sign events.
///
///         Bound version 3 adds posting keys (delegation, docs/DELEGATION.md): a name's holder
///         may let another key sign that name's events, limited to the action kinds in its
///         scope, a daily cap in whole CAW (cost plus tip, per UTC day) and an expiry of at
///         most MAX_DELEGATION. The key can never withdraw, move the name or set keys; only
///         the holder can (they are msg.sender checks, untouched). A key stops working when
///         the holder revokes it or all keys (revokeAllDelegates), when the name is
///         transferred (its transfer revision changes) and when it expires; this is checked
///         when an event is published, so events a key signed earlier stop too. The signed
///         EIP-712 fields and the envelope are unchanged: `owner` is still the name's holder,
///         and the signature (and the envelope seal) may come from the holder or a live key.
///         A name held by a contract wallet can post through a posting key.
contract CAWDBPAnchorV4Bound is ReentrancyGuard {
    using SafeERC20 for IERC20;
    using FractionalLedger for FractionalLedger.State;

    uint256 public constant BOUND_VERSION = 3; // 3: posting keys (delegation)
    bytes32 public constant ENVELOPE_SEAL_TYPEHASH = keccak256("EnvelopeSeal(bytes32 eventDigest,bytes32 envelopeHash)");
    uint8 public constant SKIP_ENVELOPE_SEAL = 11;
    uint8 public constant SKIP_TRANSFER_REVISION = 12;
    uint8 public constant SKIP_VALIDATOR = 13;
    uint8 public constant SKIP_TTL = 14;
    uint8 public constant SKIP_NOT_YET_VALID = 15;
    // Posting keys (bound version 3). 16: signed by a key the holder set, but not live now
    // (revoked all, name transferred, expired) or the action is outside its scope.
    // 17: the key's daily cap would be exceeded. A key the holder never set (or revoked
    // one by one) is SKIP_SIGNATURE, as any other signer.
    uint8 public constant SKIP_DELEGATE = 16;
    uint8 public constant SKIP_DELEGATE_LIMIT = 17;
    /// @notice The longest a posting key may be set for.
    uint256 public constant MAX_DELEGATION = 365 days;
    /// @notice Action kinds a posting key may be given (bit `1 << action`): 0-5 and 7. Bits 8-31
    ///         of a scope are not read here; the indexer reads them (docs/DELEGATION.md).
    uint32 public constant DELEGATE_ACTION_BITS = 0xBF;
    // A signed event is valid only inside its signed window
    // [issuedAt, expiresAt], and that window may span at most this long.
    // Without a cap, a signed event is a bearer-like authorisation until
    // its (unbounded) expiry: it cannot be revoked, only out-raced,
    // transferred away from, or defunded. Measuring the span of the
    // signed window (not the time left at submission) means waiting
    // cannot stretch a long-lived signature into validity: a signature
    // issued with a 30-day window is invalid on every day of it.
    // Note: issuedAt is signer-declared. A signer can therefore choose
    // a future window for their own signature; what they cannot do is
    // extend a window after signing, and anyone holding a stored or
    // leaked signature can only ever use it inside its declared
    // <= MAX_EVENT_TTL window. Proving the signing moment itself would
    // need a chain anchor (e.g. a recent blockhash) instead of a
    // declared time, at the cost of a much shorter submission window;
    // that stronger variant is deliberately not used here.
    uint256 public constant MAX_EVENT_TTL = 7 days;
    uint256 public constant MAX_ENVELOPE_BYTES = 8192;
    // MAX_BATCH is only an upper bound on batch size, NOT a guarantee that a
    // full batch fits in one block. An earlier figure of ~5.39M gas for 50
    // events came from a light workload in the candidate's own tests.
    // Independent measurement on 2026-11-23 of valid paying posts (50
    // distinct owners' first posts, 192-byte envelopes, 1 CAW tip each) used
    // 18,961,252 gas with 128 funded names and 28,429,338 with 4,096 on the
    // pre-v2 contract, and 19,148,505 / 28,616,571 on this v2 contract — all
    // above the 10,000,000 block gas limit of chain 421018. The validator
    // must therefore estimate each batch with its exact arguments and split
    // batches to stay within the block limit; this cap only bounds the worst
    // case a single call can attempt.
    uint256 public constant MAX_BATCH = 50;
    uint256 private constant ONE = 1e18; // one whole CAW
    /// @notice Accounting version; requires a new deployment, not a storage migration.
    uint256 public constant LEDGER_VERSION = 3;
    uint256 public constant BALANCE_SCALE = 1 << 128;
    uint256 public constant MAX_TOTAL_CAW_WEI = type(uint128).max;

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
        "uint8 action,address receiverContract,uint256 receiverTokenId,uint64 tip,"
        "address validatorContract,uint256 validatorTokenId,uint64 issuedAt)"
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
        address validatorContract; // the only validator name the tip may be paid to
        uint256 validatorTokenId; // signed, so a front-runner cannot redirect the tip
        uint64 issuedAt; // signed start of the validity window [issuedAt, expiresAt]
    }

    struct SignedEvent {
        Auth auth;
        bytes signature;
        bytes envelope;
        bytes envelopeSeal;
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

    /// @dev Q128 token-wei entitlements. No exponentially growing global multiplier.
    FractionalLedger.State private _ledger;

    /// @notice Sum of deposits minus withdrawals (caw.is `totalCaw`), in wei.
    uint256 public totalCaw;

    /// @dev A posting key (bound version 3). Live while the name has the transfer revision and the
    ///      delegate epoch it was set under and the time is not past expiresAt. `spent` counts the
    ///      whole CAW its events took on UTC day `day` (cost plus tip), at most dailyCap.
    struct Delegation {
        uint64 transferRevision;
        uint64 expiresAt; // 0: never set (or revoked one by one)
        uint64 dailyCap; // whole CAW a UTC day
        uint32 epoch;
        uint32 scope; // bit `1 << action` for actions 0-7; bits 8-31 are read by the indexer
        uint64 day;
        uint64 spent;
    }

    /// @notice The posting key `key` of a name, if its holder set one.
    mapping(address collection => mapping(uint256 tokenId => mapping(address key => Delegation))) public
        delegationOf;

    /// @notice How many times the name's holder revoked all its posting keys.
    mapping(address collection => mapping(uint256 tokenId => uint32)) public delegateEpoch;

    /// @notice Posting keys the name's holder revoked one by one. A revoked key (one by one, or by
    ///         revokeAllDelegates while it was set) is never set again for the name, so the events
    ///         it signed before the revoke can never be anchored (review 2026-12-07, L-2: setting
    ///         the same key again used to make them valid within their window).
    mapping(address collection => mapping(uint256 tokenId => mapping(address key => bool))) public keyRevoked;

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
    event FractionalRemainderRedistributed(address indexed collection, uint256 indexed tokenId, uint256 rawAmount);
    event DelegateSet(
        address indexed collection,
        uint256 indexed tokenId,
        address indexed key,
        uint64 transferRevision,
        uint32 epoch,
        uint64 expiresAt,
        uint64 dailyCap,
        uint32 scope
    );
    event DelegateRevoked(address indexed collection, uint256 indexed tokenId, address indexed key);
    event DelegatesRevokedAll(address indexed collection, uint256 indexed tokenId, uint32 epoch);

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
    error AccountingMismatch();
    error LedgerCapacityExceeded();
    error InvalidDelegate();
    error InvalidDelegation();
    error KeyWasRevoked();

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
        return balanceRawOf(collection, tokenId) / BALANCE_SCALE;
    }

    /// @notice Owned entitlement in 2^-128 token-wei subunits, including retained rewards.
    /// @dev Sum of all raw entitlements equals totalCaw * BALANCE_SCALE.
    ///      Whole-wei views round down; their sum can be below totalCaw by less
    ///      than one wei per funded account. These fractions remain owned while
    ///      the account holds at least one whole wei. A debit that spends/withdraws
    ///      the last whole wei closes the stake and redistributes its <1 wei residue.
    function balanceRawOf(address collection, uint256 tokenId) public view returns (uint256) {
        return _ledger.balanceOf(_accountKey(collection, tokenId));
    }

    /// @notice Deposit `amount` of the token into a name. Anyone may deposit into any name.
    function deposit(address collection, uint256 tokenId, uint256 amount) external nonReentrant {
        if (!allowedCollection[collection]) revert InvalidCollection(collection);
        if (_holder(collection, tokenId) == address(0)) revert NoSuchName();
        if (amount == 0) revert ZeroAmount();
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = token.balanceOf(address(this)) - before;
        if (received == 0) revert ZeroAmount();
        totalCaw += received;
        if (totalCaw > MAX_TOTAL_CAW_WEI) revert LedgerCapacityExceeded();
        _add(collection, tokenId, received);
        _assertAccounting();
        emit Deposited(collection, tokenId, msg.sender, received);
    }

    /// @notice The name's current owner takes `amount` out to their own wallet.
    function withdraw(address collection, uint256 tokenId, uint256 amount) external nonReentrant {
        if (!allowedCollection[collection]) revert InvalidCollection(collection);
        if (_holder(collection, tokenId) != msg.sender) revert NotOwner();
        if (amount == 0) revert ZeroAmount();
        uint256 raw = balanceRawOf(collection, tokenId);
        if (amount > raw / BALANCE_SCALE) revert InsufficientBalance();
        totalCaw -= amount;
        _setRawBalance(collection, tokenId, raw - amount * BALANCE_SCALE);
        _closeSmallRemainder(collection, tokenId);
        _assertAccounting();
        token.safeTransfer(msg.sender, amount);
        emit Withdrawn(collection, tokenId, msg.sender, amount);
    }

    /// @notice Withdraw all whole wei and close this entitlement, including sub-wei rewards.
    /// @dev The fractional remainder (<1 token wei) is redistributed to remaining
    ///      holders. No sub-wei-only stake is retained for future compounding.
    ///      The final holder owns the exact remaining integer custody, so no dust
    ///      is stranded after every funded account closes. Partial withdrawals
    ///      keep fractions only while at least one whole wei remains.
    function withdrawAll(address collection, uint256 tokenId) external nonReentrant returns (uint256 amount) {
        if (!allowedCollection[collection]) revert InvalidCollection(collection);
        if (_holder(collection, tokenId) != msg.sender) revert NotOwner();
        uint256 raw = balanceRawOf(collection, tokenId);
        if (raw == 0) revert ZeroAmount();
        amount = raw / BALANCE_SCALE;
        uint256 fraction = raw % BALANCE_SCALE;
        _setRawBalance(collection, tokenId, 0);
        if (fraction != 0) {
            _ledger.distribute(fraction);
            emit FractionalRemainderRedistributed(collection, tokenId, fraction);
        }
        totalCaw -= amount;
        _assertAccounting();
        if (amount != 0) token.safeTransfer(msg.sender, amount);
        emit Withdrawn(collection, tokenId, msg.sender, amount);
    }

    // ------------------------------------------------------------ posting keys

    /// @notice The name's holder lets `key` sign the name's events (bound version 3): the action
    ///         kinds in `scope` (bits 0-7, a subset of DELEGATE_ACTION_BITS), at most `dailyCap`
    ///         whole CAW a UTC day (cost plus tip), until `expiresAt` (at most MAX_DELEGATION
    ///         from now). Setting a key again replaces it (and starts its day count again), but a
    ///         key that was revoked can never be set again (make a new key instead).
    ///         The key can never withdraw, move the name or set keys.
    function setDelegate(
        address collection,
        uint256 tokenId,
        address key,
        uint64 expiresAt,
        uint64 dailyCap,
        uint32 scope
    ) external {
        if (!allowedCollection[collection]) revert InvalidCollection(collection);
        if (_holder(collection, tokenId) != msg.sender) revert NotOwner();
        if (key == address(0) || key == msg.sender) revert InvalidDelegate();
        if (expiresAt <= block.timestamp || expiresAt > block.timestamp + MAX_DELEGATION) {
            revert InvalidDelegation();
        }
        uint32 actions = scope & 0xFF;
        if (dailyCap == 0 || actions == 0 || (actions & ~DELEGATE_ACTION_BITS) != 0) revert InvalidDelegation();
        // The allowed collections have transferRevision (as _check requires); a call that fails reverts.
        uint64 revision = ITransferRevisionTrial(collection).transferRevision(tokenId);
        uint32 epoch = delegateEpoch[collection][tokenId];
        // Revoked one by one, or set under an earlier epoch (revokeAllDelegates came after it).
        Delegation storage old = delegationOf[collection][tokenId][key];
        if (keyRevoked[collection][tokenId][key] || (old.expiresAt != 0 && old.epoch != epoch)) revert KeyWasRevoked();
        delegationOf[collection][tokenId][key] = Delegation({
            transferRevision: revision,
            expiresAt: expiresAt,
            dailyCap: dailyCap,
            epoch: epoch,
            scope: scope,
            day: 0,
            spent: 0
        });
        emit DelegateSet(collection, tokenId, key, revision, epoch, expiresAt, dailyCap, scope);
    }

    /// @notice The name's holder takes `key`'s permission away for good. Events it signed and
    ///         not yet published are not anchored after this, and the key cannot be set again.
    function revokeDelegate(address collection, uint256 tokenId, address key) external {
        if (!allowedCollection[collection]) revert InvalidCollection(collection);
        if (_holder(collection, tokenId) != msg.sender) revert NotOwner();
        delete delegationOf[collection][tokenId][key];
        keyRevoked[collection][tokenId][key] = true;
        emit DelegateRevoked(collection, tokenId, key);
    }

    /// @notice The name's holder takes every posting key's permission away at once (a lost
    ///         phone, an unknown key). None of those keys can be set again (setDelegate).
    function revokeAllDelegates(address collection, uint256 tokenId) external {
        if (!allowedCollection[collection]) revert InvalidCollection(collection);
        if (_holder(collection, tokenId) != msg.sender) revert NotOwner();
        uint32 epoch = delegateEpoch[collection][tokenId] + 1;
        delegateEpoch[collection][tokenId] = epoch;
        emit DelegatesRevokedAll(collection, tokenId, epoch);
    }

    // ------------------------------------------------------------------ events

    /// @notice Anchor a batch of signed events and settle their payments. Anyone
    ///         may call, naming a validator name the caller holds; tips go there,
    ///         but only for events whose signature names that same validator
    ///         name: the tip recipient is part of the signed auth, so copying
    ///         an event and naming a different validator name skips it
    ///         (SKIP_VALIDATOR) instead of redirecting the tip.
    ///         An owner sending their own events names their own name.
    /// @return reasons One reason per item (0 = anchored). Simulate with eth_call
    ///         to see what a batch would do before sending it.
    function publishEvents(address validatorContract, uint256 validatorTokenId, SignedEvent[] calldata items)
        external
        nonReentrant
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
            uint8 reason = _publishOne(items[i], i, validatorContract, validatorTokenId);
            if (reason == OK) ++published;
            else reasons[i] = reason;
        }
        emit BatchPublished(validatorContract, validatorTokenId, msg.sender, published);
    }

    /// @dev One item of publishEvents (its body until bound version 2, moved here unchanged apart
    ///      from the posting key's day count): anchor and pay it, or emit why it is skipped.
    function _publishOne(SignedEvent calldata item, uint256 i, address validatorContract, uint256 validatorTokenId)
        private
        returns (uint8)
    {
        bytes32 commitment = keccak256(item.envelope);
        (uint8 reason, address key) = _check(item, validatorContract, validatorTokenId);
        if (reason != OK) {
            emit EventSkipped(i, commitment, reason);
            return reason;
        }
        Auth calldata a = item.auth;
        uint64 index = nextCommitIndex[a.nftContract][a.tokenId];
        nextCommitIndex[a.nftContract][a.tokenId] = index + 1;
        lastCommitment[a.nftContract][a.tokenId] = commitment;
        emit EventCommitted(a.nftContract, a.tokenId, index, commitment);
        // Counted before the next item of the batch is checked against the same cap.
        if (key != address(0)) _recordSpend(a, key);
        _pay(a, index, validatorContract, validatorTokenId);
        return OK;
    }

    /// @notice What publishEvents would do with this single event now (0 = anchor it),
    ///         judged against the validator name the event itself was signed for.
    ///         For several events of one account, simulate publishEvents instead.
    function checkEvent(SignedEvent calldata item) external view returns (uint8 reason) {
        (reason,) = _check(item, item.auth.validatorContract, item.auth.validatorTokenId);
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
                DOMAIN_TYPEHASH, keccak256("CAWDBProtocol"), keccak256("3"), block.chainid, address(this)
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", domain, keccak256(abi.encode(EVENT_TYPEHASH, a))));
    }

    /// @notice Second signature binds the exact existing envelope to its auth.
    function envelopeSealDigest(Auth calldata a, bytes calldata envelope) public view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(
                DOMAIN_TYPEHASH, keccak256("CAWDBProtocol"), keccak256("3"), block.chainid, address(this)
            )
        );
        bytes32 seal = keccak256(abi.encode(ENVELOPE_SEAL_TYPEHASH, eventDigest(a), keccak256(envelope)));
        return keccak256(abi.encodePacked("\x19\x01", domain, seal));
    }

    /// @dev The reason an event would be skipped (OK = anchor it) and, when a posting key signed
    ///      it, that key (address(0) when the holder signed).
    function _check(SignedEvent calldata item, address validatorContract, uint256 validatorTokenId)
        internal
        view
        returns (uint8, address key)
    {
        Auth calldata a = item.auth;
        if (!allowedCollection[a.nftContract]) return (SKIP_COLLECTION, address(0));
        if (a.chainId != block.chainid) return (SKIP_CHAIN, address(0));
        if (block.timestamp > a.expiresAt) return (SKIP_EXPIRED, address(0));
        if (block.timestamp < a.issuedAt) return (SKIP_NOT_YET_VALID, address(0));
        if (a.expiresAt < a.issuedAt || a.expiresAt - a.issuedAt > MAX_EVENT_TTL) return (SKIP_TTL, address(0));
        if (item.envelope.length == 0 || item.envelope.length > MAX_ENVELOPE_BYTES) {
            return (SKIP_ENVELOPE, address(0));
        }
        address signer = _recover(eventDigest(a), item.signature);
        if (signer == address(0)) return (SKIP_SIGNATURE, address(0));
        if (signer != a.owner) {
            // Another signer counts only as a posting key the name's holder has set.
            if (delegationOf[a.nftContract][a.tokenId][signer].expiresAt == 0) return (SKIP_SIGNATURE, address(0));
            key = signer;
        }
        if (_holder(a.nftContract, a.tokenId) != a.owner) return (SKIP_NOT_OWNER, key);
        if (_recover(envelopeSealDigest(a, item.envelope), item.envelopeSeal) != signer) {
            return (SKIP_ENVELOPE_SEAL, key);
        }
        try ITransferRevisionTrial(a.nftContract).transferRevision(a.tokenId) returns (uint64 revision) {
            if (revision != a.transferRevision) return (SKIP_TRANSFER_REVISION, key);
        } catch {
            return (SKIP_TRANSFER_REVISION, key);
        }
        // a.transferRevision is the name's current revision from here on.
        if (key != address(0) && !_delegateLive(a, key)) return (SKIP_DELEGATE, key);
        uint64 index = nextCommitIndex[a.nftContract][a.tokenId];
        if (index == type(uint64).max) return (SKIP_INDEX_FULL, key);
        if (a.sequence != index || a.previousEventDigest != lastCommitment[a.nftContract][a.tokenId]) {
            return (SKIP_SEQUENCE, key);
        }
        (Price memory p, bool ok) = priceOf(a.action, a.tip);
        if (!ok || !_receiverOk(a)) return (SKIP_PAYMENT, key);
        if (balanceOf(a.nftContract, a.tokenId) < p.cost + p.toValidator) return (SKIP_LOW_BALANCE, key);
        if (key != address(0) && !_withinCap(a, key, p.cost + p.toValidator)) return (SKIP_DELEGATE_LIMIT, key);
        // Last, so every pre-existing skip reason keeps its meaning for events
        // that fail an earlier check: the tip may only be paid to the validator
        // name the owner signed for.
        if (a.validatorContract != validatorContract || a.validatorTokenId != validatorTokenId) {
            return (SKIP_VALIDATOR, key);
        }
        return (OK, key);
    }

    /// @dev The posting key was set under the name's current revision (a.transferRevision, checked
    ///      before) and delegate epoch, has not expired, and its scope has the event's action.
    function _delegateLive(Auth calldata a, address key) private view returns (bool) {
        Delegation storage d = delegationOf[a.nftContract][a.tokenId][key];
        return d.transferRevision == a.transferRevision && d.epoch == delegateEpoch[a.nftContract][a.tokenId]
            && block.timestamp <= d.expiresAt && a.action < 8 && ((d.scope >> a.action) & 1) == 1;
    }

    /// @dev The key's whole CAW today, with this event's `spendWei` (cost plus tip), within its cap.
    function _withinCap(Auth calldata a, address key, uint256 spendWei) private view returns (bool) {
        Delegation storage d = delegationOf[a.nftContract][a.tokenId][key];
        uint256 spent = d.day == block.timestamp / 1 days ? d.spent : 0;
        return spent + spendWei / ONE <= d.dailyCap;
    }

    /// @dev Adds a published event's cost plus tip to the key's count for today.
    function _recordSpend(Auth calldata a, address key) private {
        (Price memory p,) = priceOf(a.action, a.tip);
        Delegation storage d = delegationOf[a.nftContract][a.tokenId][key];
        uint64 today = uint64(block.timestamp / 1 days);
        uint256 spent = d.day == today ? d.spent : 0;
        d.day = today;
        // At most dailyCap (a uint64): _withinCap allowed it.
        d.spent = uint64(spent + (p.cost + p.toValidator) / ONE);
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
        _closeSmallRemainder(a.nftContract, a.tokenId);
        _assertAccounting();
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

    // ---------------------------------------------------- fractional ledger

    /// @dev CawProfileLedger.spendAndDistribute: the spender pays `spend`;
    ///      `distribute` of it raises every other depositor's balance in
    ///      proportion, retaining Q128 fractional entitlements. Only when there
    ///      are no other funded holders is the distribution refunded to the payer.
    ///      The old small-pool cutoff is removed. `totalCaw` is unchanged.
    function _spendAndDistribute(address collection, uint256 tokenId, uint256 spend, uint256 distribute)
        private
    {
        uint256 balance = balanceRawOf(collection, tokenId);
        uint256 rawSpend = spend * BALANCE_SCALE;
        uint256 rawDistribute = distribute * BALANCE_SCALE;
        if (balance < rawSpend) revert InsufficientBalance(); // _check already made sure
        uint256 newBalance = balance - rawSpend;
        uint256 denominator = _ledger.total() - balance;
        // Manifesto rule: distribute to the other funded holders proportionally.
        // No small-pool cutoff that amplifies subunit rounding into whole-fee refunds.
        if (denominator > 0) {
            // Exclude the payer completely before changing other depositors'
            // balances. Restore the remainder only after that redistribution.
            _setRawBalance(collection, tokenId, 0);
            _ledger.distribute(rawDistribute);
        } else {
            newBalance += rawDistribute;
        }
        _setRawBalance(collection, tokenId, newBalance);
    }

    function _add(address collection, uint256 tokenId, uint256 amount) private {
        _ledger.increase(_accountKey(collection, tokenId), amount * BALANCE_SCALE);
    }

    function _setRawBalance(address collection, uint256 tokenId, uint256 newBalance) private {
        _ledger.set(_accountKey(collection, tokenId), newBalance);
    }

    function _accountKey(address collection, uint256 tokenId) private pure returns (bytes32) {
        return keccak256(abi.encode(collection, tokenId));
    }

    /// @dev Prevent a near-zero rounding residual from compounding into a large
    ///      position. This explicit exit policy sacrifices less than one token wei,
    ///      distributes it proportionally to remaining holders, and keeps every
    ///      active stake >=1 wei. Called AFTER receiver/validator credits so aliases
    ///      that restore the payer's balance do not unnecessarily close its stake.
    function _closeSmallRemainder(address collection, uint256 tokenId) private {
        uint256 raw = balanceRawOf(collection, tokenId);
        if (raw == 0 || raw >= BALANCE_SCALE) return;
        _setRawBalance(collection, tokenId, 0);
        // Exact aggregate backing in whole wei guarantees another nonzero holder.
        _ledger.distribute(raw);
        emit FractionalRemainderRedistributed(collection, tokenId, raw);
    }

    function _assertAccounting() private view {
        if (_ledger.total() != totalCaw * BALANCE_SCALE) revert AccountingMismatch();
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

