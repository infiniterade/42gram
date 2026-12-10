// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

// Posting keys (bound version 3, docs/DELEGATION.md): a name's holder lets another key sign the
// name's events, within a scope, a daily cap and an expiry. The key can never withdraw, move the
// name or set keys, and it stops when revoked, when all keys are revoked, when the name moves and
// when it expires (checked at publish time).
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {CAWDBPAnchorV4Bound} from "../../src/CAWDBPAnchorV4Bound.sol";

interface DelegationVm {
    function addr(uint256 privateKey) external returns (address);
    function sign(uint256 privateKey, bytes32 digest) external returns (uint8 v, bytes32 r, bytes32 s);
    function prank(address sender) external;
    function warp(uint256 newTimestamp) external;
}

contract DelegationCAW is ERC20 {
    constructor() ERC20("Test CAW", "testCAW") {}

    function mint(address to, uint256 value) external {
        _mint(to, value);
    }
}

// A mock of the names contract: transfers count a revision, as CawNamesV2 does.
contract DelegationNames is ERC721 {
    mapping(uint256 => uint64) public transferRevision;

    constructor() ERC721("Trial names", "TEST") {}

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }

    function _update(address to, uint256 tokenId, address auth) internal override returns (address oldOwner) {
        oldOwner = super._update(to, tokenId, auth);
        if (oldOwner != address(0)) transferRevision[tokenId] += 1;
    }
}

// A contract wallet holding a name: it cannot sign events, but it can set a posting key.
contract WalletHolder {
    function setKey(CAWDBPAnchorV4Bound anchor, address collection, uint256 id, address key) external {
        anchor.setDelegate(collection, id, key, uint64(block.timestamp + 30 days), 100_000, 0xBF);
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }
}

