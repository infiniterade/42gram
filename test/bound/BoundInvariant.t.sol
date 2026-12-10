// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

// Invariants of Anchor V4 Bound (bound version 3, with posting keys), added in the review before
// open-sourcing (2026-12-10). A handler drives random deposits, withdrawals, events signed by
// holders and by posting keys (sent at once or kept and sent later, including again), key
// changes and name transfers, and keeps its own books; the rules below must hold after any
// sequence of them.
import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {CAWDBPAnchorV4Bound} from "../../src/CAWDBPAnchorV4Bound.sol";

contract InvariantCAW is ERC20 {
    constructor() ERC20("Test CAW", "testCAW") {}

    function mint(address to, uint256 value) external {
        _mint(to, value);
    }
}

// Transfers count a revision, as CawNamesV2 does.
contract InvariantNames is ERC721 {
    mapping(uint256 => uint64) public transferRevision;

    constructor() ERC721("Invariant names", "INV") {}

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }

    function _update(address to, uint256 tokenId, address auth) internal override returns (address oldOwner) {
        oldOwner = super._update(to, tokenId, auth);
        if (oldOwner != address(0)) transferRevision[tokenId] += 1;
    }
}

contract BoundHandler is Test {
    CAWDBPAnchorV4Bound public immutable anchor;
    InvariantCAW public immutable caw;
    InvariantNames public immutable names;
    address public immutable validator;
    uint256 public constant VAL = 100;
    uint256 internal constant ONE = 1e18;

    uint256[] public people; // private keys of the people who hold and pass names around
    uint256[] public postingKeys; // private keys that holders may set as posting keys
    uint256[] public tokens; // names 1..4 (the validator's name VAL is apart)

    // The handler's own view of each posting key, kept the way the rules describe it.
    struct KeyView {
        bool set;
        uint64 revision;
        uint32 epoch;
        uint64 expiresAt;
        uint64 dailyCap;
        uint32 scope;
        uint64 day;
        uint64 spent;
    }

    mapping(uint256 tokenId => mapping(address key => KeyView)) internal views;
    mapping(uint256 tokenId => mapping(address key => bool)) internal revokedOneByOne;
    mapping(uint256 tokenId => uint32) internal epochs;

    CAWDBPAnchorV4Bound.SignedEvent[] internal kept; // signed events not sent yet (or sent already)
    mapping(bytes32 commitment => bool) internal anchoredOnce;

    uint256 public deposited;
    uint256 public withdrawn;
    uint256 public published;
    uint256 public calls;
    // Each must stay 0.
    uint256 public strangerWithdrawals; // someone who does not hold the name took its CAW
    uint256 public keyWithdrawals; // a posting key took CAW out
    uint256 public failedFullWithdrawals; // a holder could not take out everything
    uint256 public anchoredTwice; // the same signed event was paid for twice
    uint256 public keyMisuse; // a posting key's event was anchored when the rules say it must not be
    uint256 public overCap; // a posting key spent more than its daily cap
    uint256 public unexpectedSkips; // a holder's fresh, funded event was skipped
    uint256 public unexpectedKeySkips; // a live key's fresh, funded event within its cap was skipped

    constructor(CAWDBPAnchorV4Bound anchor_, InvariantCAW caw_, InvariantNames names_, address validator_) {
        anchor = anchor_;
        caw = caw_;
        names = names_;
        validator = validator_;
        for (uint256 i; i < 4; ++i) {
            people.push(0xA11CE + i);
            tokens.push(i + 1);
            names_.mint(vm.addr(0xA11CE + i), i + 1);
        }
        for (uint256 i; i < 8; ++i) {
            postingKeys.push(0x9000 + i);
        }
    }

    function tokenCount() external view returns (uint256) {
        return tokens.length;
    }

    function keptCount() external view returns (uint256) {
        return kept.length;
    }

    function _keyOfHolder(address who) internal view returns (uint256) {
        for (uint256 i; i < people.length; ++i) {
            if (vm.addr(people[i]) == who) return people[i];
        }
        revert("unknown holder");
    }

    function _fund(uint256 tokenId, uint256 amount) internal {
        address holder = names.ownerOf(tokenId);
        caw.mint(holder, amount);
        vm.startPrank(holder);
        caw.approve(address(anchor), amount);
        anchor.deposit(address(names), tokenId, amount);
        vm.stopPrank();
        deposited += amount;
    }

    // ----------------------------------------------------------------- money

    /// Anyone puts CAW into any name (or the validator's).
    function deposit(uint256 personSeed, uint256 nameSeed, uint256 amount) external {
        ++calls;
        address who = vm.addr(people[personSeed % people.length]);
        uint256 tokenId = nameSeed % 5 == 4 ? VAL : tokens[nameSeed % tokens.length];
        amount = bound(amount, 1, 200_000) * ONE + bound(amount, 0, 999);
        caw.mint(who, amount);
        vm.startPrank(who);
        caw.approve(address(anchor), amount);
        anchor.deposit(address(names), tokenId, amount);
        vm.stopPrank();
        deposited += amount;
    }

    /// The holder takes out part, all (withdraw) or everything with its fractions (withdrawAll).
    function withdraw(uint256 nameSeed, uint256 part) external {
        ++calls;
        uint256 tokenId = nameSeed % 5 == 4 ? VAL : tokens[nameSeed % tokens.length];
        address holder = names.ownerOf(tokenId);
        uint256 balance = anchor.balanceOf(address(names), tokenId);
        if (part % 5 == 0) {
            if (anchor.balanceRawOf(address(names), tokenId) == 0) return;
            uint256 before = caw.balanceOf(holder);
            vm.prank(holder);
            try anchor.withdrawAll(address(names), tokenId) returns (uint256 amount) {
                withdrawn += amount;
                if (caw.balanceOf(holder) - before != amount || amount != balance) ++failedFullWithdrawals;
            } catch {
                ++failedFullWithdrawals;
            }
            return;
        }
        if (balance == 0) return;
        bool all = part % 4 == 0;
        uint256 amount = all ? balance : bound(part, 1, balance);
        vm.prank(holder);
        try anchor.withdraw(address(names), tokenId, amount) {
            withdrawn += amount;
        } catch {
            if (all) ++failedFullWithdrawals;
        }
    }

    /// Someone who does not hold the name, or one of its posting keys, tries to take its CAW.
    function strangerWithdraw(uint256 whoSeed, uint256 nameSeed, bool useKey) external {
        ++calls;
        uint256 tokenId = tokens[nameSeed % tokens.length];
        address who = useKey
            ? vm.addr(postingKeys[whoSeed % postingKeys.length])
            : vm.addr(people[whoSeed % people.length]);
        if (names.ownerOf(tokenId) == who) return;
        uint256 balance = anchor.balanceOf(address(names), tokenId);
        if (balance == 0) return;
        vm.prank(who);
        try anchor.withdraw(address(names), tokenId, balance) {
            if (useKey) ++keyWithdrawals;
            else ++strangerWithdrawals;
            withdrawn += balance;
        } catch {}
        vm.prank(who);
        try anchor.withdrawAll(address(names), tokenId) returns (uint256 amount) {
            if (useKey) ++keyWithdrawals;
            else ++strangerWithdrawals;
            withdrawn += amount;
        } catch {}
    }

    // ------------------------------------------------------------ posting keys

    function setKey(uint256 nameSeed, uint256 keySeed, uint256 capSeed, uint32 scopeSeed, uint256 lifeSeed)
        external
    {
        ++calls;
        uint256 tokenId = tokens[nameSeed % tokens.length];
        address key = vm.addr(postingKeys[keySeed % postingKeys.length]);
        uint32 scope = scopeSeed & 0xBF;
        if (scope == 0 || scopeSeed % 2 == 0) scope = 0xBF;
        _setKey(tokenId, key, uint64(bound(capSeed, 1, 120_000)), scope, bound(lifeSeed, 1, 20 days));
    }

    function _setKey(uint256 tokenId, address key, uint64 cap, uint32 scope, uint256 life) internal {
        address holder = names.ownerOf(tokenId);
        uint64 expiresAt = uint64(block.timestamp + life);
        vm.prank(holder);
        try anchor.setDelegate(address(names), tokenId, key, expiresAt, cap, scope) {
            KeyView storage v = views[tokenId][key];
            if (revokedOneByOne[tokenId][key] || (v.set && v.epoch != epochs[tokenId])) ++keyMisuse;
            views[tokenId][key] = KeyView({
                set: true,
                revision: names.transferRevision(tokenId),
                epoch: epochs[tokenId],
                expiresAt: expiresAt,
                dailyCap: cap,
                scope: scope,
                day: 0,
                spent: 0
            });
        } catch {}
    }

    function revokeKey(uint256 nameSeed, uint256 keySeed) external {
        ++calls;
        if (keySeed % 4 != 0) return; // rarer than setting keys, so live keys are around
        uint256 tokenId = tokens[nameSeed % tokens.length];
        address key = vm.addr(postingKeys[keySeed % postingKeys.length]);
        vm.prank(names.ownerOf(tokenId));
        anchor.revokeDelegate(address(names), tokenId, key);
        revokedOneByOne[tokenId][key] = true;
        delete views[tokenId][key];
    }

    function revokeAllKeys(uint256 nameSeed) external {
        ++calls;
        if (nameSeed % 6 != 0) return;
        uint256 tokenId = tokens[nameSeed % tokens.length];
        vm.prank(names.ownerOf(tokenId));
        anchor.revokeAllDelegates(address(names), tokenId);
        epochs[tokenId] += 1;
    }

    // ------------------------------------------------------------------ events

    /// The next event of a name, signed by its holder or by one of the posting keys.
    function _sign(uint256 tokenId, uint256 signerKey, uint8 action, uint256 receiverSeed, uint64 tip)
        internal
        returns (CAWDBPAnchorV4Bound.SignedEvent memory x)
    {
        CAWDBPAnchorV4Bound.Auth memory a;
        a.chainId = block.chainid;
        a.nftContract = address(names);
        a.tokenId = tokenId;
        a.transferRevision = names.transferRevision(tokenId);
        a.ownershipBlock = uint64(block.number);
        a.owner = names.ownerOf(tokenId);
        a.sequence = anchor.nextCommitIndex(address(names), tokenId);
        a.previousEventDigest = anchor.lastCommitment(address(names), tokenId);
        a.nonce = keccak256(abi.encode(tokenId, a.sequence, signerKey, calls));
        a.issuedAt = uint64(block.timestamp);
        a.expiresAt = uint64(block.timestamp + 1 days);
        a.action = action;
        a.tip = tip;
        if (action == 1 || action == 3 || action == 4) {
            uint256 receiver = receiverSeed % 5 == 4 ? VAL : tokens[receiverSeed % tokens.length];
            if (action == 4 && receiver == tokenId) receiver = VAL;
            a.receiverContract = address(names);
            a.receiverTokenId = receiver;
        }
        a.validatorContract = address(names);
        a.validatorTokenId = VAL;
        x.envelope = abi.encode("event", tokenId, a.sequence, a.nonce);
        a.bodyDigest = keccak256(x.envelope);
        x.auth = a;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, anchor.eventDigest(a));
        x.signature = abi.encodePacked(r, s, v);
        (v, r, s) = vm.sign(signerKey, anchor.envelopeSealDigest(a, x.envelope));
        x.envelopeSeal = abi.encodePacked(r, s, v);
    }

    /// What the rules say about a posting key's event right now: it may be anchored only while
    /// the key is set, not revoked, under the name's current revision and epoch, before its
    /// expiry, with the action in its scope, and within today's cap.
    function _keyMayPost(uint256 tokenId, address key, uint8 action, uint256 spendWhole)
        internal
        view
        returns (bool)
    {
        KeyView storage v = views[tokenId][key];
        if (!v.set || revokedOneByOne[tokenId][key]) return false;
        if (v.revision != names.transferRevision(tokenId) || v.epoch != epochs[tokenId]) return false;
        if (block.timestamp > v.expiresAt || action >= 8 || ((v.scope >> action) & 1) == 0) return false;
        uint256 today = block.timestamp / 1 days;
        uint256 spent = v.day == today ? v.spent : 0;
        return spent + spendWhole <= v.dailyCap;
    }

    function _send(CAWDBPAnchorV4Bound.SignedEvent memory x) internal returns (uint8 reason) {
        CAWDBPAnchorV4Bound.SignedEvent[] memory batch = new CAWDBPAnchorV4Bound.SignedEvent[](1);
        batch[0] = x;
        address signer = ecrecover(
            anchor.eventDigest(x.auth),
            uint8(x.signature[64]),
            bytes32(_word(x.signature, 0)),
            bytes32(_word(x.signature, 32))
        );
        bool byKey = signer != x.auth.owner;
        (CAWDBPAnchorV4Bound.Price memory p,) = anchor.priceOf(x.auth.action, x.auth.tip);
        uint256 spendWhole = (p.cost + p.toValidator) / ONE;
        bool keyAllowed = byKey && _keyMayPost(x.auth.tokenId, signer, x.auth.action, spendWhole);
        bytes32 commitment = keccak256(x.envelope);
        vm.prank(validator);
        uint8[] memory reasons = anchor.publishEvents(address(names), VAL, batch);
        reason = reasons[0];
        if (reason != 0) return reason;
        ++published;
        if (anchoredOnce[commitment]) ++anchoredTwice;
        anchoredOnce[commitment] = true;
        if (byKey) {
            if (!keyAllowed) ++keyMisuse;
            KeyView storage v = views[x.auth.tokenId][signer];
            uint64 today = uint64(block.timestamp / 1 days);
            uint256 spent = v.day == today ? v.spent : 0;
            v.day = today;
            v.spent = uint64(spent + spendWhole);
            if (v.spent > v.dailyCap) ++overCap;
        }
    }

    function _word(bytes memory b, uint256 at) internal pure returns (uint256 w) {
        assembly {
            w := mload(add(add(b, 32), at))
        }
    }

    /// A holder (or a posting key) signs the name's next event; it is sent now or kept for later.
    function publish(
        uint256 nameSeed,
        uint8 actionSeed,
        uint256 receiverSeed,
        uint64 tip,
        uint256 signerSeed,
        bool keep
    ) external {
        ++calls;
        _publish(nameSeed, actionSeed, receiverSeed, tip, signerSeed % 3 == 0, signerSeed, keep);
    }

    /// The same with a posting key, funded and (when the rules allow) set first: the key paths
    /// get as many calls as the rest.
    function publishByKey(
        uint256 nameSeed,
        uint8 actionSeed,
        uint256 receiverSeed,
        uint64 tip,
        uint256 keySeed,
        bool keep
    ) external {
        ++calls;
        _publish((nameSeed % 1000) * 3 + 1, actionSeed, receiverSeed, tip, false, (keySeed % 1000) * 4, keep);
    }

    function _publish(
        uint256 nameSeed,
        uint8 actionSeed,
        uint256 receiverSeed,
        uint64 tip,
        bool byHolder,
        uint256 signerSeed,
        bool keep
    ) internal {
        uint256 tokenId = tokens[nameSeed % tokens.length];
        uint8[6] memory kinds = [0, 1, 2, 3, 4, 7];
        uint8 action = kinds[actionSeed % 6];
        tip = uint64(bound(tip, 0, 5_000));
        if (nameSeed % 3 != 0 && anchor.balanceOf(address(names), tokenId) < 60_000 * ONE) {
            _fund(tokenId, 100_000 * ONE);
        }
        uint256 signerKey =
            byHolder ? _keyOfHolder(names.ownerOf(tokenId)) : postingKeys[signerSeed % postingKeys.length];
        // Usually set the key first (when the rules allow), so that most key events have a live key.
        if (!byHolder && signerSeed % 4 != 1 && !views[tokenId][vm.addr(signerKey)].set) {
            _setKey(tokenId, vm.addr(signerKey), uint64(bound(receiverSeed, 1_000, 200_000)), 0xBF, 10 days);
        }
        CAWDBPAnchorV4Bound.SignedEvent memory x = _sign(tokenId, signerKey, action, receiverSeed, tip);
        if (keep) {
            kept.push(x);
            return;
        }
        (CAWDBPAnchorV4Bound.Price memory p,) = anchor.priceOf(action, tip);
        bool funded = anchor.balanceOf(address(names), tokenId) >= p.cost + p.toValidator;
        bool keyMay =
            !byHolder && _keyMayPost(tokenId, vm.addr(signerKey), action, (p.cost + p.toValidator) / ONE);
        uint8 reason = _send(x);
        // A holder's own fresh event, paid for, must go through; so must a live key's within its cap.
        if (byHolder && funded && reason != 0) ++unexpectedSkips;
        if (keyMay && funded && reason != 0) ++unexpectedKeySkips;
    }

    /// A kept event is sent later: after keys changed, the name moved, time passed, or again.
    function sendKept(uint256 seed) external {
        ++calls;
        if (kept.length == 0) return;
        _send(kept[seed % kept.length]);
    }

    // ------------------------------------------------------------------ the rest

    /// A name changes hands; its CAW (and nothing of its keys) goes with it.
    function transferName(uint256 nameSeed, uint256 personSeed) external {
        ++calls;
        uint256 tokenId = tokens[nameSeed % tokens.length];
        address holder = names.ownerOf(tokenId);
        address to = vm.addr(people[personSeed % people.length]);
        if (to == holder) return;
        vm.prank(holder);
        names.transferFrom(holder, to, tokenId);
    }

    function wait(uint256 seconds_) external {
        ++calls;
        vm.warp(block.timestamp + bound(seconds_, 1, 2 days));
        vm.roll(block.number + 1);
    }
}

/// Rules Anchor V4 Bound must keep, whatever is done in whatever order.
contract BoundInvariantTest is StdInvariant, Test {
    InvariantCAW internal caw;
    InvariantNames internal names;
    CAWDBPAnchorV4Bound internal anchor;
    BoundHandler internal handler;
    address internal validator = makeAddr("validator");

    function setUp() public {
        vm.warp(1_800_000_000);
        caw = new InvariantCAW();
        names = new InvariantNames();
        address[] memory collections = new address[](1);
        collections[0] = address(names);
        anchor = new CAWDBPAnchorV4Bound(caw, collections);
        handler = new BoundHandler(anchor, caw, names, validator);
        names.mint(validator, handler.VAL());
        targetContract(address(handler));
    }

    function _names() internal view returns (uint256[] memory list) {
        uint256 count = handler.tokenCount();
        list = new uint256[](count + 1);
        for (uint256 i; i < count; ++i) {
            list[i] = handler.tokens(i);
        }
        list[count] = handler.VAL();
    }

    /// The CAW in the contract is exactly what went in minus what went out; totalCaw says the same.
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 200
    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: ci.invariant.runs = 256
    /// forge-config: ci.invariant.depth = 200
    /// forge-config: ci.invariant.fail-on-revert = true
    function invariant_tokensMatchTheBooks() public view {
        uint256 held = caw.balanceOf(address(anchor));
        assertEq(held, handler.deposited() - handler.withdrawn(), "CAW in the contract");
        assertEq(anchor.totalCaw(), held, "totalCaw");
    }

    /// All names together never hold more than the contract has, and less only by rounding dust.
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 200
    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: ci.invariant.runs = 256
    /// forge-config: ci.invariant.depth = 200
    /// forge-config: ci.invariant.fail-on-revert = true
    function invariant_namesHoldWhatTheContractHolds() public view {
        uint256[] memory list = _names();
        uint256 sum;
        uint256 rawSum;
        for (uint256 i; i < list.length; ++i) {
            sum += anchor.balanceOf(address(names), list[i]);
            rawSum += anchor.balanceRawOf(address(names), list[i]);
        }
        uint256 held = caw.balanceOf(address(anchor));
        assertLe(sum, held, "sum of name balances");
        // Whole-wei views round down: less than one wei per name.
        assertLe(held - sum, list.length, "rounding left more than one wei per name");
        assertEq(rawSum, held * anchor.BALANCE_SCALE(), "raw entitlements");
    }

    /// Only a name's holder can take its CAW out (never a stranger, never a posting key), and a
    /// holder can always take out all of it.
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 200
    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: ci.invariant.runs = 256
    /// forge-config: ci.invariant.depth = 200
    /// forge-config: ci.invariant.fail-on-revert = true
    function invariant_onlyHoldersWithdrawAndAlwaysCan() public view {
        assertEq(handler.strangerWithdrawals(), 0, "withdrawn by someone else");
        assertEq(handler.keyWithdrawals(), 0, "withdrawn by a posting key");
        assertEq(handler.failedFullWithdrawals(), 0, "a holder could not take out everything");
    }

    /// A signed event is paid for at most once; a posting key's event is anchored only while the
    /// key is live (set, not revoked, same revision and epoch, not expired, in scope) and within
    /// its daily cap; a fresh, funded event of the holder (or of a live key within its cap) is
    /// never skipped.
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 200
    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: ci.invariant.runs = 256
    /// forge-config: ci.invariant.depth = 200
    /// forge-config: ci.invariant.fail-on-revert = true
    function invariant_eventsFollowTheRules() public view {
        assertEq(handler.anchoredTwice(), 0, "an event was paid for twice");
        assertEq(handler.keyMisuse(), 0, "a posting key's event got through against the rules");
        assertEq(handler.overCap(), 0, "a posting key went over its daily cap");
        assertEq(handler.unexpectedSkips(), 0, "a holder's funded event was skipped");
        assertEq(handler.unexpectedKeySkips(), 0, "a live key's funded event within its cap was skipped");
    }

    /// When every holder takes everything out, nothing worth having is left behind.
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 200
    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: ci.invariant.runs = 256
    /// forge-config: ci.invariant.depth = 200
    /// forge-config: ci.invariant.fail-on-revert = true
    function invariant_everythingCanBeTakenOut() public {
        uint256 snapshot = vm.snapshotState();
        uint256[] memory list = _names();
        for (uint256 i; i < list.length; ++i) {
            if (anchor.balanceRawOf(address(names), list[i]) == 0) continue;
            vm.prank(names.ownerOf(list[i]));
            anchor.withdrawAll(address(names), list[i]);
        }
        assertEq(anchor.totalCaw(), caw.balanceOf(address(anchor)), "totalCaw after everyone left");
        // The last holder takes the exact remaining custody, so nothing is stranded.
        assertEq(caw.balanceOf(address(anchor)), 0, "left behind after everyone took everything");
        vm.revertToState(snapshot);
    }
}