contract BoundDelegationTest {
    DelegationVm private constant vm = DelegationVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant KEY_A = 0xA11CE; // holder of name 1
    uint256 private constant KEY_B = 0xB0B; // holder of name 2, the validator
    uint256 private constant KEY_P = 0x9057; // a posting key for name 1
    uint256 private constant KEY_X = 0xBAD; // never set as a key
    uint256 private constant KEY_Q = 0x9058; // a second posting key for name 1 (a new phone)
    uint32 private constant ALL = 0xBF; // every action kind a key may have
    uint32 private constant POSTS_ONLY = 1; // bit 0: ACTION_CAW
    address private a;
    address private b;
    address private p;
    DelegationCAW private token;
    DelegationNames private names;
    CAWDBPAnchorV4Bound private anchor;

    function setUp() public {
        vm.warp(1_800_000_000);
        a = vm.addr(KEY_A);
        b = vm.addr(KEY_B);
        p = vm.addr(KEY_P);
        token = new DelegationCAW();
        names = new DelegationNames();
        names.mint(a, 1);
        names.mint(b, 2);
        address[] memory collections = new address[](1);
        collections[0] = address(names);
        anchor = new CAWDBPAnchorV4Bound(token, collections);
        token.mint(a, 1_000_000 ether);
        token.mint(b, 1_000_000 ether);
        vm.prank(a);
        token.approve(address(anchor), 1_000_000 ether);
        vm.prank(b);
        token.approve(address(anchor), 1_000_000 ether);
        vm.prank(a);
        anchor.deposit(address(names), 1, 1_000_000 ether);
        vm.prank(b);
        anchor.deposit(address(names), 2, 1_000_000 ether);
    }

    // ---------------------------------------------------------------- helpers

    function sign(uint256 key, bytes32 digest) private returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    /// An event of name 1 (holder a) at the given place in its order, signed (and sealed) by `signer`.
    function eventAt(uint256 signer, uint8 action, bytes memory envelope, uint64 sequence, bytes32 previous)
        private
        returns (CAWDBPAnchorV4Bound.SignedEvent memory x)
    {
        x.auth.chainId = block.chainid;
        x.auth.nftContract = address(names);
        x.auth.tokenId = 1;
        x.auth.transferRevision = names.transferRevision(1);
        x.auth.owner = names.ownerOf(1);
        x.auth.sequence = sequence;
        x.auth.previousEventDigest = previous;
        x.auth.expiresAt = uint64(block.timestamp + 1 days);
        x.auth.issuedAt = uint64(block.timestamp);
        x.auth.bodyDigest = keccak256(envelope);
        x.auth.action = action;
        if (
            action == anchor.ACTION_LIKE() || action == anchor.ACTION_RECAW()
                || action == anchor.ACTION_FOLLOW()
        ) {
            x.auth.receiverContract = address(names);
            x.auth.receiverTokenId = 2;
        }
        x.auth.validatorContract = address(names);
        x.auth.validatorTokenId = 2;
        x.signature = sign(signer, anchor.eventDigest(x.auth));
        x.envelope = envelope;
        x.envelopeSeal = sign(signer, anchor.envelopeSealDigest(x.auth, x.envelope));
    }

    /// The next event of name 1, signed by `signer`.
    function next(uint256 signer, uint8 action, bytes memory envelope)
        private
        returns (CAWDBPAnchorV4Bound.SignedEvent memory)
    {
        return eventAt(
            signer,
            action,
            envelope,
            anchor.nextCommitIndex(address(names), 1),
            anchor.lastCommitment(address(names), 1)
        );
    }

    function send(CAWDBPAnchorV4Bound.SignedEvent memory x) private returns (uint8) {
        CAWDBPAnchorV4Bound.SignedEvent[] memory batch = new CAWDBPAnchorV4Bound.SignedEvent[](1);
        batch[0] = x;
        vm.prank(b);
        return anchor.publishEvents(address(names), 2, batch)[0];
    }

    function permit(uint64 cap, uint32 scope) private {
        vm.prank(a);
        anchor.setDelegate(address(names), 1, p, uint64(block.timestamp + 30 days), cap, scope);
    }

    function spentToday() private view returns (uint64 spent) {
        (,,,,, uint64 day, uint64 counted) = anchor.delegationOf(address(names), 1, p);
        spent = day == block.timestamp / 1 days ? counted : 0;
    }

    function revertsWith(bool ok, bytes memory reason, bytes4 selector) private pure returns (bool) {
        return !ok && reason.length >= 4 && bytes4(reason) == selector;
    }

    // ----------------------------------------------------------------- tests

    function testVersionAndConstants() public view {
        require(anchor.BOUND_VERSION() == 3, "bound version");
        require(anchor.SKIP_DELEGATE() == 16 && anchor.SKIP_DELEGATE_LIMIT() == 17, "skip reasons");
        require(anchor.MAX_DELEGATION() == 365 days, "max delegation");
        require(anchor.DELEGATE_ACTION_BITS() == 0xBF, "action bits");
    }

    function testKeyPostsAndCountsItsDay() public {
        permit(100_000, ALL);
        uint256 before = anchor.balanceOf(address(names), 1);
        require(send(next(KEY_P, anchor.ACTION_CAW(), hex"01")) == 0, "key post rejected");
        require(anchor.nextCommitIndex(address(names), 1) == 1, "sequence not advanced");
        require(anchor.lastCommitment(address(names), 1) == keccak256(hex"01"), "wrong commitment");
        require(
            anchor.balanceOf(address(names), 1) == before - 5_000 ether, "post cost not taken from the name"
        );
        require(spentToday() == 5_000, "day count");
        // A like: 2,000 more.
        require(send(next(KEY_P, anchor.ACTION_LIKE(), hex"02")) == 0, "key like rejected");
        require(spentToday() == 7_000, "day count after like");
    }

    function testHolderStillSignsAndIsNotCounted() public {
        permit(100_000, ALL);
        require(send(next(KEY_A, anchor.ACTION_CAW(), hex"01")) == 0, "holder post rejected");
        require(spentToday() == 0, "holder's event counted against the key");
    }

    function testKeyCannotWithdrawMoveOrSetKeys() public {
        permit(100_000, ALL);
        vm.prank(p);
        (bool ok, bytes memory reason) =
            address(anchor).call(abi.encodeCall(anchor.withdraw, (address(names), 1, 1 ether)));
        require(revertsWith(ok, reason, CAWDBPAnchorV4Bound.NotOwner.selector), "key withdrew");
        vm.prank(p);
        (ok, reason) = address(anchor).call(abi.encodeCall(anchor.withdrawAll, (address(names), 1)));
        require(revertsWith(ok, reason, CAWDBPAnchorV4Bound.NotOwner.selector), "key withdrew all");
        vm.prank(p);
        (ok,) = address(names).call(abi.encodeWithSignature("transferFrom(address,address,uint256)", a, p, 1));
        require(!ok, "key moved the name");
        address stranger = vm.addr(KEY_X);
        bytes memory setCall = abi.encodeCall(
            anchor.setDelegate, (address(names), 1, stranger, uint64(block.timestamp + 1 days), 1, ALL)
        );
        vm.prank(p);
        (ok, reason) = address(anchor).call(setCall);
        require(revertsWith(ok, reason, CAWDBPAnchorV4Bound.NotOwner.selector), "key set a key");
        vm.prank(p);
        (ok, reason) = address(anchor).call(abi.encodeCall(anchor.revokeAllDelegates, (address(names), 1)));
        require(revertsWith(ok, reason, CAWDBPAnchorV4Bound.NotOwner.selector), "key revoked keys");
    }

    function testUnsetKeyIsASignatureSkip() public {
        permit(100_000, ALL);
        uint256 before = anchor.balanceOf(address(names), 1);
        require(
            send(next(KEY_X, anchor.ACTION_CAW(), hex"01")) == anchor.SKIP_SIGNATURE(), "stranger accepted"
        );
        require(anchor.nextCommitIndex(address(names), 1) == 0, "sequence changed");
        require(anchor.balanceOf(address(names), 1) == before, "name charged");
    }

    function testKeyOfOneNameCannotSignForAnother() public {
        permit(100_000, ALL);
        CAWDBPAnchorV4Bound.SignedEvent memory x = next(KEY_P, anchor.ACTION_CAW(), hex"01");
        // The same key, for b's name 2.
        x.auth.tokenId = 2;
        x.auth.owner = b;
        x.auth.sequence = 0;
        x.auth.previousEventDigest = bytes32(0);
        x.signature = sign(KEY_P, anchor.eventDigest(x.auth));
        x.envelopeSeal = sign(KEY_P, anchor.envelopeSealDigest(x.auth, x.envelope));
        require(send(x) == anchor.SKIP_SIGNATURE(), "key signed for another name");
        require(anchor.nextCommitIndex(address(names), 2) == 0, "sequence changed");
    }

    function testSealMustBeTheSameSigner() public {
        permit(100_000, ALL);
        CAWDBPAnchorV4Bound.SignedEvent memory x = next(KEY_P, anchor.ACTION_CAW(), hex"01");
        x.envelopeSeal = sign(KEY_A, anchor.envelopeSealDigest(x.auth, x.envelope));
        require(send(x) == anchor.SKIP_ENVELOPE_SEAL(), "seal of another signer accepted");
    }

    function testScope() public {
        permit(100_000, POSTS_ONLY);
        uint256 before = anchor.balanceOf(address(names), 1);
        require(
            send(next(KEY_P, anchor.ACTION_LIKE(), hex"01")) == anchor.SKIP_DELEGATE(), "like outside scope"
        );
        require(
            send(next(KEY_P, anchor.ACTION_FOLLOW(), hex"02")) == anchor.SKIP_DELEGATE(),
            "follow outside scope"
        );
        require(
            send(next(KEY_P, anchor.ACTION_OTHER(), hex"03")) == anchor.SKIP_DELEGATE(), "other outside scope"
        );
        require(anchor.nextCommitIndex(address(names), 1) == 0, "sequence changed");
        require(anchor.balanceOf(address(names), 1) == before, "name charged");
        require(send(next(KEY_P, anchor.ACTION_CAW(), hex"04")) == 0, "post in scope rejected");
    }

    function testDailyCap() public {
        permit(12_000, ALL); // two posts of 5,000, not three
        require(send(next(KEY_P, anchor.ACTION_CAW(), hex"01")) == 0, "1st");
        require(send(next(KEY_P, anchor.ACTION_CAW(), hex"02")) == 0, "2nd");
        uint256 before = anchor.balanceOf(address(names), 1);
        require(
            send(next(KEY_P, anchor.ACTION_CAW(), hex"03")) == anchor.SKIP_DELEGATE_LIMIT(), "over the cap"
        );
        require(anchor.balanceOf(address(names), 1) == before, "charged over the cap");
        require(anchor.nextCommitIndex(address(names), 1) == 2, "sequence changed over the cap");
        // The holder is not capped.
        require(send(next(KEY_A, anchor.ACTION_CAW(), hex"04")) == 0, "holder capped");
        // A new UTC day.
        vm.warp(block.timestamp + 1 days);
        require(send(next(KEY_P, anchor.ACTION_CAW(), hex"05")) == 0, "next day");
        require(spentToday() == 5_000, "day count not restarted");
    }

    function testDailyCapInsideOneBatch() public {
        permit(7_000, ALL); // one post, not two
        CAWDBPAnchorV4Bound.SignedEvent[] memory batch = new CAWDBPAnchorV4Bound.SignedEvent[](2);
        batch[0] = eventAt(KEY_P, anchor.ACTION_CAW(), hex"01", 0, bytes32(0));
        batch[1] = eventAt(KEY_P, anchor.ACTION_CAW(), hex"02", 1, keccak256(hex"01"));
        vm.prank(b);
        uint8[] memory reasons = anchor.publishEvents(address(names), 2, batch);
        require(reasons[0] == 0, "first of the batch");
        require(reasons[1] == anchor.SKIP_DELEGATE_LIMIT(), "second of the batch passed the cap");
    }

    function testTipCountsTowardTheCap() public {
        permit(5_500, ALL);
        CAWDBPAnchorV4Bound.SignedEvent memory x = next(KEY_P, anchor.ACTION_CAW(), hex"01");
        x.auth.tip = 1_000; // 5,000 + 1,000 > 5,500
        x.signature = sign(KEY_P, anchor.eventDigest(x.auth));
        x.envelopeSeal = sign(KEY_P, anchor.envelopeSealDigest(x.auth, x.envelope));
        require(send(x) == anchor.SKIP_DELEGATE_LIMIT(), "tip not counted");
        x.auth.tip = 500;
        x.signature = sign(KEY_P, anchor.eventDigest(x.auth));
        x.envelopeSeal = sign(KEY_P, anchor.envelopeSealDigest(x.auth, x.envelope));
        require(send(x) == 0, "within the cap with its tip");
        require(spentToday() == 5_500, "day count with tip");
    }

    function testRevokeStopsEventsSignedBefore() public {
        permit(100_000, ALL);
        CAWDBPAnchorV4Bound.SignedEvent memory x = next(KEY_P, anchor.ACTION_CAW(), hex"01");
        vm.prank(a);
        anchor.revokeDelegate(address(names), 1, p);
        require(send(x) == anchor.SKIP_SIGNATURE(), "revoked key accepted");
        require(anchor.nextCommitIndex(address(names), 1) == 0, "sequence changed");
    }

    function testRevokeAllStopsEveryKey() public {
        permit(100_000, ALL);
        CAWDBPAnchorV4Bound.SignedEvent memory x = next(KEY_P, anchor.ACTION_CAW(), hex"01");
        vm.prank(a);
        anchor.revokeAllDelegates(address(names), 1);
        require(anchor.delegateEpoch(address(names), 1) == 1, "epoch");
        require(send(x) == anchor.SKIP_DELEGATE(), "key after revoke-all accepted");
        // The same key cannot be set again (review 2026-12-07, L-2); a new key can.
        vm.prank(a);
        (bool ok, bytes memory reason) = address(anchor)
            .call(
                abi.encodeCall(
                    anchor.setDelegate,
                    (address(names), 1, p, uint64(block.timestamp + 30 days), 100_000, ALL)
                )
            );
        require(revertsWith(ok, reason, CAWDBPAnchorV4Bound.KeyWasRevoked.selector), "revoked key set again");
        require(send(x) == anchor.SKIP_DELEGATE(), "revoked key's event came back");
        address q = vm.addr(KEY_Q);
        vm.prank(a);
        anchor.setDelegate(address(names), 1, q, uint64(block.timestamp + 30 days), 100_000, ALL);
        require(send(next(KEY_Q, anchor.ACTION_CAW(), hex"02")) == 0, "new key after revoke-all rejected");
    }

    // Review 2026-12-07 (MT), L-2: setting a revoked key again used to make the events it signed
    // before the revoke valid again within their window. Now a revoked key is never set again.
    function testRevokedKeyCannotBeSetAgain() public {
        permit(100_000, ALL);
        CAWDBPAnchorV4Bound.SignedEvent memory x = next(KEY_P, anchor.ACTION_CAW(), hex"01");
        vm.prank(a);
        anchor.revokeDelegate(address(names), 1, p);
        require(anchor.keyRevoked(address(names), 1, p), "not marked");
        vm.prank(a);
        (bool ok, bytes memory reason) = address(anchor)
            .call(
                abi.encodeCall(
                    anchor.setDelegate,
                    (address(names), 1, p, uint64(block.timestamp + 30 days), 100_000, ALL)
                )
            );
        require(revertsWith(ok, reason, CAWDBPAnchorV4Bound.KeyWasRevoked.selector), "revoked key set again");
        // Later in the event's window, it is still refused, and the name's order did not move.
        vm.warp(block.timestamp + 12 hours);
        require(send(x) == anchor.SKIP_SIGNATURE(), "revoked key's event came back");
        require(anchor.nextCommitIndex(address(names), 1) == 0, "sequence changed");
        // A new key for the same name works.
        address q = vm.addr(KEY_Q);
        vm.prank(a);
        anchor.setDelegate(address(names), 1, q, uint64(block.timestamp + 30 days), 100_000, ALL);
        require(send(next(KEY_Q, anchor.ACTION_CAW(), hex"02")) == 0, "new key rejected");
    }

    // Random steps (other keys set, revoke-all, transfers away and back, time) after a revoke: the
    // revoked key is never set again, and the event it signed before the revoke is never anchored.
    function testFuzzRevokedKeyNeverComesBack(uint256 seed, bool all) public {
        permit(100_000, ALL);
        CAWDBPAnchorV4Bound.SignedEvent memory x = next(KEY_P, anchor.ACTION_CAW(), hex"01");
        vm.prank(a);
        if (all) anchor.revokeAllDelegates(address(names), 1);
        else anchor.revokeDelegate(address(names), 1, p);
        address q = vm.addr(KEY_Q);
        for (uint256 i = 0; i < 8; i++) {
            uint256 step = uint256(keccak256(abi.encode(seed, i))) % 5;
            address holder = names.ownerOf(1);
            if (step == 0) {
                vm.prank(holder);
                try anchor.setDelegate(
                    address(names), 1, q, uint64(block.timestamp + 30 days), 100_000, ALL
                ) {}
                    catch {}
            } else if (step == 1) {
                vm.prank(holder);
                anchor.revokeAllDelegates(address(names), 1);
            } else if (step == 2) {
                vm.prank(holder);
                names.transferFrom(holder, holder == a ? b : a, 1);
            } else if (step == 3) {
                vm.warp(block.timestamp + 6 hours);
            } else {
                vm.prank(holder);
                (bool ok,) = address(anchor)
                    .call(
                        abi.encodeCall(
                            anchor.setDelegate,
                            (address(names), 1, p, uint64(block.timestamp + 30 days), 100_000, ALL)
                        )
                    );
                require(!ok, "revoked key set again");
            }
            if (block.timestamp <= x.auth.expiresAt && names.ownerOf(1) == a) {
                require(anchor.checkEvent(x) != 0, "revoked key's event came back");
            }
        }
        vm.prank(names.ownerOf(1));
        (bool ok2,) = address(anchor)
            .call(
                abi.encodeCall(
                    anchor.setDelegate,
                    (address(names), 1, p, uint64(block.timestamp + 30 days), 100_000, ALL)
                )
            );
        require(!ok2, "revoked key set again at the end");
    }

    // A key that is still set (or only expired) can be set again: to change its cap, scope or
    // expiry. Only a revoke is final.
    function testLiveOrExpiredKeyCanBeSetAgain() public {
        permit(5_000, ALL);
        require(send(next(KEY_P, anchor.ACTION_CAW(), hex"01")) == 0, "post");
        permit(100_000, POSTS_ONLY);
        (,, uint64 cap,,,,) = anchor.delegationOf(address(names), 1, p);
        require(cap == 100_000, "not replaced");
        vm.warp(block.timestamp + 30 days + 1);
        require(
            send(next(KEY_P, anchor.ACTION_CAW(), hex"02")) == anchor.SKIP_DELEGATE(), "expired key accepted"
        );
        permit(100_000, ALL);
        require(send(next(KEY_P, anchor.ACTION_CAW(), hex"03")) == 0, "renewed key rejected");
    }

    // Only the holder marks a key revoked, and the mark stays with the name: after a transfer, the
    // new holder cannot set a key the old holder revoked (it can set any other key).
    function testRevokedMarkStaysWithTheName() public {
        vm.prank(b);
        (bool ok, bytes memory reason) =
            address(anchor).call(abi.encodeCall(anchor.revokeDelegate, (address(names), 1, p)));
        require(revertsWith(ok, reason, CAWDBPAnchorV4Bound.NotOwner.selector), "non-holder revoked a key");
        require(!anchor.keyRevoked(address(names), 1, p), "marked by a non-holder");
        permit(100_000, ALL);
        vm.prank(a);
        anchor.revokeDelegate(address(names), 1, p);
        vm.prank(a);
        names.transferFrom(a, b, 1);
        vm.prank(b);
        (ok, reason) = address(anchor)
            .call(
                abi.encodeCall(
                    anchor.setDelegate,
                    (address(names), 1, p, uint64(block.timestamp + 30 days), 100_000, ALL)
                )
            );
        require(
            revertsWith(ok, reason, CAWDBPAnchorV4Bound.KeyWasRevoked.selector),
            "revoked key set by new holder"
        );
        address q = vm.addr(KEY_Q);
        vm.prank(b);
        anchor.setDelegate(address(names), 1, q, uint64(block.timestamp + 30 days), 100_000, ALL);
    }

    function testMovingTheNameStopsItsKeys() public {
        permit(100_000, ALL);
        vm.prank(a);
        names.transferFrom(a, b, 1);
        vm.prank(b);
        names.transferFrom(b, a, 1);
        // An event for the current revision, by the old key.
        require(
            send(next(KEY_P, anchor.ACTION_CAW(), hex"01")) == anchor.SKIP_DELEGATE(),
            "key outlived a transfer"
        );
        require(send(next(KEY_A, anchor.ACTION_CAW(), hex"02")) == 0, "holder after transfer rejected");
    }

    function testNewHolderIsNotBoundByOldKeys() public {
        permit(100_000, ALL);
        vm.prank(a);
        names.transferFrom(a, b, 1);
        // b holds name 1 now; the key a set signs as if for b.
        require(
            send(next(KEY_P, anchor.ACTION_CAW(), hex"01")) == anchor.SKIP_DELEGATE(),
            "old key posted for the new holder"
        );
    }

    function testExpiry() public {
        permit(100_000, ALL); // 30 days
        vm.warp(block.timestamp + 30 days + 1);
        require(
            send(next(KEY_P, anchor.ACTION_CAW(), hex"01")) == anchor.SKIP_DELEGATE(), "expired key accepted"
        );
    }

    function testCheckEventMatchesPublish() public {
        permit(5_000, POSTS_ONLY);
        CAWDBPAnchorV4Bound.SignedEvent memory like = next(KEY_P, anchor.ACTION_LIKE(), hex"01");
        require(anchor.checkEvent(like) == anchor.SKIP_DELEGATE(), "checkEvent scope");
        CAWDBPAnchorV4Bound.SignedEvent memory post = next(KEY_P, anchor.ACTION_CAW(), hex"02");
        require(anchor.checkEvent(post) == 0, "checkEvent ok");
        require(send(post) == 0, "post");
        CAWDBPAnchorV4Bound.SignedEvent memory again = next(KEY_P, anchor.ACTION_CAW(), hex"03");
        require(anchor.checkEvent(again) == anchor.SKIP_DELEGATE_LIMIT(), "checkEvent cap");
    }

    function testSetDelegateChecks() public {
        uint64 soon = uint64(block.timestamp + 1 days);
        bytes memory call;
        bool ok;
        bytes memory reason;
        // Only the holder.
        vm.prank(b);
        (ok, reason) =
            address(anchor).call(abi.encodeCall(anchor.setDelegate, (address(names), 1, p, soon, 1, ALL)));
        require(revertsWith(ok, reason, CAWDBPAnchorV4Bound.NotOwner.selector), "not holder");
        // Not the zero key, not the holder itself.
        call = abi.encodeCall(anchor.setDelegate, (address(names), 1, address(0), soon, 1, ALL));
        vm.prank(a);
        (ok, reason) = address(anchor).call(call);
        require(revertsWith(ok, reason, CAWDBPAnchorV4Bound.InvalidDelegate.selector), "zero key");
        call = abi.encodeCall(anchor.setDelegate, (address(names), 1, a, soon, 1, ALL));
        vm.prank(a);
        (ok, reason) = address(anchor).call(call);
        require(revertsWith(ok, reason, CAWDBPAnchorV4Bound.InvalidDelegate.selector), "holder as key");
        // Expiry in the future, at most 365 days.
        call = abi.encodeCall(anchor.setDelegate, (address(names), 1, p, uint64(block.timestamp), 1, ALL));
        vm.prank(a);
        (ok, reason) = address(anchor).call(call);
        require(revertsWith(ok, reason, CAWDBPAnchorV4Bound.InvalidDelegation.selector), "expiry now");
        call = abi.encodeCall(
            anchor.setDelegate, (address(names), 1, p, uint64(block.timestamp + 365 days + 1), 1, ALL)
        );
        vm.prank(a);
        (ok, reason) = address(anchor).call(call);
        require(revertsWith(ok, reason, CAWDBPAnchorV4Bound.InvalidDelegation.selector), "expiry too far");
        // A cap and at least one action kind it may use; not kind 6 (no such event).
        call = abi.encodeCall(anchor.setDelegate, (address(names), 1, p, soon, 0, ALL));
        vm.prank(a);
        (ok, reason) = address(anchor).call(call);
        require(revertsWith(ok, reason, CAWDBPAnchorV4Bound.InvalidDelegation.selector), "zero cap");
        call = abi.encodeCall(anchor.setDelegate, (address(names), 1, p, soon, 1, 0x100));
        vm.prank(a);
        (ok, reason) = address(anchor).call(call);
        require(revertsWith(ok, reason, CAWDBPAnchorV4Bound.InvalidDelegation.selector), "no action kind");
        call = abi.encodeCall(anchor.setDelegate, (address(names), 1, p, soon, 1, 0x41));
        vm.prank(a);
        (ok, reason) = address(anchor).call(call);
        require(revertsWith(ok, reason, CAWDBPAnchorV4Bound.InvalidDelegation.selector), "kind 6");
        // Bits 8-31 (read by the indexer) may be set with action kinds.
        vm.prank(a);
        anchor.setDelegate(address(names), 1, p, uint64(block.timestamp + 365 days), 1, 0x0F00 | ALL);
        (uint64 revision, uint64 expiresAt, uint64 cap, uint32 epoch, uint32 scope,,) =
            anchor.delegationOf(address(names), 1, p);
        require(revision == 0 && expiresAt == block.timestamp + 365 days && cap == 1 && epoch == 0, "stored");
        require(scope == (0x0F00 | ALL), "scope stored");
    }

    function testContractWalletHolderPostsThroughAKey() public {
        WalletHolder wallet = new WalletHolder();
        names.mint(address(wallet), 3);
        token.mint(address(this), 10_000 ether);
        token.approve(address(anchor), 10_000 ether);
        anchor.deposit(address(names), 3, 10_000 ether);
        wallet.setKey(anchor, address(names), 3, p);
        CAWDBPAnchorV4Bound.SignedEvent memory x;
        x.auth.chainId = block.chainid;
        x.auth.nftContract = address(names);
        x.auth.tokenId = 3;
        x.auth.owner = address(wallet);
        x.auth.expiresAt = uint64(block.timestamp + 1 days);
        x.auth.issuedAt = uint64(block.timestamp);
        x.auth.bodyDigest = keccak256(hex"01");
        x.auth.action = anchor.ACTION_CAW();
        x.auth.validatorContract = address(names);
        x.auth.validatorTokenId = 2;
        x.signature = sign(KEY_P, anchor.eventDigest(x.auth));
        x.envelope = hex"01";
        x.envelopeSeal = sign(KEY_P, anchor.envelopeSealDigest(x.auth, x.envelope));
        require(send(x) == 0, "contract wallet's key rejected");
        require(anchor.nextCommitIndex(address(names), 3) == 1, "sequence");
    }
}
