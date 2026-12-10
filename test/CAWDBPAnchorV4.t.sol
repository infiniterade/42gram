// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {CAWDBPAnchorV4} from "../src/CAWDBPAnchorV4.sol";
import {MockIIDPNFT} from "./mocks/MockIIDPNFT.sol";
import {MockCAW} from "./mocks/MockCAW.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract CAWDBPAnchorV4Test is Test {
    MockCAW internal caw;
    MockIIDPNFT internal names;
    MockIIDPNFT internal other;
    CAWDBPAnchorV4 internal anchor;

    uint256 internal aliceKey = 0xA11CE;
    uint256 internal bobKey = 0xB0B;
    uint256 internal carolKey = 0xCA401;
    address internal alice;
    address internal bob;
    address internal carol;
    address internal validator = makeAddr("validator");

    uint256 internal constant ALICE = 7;
    uint256 internal constant BOB = 8;
    uint256 internal constant CAROL = 9;
    uint256 internal constant VAL = 100;
    uint256 internal constant ONE = 1e18;
    uint256 internal constant DUST = 10; // wei of rounding allowed in balance checks, plus 1e-14 of the amount

    uint8 internal constant CAW_POST = 0;
    uint8 internal constant LIKE = 1;
    uint8 internal constant UNLIKE = 2;
    uint8 internal constant RECAW = 3;
    uint8 internal constant FOLLOW = 4;
    uint8 internal constant UNFOLLOW = 5;
    uint8 internal constant OTHER = 7;

    event EventCommitted(
        address indexed nftContract,
        uint256 indexed tokenId,
        uint64 indexed commitIndex,
        bytes32 eventCommitment
    );
    event EventSkipped(uint256 indexed itemIndex, bytes32 eventCommitment, uint8 reason);

    function setUp() public {
        alice = vm.addr(aliceKey);
        bob = vm.addr(bobKey);
        carol = vm.addr(carolKey);
        caw = new MockCAW(18);
        names = new MockIIDPNFT();
        other = new MockIIDPNFT();
        address[] memory collections = new address[](1);
        collections[0] = address(names);
        anchor = new CAWDBPAnchorV4(IERC20(address(caw)), collections);
        names.mint(alice, ALICE);
        names.mint(bob, BOB);
        names.mint(carol, CAROL);
        names.mint(validator, VAL);
        other.mint(alice, ALICE);
        vm.warp(1_000_000);
    }

    // ----------------------------------------------------------------- helpers

    function _fund(address who, uint256 tokenId, uint256 wholeCaw) internal {
        caw.mint(who, wholeCaw * ONE);
        vm.startPrank(who);
        caw.approve(address(anchor), type(uint256).max);
        anchor.deposit(address(names), tokenId, wholeCaw * ONE);
        vm.stopPrank();
    }

    /// caw.is keeps balances as shares of an 18-decimal multiplier, so a balance
    /// is exact to about 1e-18 of itself (1e5 wei on 100,000 CAW), not to the wei.
    function _near(uint256 actual, uint256 expected) internal pure {
        assertApproxEqAbs(actual, expected, expected / 1e14 + DUST);
    }

    function _bal(uint256 tokenId) internal view returns (uint256) {
        return anchor.balanceOf(address(names), tokenId);
    }

    /// Next event of `tokenId`, chained to what is anchored now.
    function _auth(address owner, uint256 tokenId, uint8 action, uint256 receiver, uint64 tip)
        internal
        view
        returns (CAWDBPAnchorV4.Auth memory a)
    {
        a.chainId = block.chainid;
        a.nftContract = address(names);
        a.tokenId = tokenId;
        a.ownershipBlock = uint64(block.number);
        a.ownershipBlockHash = bytes32(uint256(1));
        a.owner = owner;
        a.sequence = anchor.nextCommitIndex(address(names), tokenId);
        a.previousEventDigest = anchor.lastCommitment(address(names), tokenId);
        a.nonce = keccak256(abi.encode(owner, tokenId, a.sequence));
        a.expiresAt = uint64(block.timestamp + 900);
        a.bodyDigest = keccak256(abi.encode("body", tokenId, a.sequence));
        a.action = action;
        a.receiverContract = receiver == 0 ? address(0) : address(names);
        a.receiverTokenId = receiver;
        a.tip = tip;
    }

    function _envelope(CAWDBPAnchorV4.Auth memory a) internal pure returns (bytes memory) {
        return abi.encode("envelope", a.tokenId, a.sequence, a.action, a.tip);
    }

    function digestOf(CAWDBPAnchorV4.Auth calldata a) external view returns (bytes32) {
        return anchor.eventDigest(a);
    }

    function _event(uint256 key, CAWDBPAnchorV4.Auth memory a)
        internal
        view
        returns (CAWDBPAnchorV4.SignedEvent memory)
    {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, this.digestOf(a));
        return
            CAWDBPAnchorV4.SignedEvent({
                auth: a, signature: abi.encodePacked(r, s, v), envelope: _envelope(a)
            });
    }

    function _one(CAWDBPAnchorV4.SignedEvent memory e)
        internal
        pure
        returns (CAWDBPAnchorV4.SignedEvent[] memory list)
    {
        list = new CAWDBPAnchorV4.SignedEvent[](1);
        list[0] = e;
    }

    function _publish(CAWDBPAnchorV4.SignedEvent[] memory batch) internal returns (uint8[] memory) {
        vm.prank(validator);
        return anchor.publishEvents(address(names), VAL, batch);
    }

    function _publishOne(CAWDBPAnchorV4.SignedEvent memory e) internal returns (uint8) {
        return _publish(_one(e))[0];
    }

    // ------------------------------------------------------------------- tests

    function test_DigestIsEip712OfTheV4Type() public view {
        CAWDBPAnchorV4.Auth memory a = _auth(alice, ALICE, LIKE, BOB, 12);
        bytes32 domain = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("CAWDBProtocol"),
                keccak256("2"),
                block.chainid,
                address(anchor)
            )
        );
        bytes32 typeHash = keccak256(
            "CAWDBEvent(uint256 chainId,address nftContract,uint256 tokenId,uint64 transferRevision,uint64 ownershipBlock,bytes32 ownershipBlockHash,address owner,uint64 sequence,bytes32 previousEventDigest,bytes32 nonce,uint64 expiresAt,bytes32 bodyDigest,uint8 action,address receiverContract,uint256 receiverTokenId,uint64 tip)"
        );
        bytes memory first = abi.encode(
            typeHash,
            a.chainId,
            a.nftContract,
            a.tokenId,
            a.transferRevision,
            a.ownershipBlock,
            a.ownershipBlockHash,
            a.owner,
            a.sequence
        );
        bytes memory second = abi.encode(
            a.previousEventDigest,
            a.nonce,
            a.expiresAt,
            a.bodyDigest,
            a.action,
            a.receiverContract,
            a.receiverTokenId,
            a.tip
        );
        bytes32 structHash = keccak256(bytes.concat(first, second));
        assertEq(anchor.EVENT_TYPEHASH(), typeHash);
        assertEq(this.digestOf(a), keccak256(abi.encodePacked("\x19\x01", domain, structHash)));
    }

    function test_PricesAreTheCawIsBaselines() public view {
        (CAWDBPAnchorV4.Price memory p, bool ok) = anchor.priceOf(CAW_POST, 0);
        assertTrue(ok);
        assertEq(p.cost, 5_000 * ONE);
        assertEq(p.toDepositors, 5_000 * ONE);
        (p,) = anchor.priceOf(LIKE, 0);
        assertEq(p.cost, 2_000 * ONE);
        assertEq(p.toReceiver, 1_600 * ONE);
        assertEq(p.toDepositors, 400 * ONE);
        (p,) = anchor.priceOf(RECAW, 0);
        assertEq(p.cost, 4_000 * ONE);
        assertEq(p.toReceiver, 2_000 * ONE);
        assertEq(p.toDepositors, 2_000 * ONE);
        (p,) = anchor.priceOf(FOLLOW, 0);
        assertEq(p.cost, 30_000 * ONE);
        assertEq(p.toReceiver, 24_000 * ONE);
        assertEq(p.toDepositors, 6_000 * ONE);
        (p,) = anchor.priceOf(UNLIKE, 7);
        assertEq(p.cost, 0);
        assertEq(p.toValidator, 7 * ONE);
        (p,) = anchor.priceOf(UNFOLLOW, 0);
        assertEq(p.cost + p.toValidator, 0);
        (p,) = anchor.priceOf(OTHER, 0);
        assertEq(p.toValidator, 1_000 * ONE);
        (p,) = anchor.priceOf(OTHER, 3);
        assertEq(p.toValidator, 3 * ONE);
        (, ok) = anchor.priceOf(6, 0); // WITHDRAW is not an event here
        assertFalse(ok);
        (, ok) = anchor.priceOf(8, 0);
        assertFalse(ok);
    }

    function test_DepositAndWithdraw() public {
        _fund(alice, ALICE, 1_000);
        assertEq(_bal(ALICE), 1_000 * ONE);
        assertEq(anchor.totalCaw(), 1_000 * ONE);
        assertEq(caw.balanceOf(address(anchor)), 1_000 * ONE);

        // Anyone may deposit into any name.
        caw.mint(bob, 50 * ONE);
        vm.startPrank(bob);
        caw.approve(address(anchor), 50 * ONE);
        anchor.deposit(address(names), ALICE, 50 * ONE);
        vm.stopPrank();
        assertEq(_bal(ALICE), 1_050 * ONE);

        // Only the name's owner takes it out, to their own wallet.
        vm.prank(bob);
        vm.expectRevert(CAWDBPAnchorV4.NotOwner.selector);
        anchor.withdraw(address(names), ALICE, 1);
        vm.prank(alice);
        vm.expectRevert(CAWDBPAnchorV4.InsufficientBalance.selector);
        anchor.withdraw(address(names), ALICE, 1_051 * ONE);
        vm.prank(alice);
        anchor.withdraw(address(names), ALICE, 300 * ONE);
        assertEq(caw.balanceOf(alice), 300 * ONE);
        assertEq(_bal(ALICE), 750 * ONE);
        assertEq(anchor.totalCaw(), 750 * ONE);

        // No deposits into unknown collections or names that do not exist.
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV4.InvalidCollection.selector, address(other)));
        anchor.deposit(address(other), ALICE, 1);
        vm.prank(alice);
        vm.expectRevert(CAWDBPAnchorV4.NoSuchName.selector);
        anchor.deposit(address(names), 999, 1);
        vm.prank(alice);
        vm.expectRevert(CAWDBPAnchorV4.ZeroAmount.selector);
        anchor.deposit(address(names), ALICE, 0);
    }

    function test_BalanceMovesWithTheName() public {
        _fund(alice, ALICE, 1_000);
        vm.prank(alice);
        names.transferFrom(alice, bob, ALICE);
        vm.prank(alice);
        vm.expectRevert(CAWDBPAnchorV4.NotOwner.selector);
        anchor.withdraw(address(names), ALICE, 1);
        vm.prank(bob);
        anchor.withdraw(address(names), ALICE, 1_000 * ONE);
        assertEq(caw.balanceOf(bob), 1_000 * ONE);
    }

    function test_PostGoesToTheOtherDepositorsAndTheTipToTheValidator() public {
        _fund(alice, ALICE, 100_000);
        _fund(bob, BOB, 100_000);
        _fund(carol, CAROL, 300_000);
        uint8 r = _publishOne(_event(aliceKey, _auth(alice, ALICE, CAW_POST, 0, 25)));
        assertEq(r, 0);
        _near(_bal(ALICE), (100_000 - 5_000 - 25) * ONE);
        // 5,000 over the other 400,000: Bob a quarter, Carol three quarters.
        _near(_bal(BOB), 100_000 * ONE + 1_250 * ONE);
        _near(_bal(CAROL), 300_000 * ONE + 3_750 * ONE);
        _near(_bal(VAL), 25 * ONE);
    }

    function test_LikeRecawFollowSplits() public {
        _fund(alice, ALICE, 100_000);
        _fund(bob, BOB, 100_000);
        _fund(carol, CAROL, 100_000);
        // Like: 1,600 to Bob; 400 over Bob and Carol (200 each).
        assertEq(_publishOne(_event(aliceKey, _auth(alice, ALICE, LIKE, BOB, 0))), 0);
        _near(_bal(ALICE), 98_000 * ONE);
        _near(_bal(BOB), 101_800 * ONE);
        _near(_bal(CAROL), 100_200 * ONE);

        // ReCaw: 2,000 to Bob; 2,000 over Bob and Carol in proportion.
        uint256 bob0 = _bal(BOB);
        uint256 carol0 = _bal(CAROL);
        assertEq(_publishOne(_event(aliceKey, _auth(alice, ALICE, RECAW, BOB, 0))), 0);
        uint256 shareBob = 2_000 * ONE * bob0 / (bob0 + carol0);
        _near(_bal(BOB), bob0 + 2_000 * ONE + shareBob);
        _near(_bal(CAROL), carol0 + 2_000 * ONE - shareBob);

        // Follow: 24,000 to Carol; 6,000 over Bob and Carol in proportion.
        bob0 = _bal(BOB);
        carol0 = _bal(CAROL);
        uint256 alice0 = _bal(ALICE);
        assertEq(_publishOne(_event(aliceKey, _auth(alice, ALICE, FOLLOW, CAROL, 0))), 0);
        shareBob = 6_000 * ONE * bob0 / (bob0 + carol0);
        _near(_bal(ALICE), alice0 - 30_000 * ONE);
        _near(_bal(BOB), bob0 + shareBob);
        _near(_bal(CAROL), carol0 + 24_000 * ONE + 6_000 * ONE - shareBob);
    }

    function test_SelfLikeIsAllowedAsInCawIs() public {
        _fund(alice, ALICE, 10_000);
        _fund(bob, BOB, 10_000);
        assertEq(_publishOne(_event(aliceKey, _auth(alice, ALICE, LIKE, ALICE, 0))), 0);
        // Alice pays 2,000, gets 1,600 back; Bob gets the 400.
        _near(_bal(ALICE), 9_600 * ONE);
        _near(_bal(BOB), 10_400 * ONE);
    }

    function test_UndoActionsCostOnlyTheTip() public {
        _fund(alice, ALICE, 10_000);
        _fund(bob, BOB, 10_000);
        assertEq(_publishOne(_event(aliceKey, _auth(alice, ALICE, UNLIKE, 0, 5))), 0);
        assertEq(_publishOne(_event(aliceKey, _auth(alice, ALICE, UNFOLLOW, 0, 0))), 0);
        _near(_bal(ALICE), 9_995 * ONE);
        _near(_bal(BOB), 10_000 * ONE);
        _near(_bal(VAL), 5 * ONE);
    }

    function test_OtherWithoutATipPaysTheValidator1000() public {
        _fund(alice, ALICE, 10_000);
        _fund(bob, BOB, 10_000);
        assertEq(_publishOne(_event(aliceKey, _auth(alice, ALICE, OTHER, 0, 0))), 0);
        _near(_bal(ALICE), 9_000 * ONE);
        _near(_bal(VAL), 1_000 * ONE);
        _near(_bal(BOB), 10_000 * ONE);
        assertEq(_publishOne(_event(aliceKey, _auth(alice, ALICE, OTHER, 0, 40))), 0);
        _near(_bal(ALICE), 8_960 * ONE);
        _near(_bal(VAL), 1_040 * ONE);
    }

    function test_NoOtherDepositorsMeansTheShareComesBack() public {
        _fund(alice, ALICE, 10_000);
        // Nobody else holds anything: the 5,000 returns to Alice (caw.is rule); the tip still goes.
        assertEq(_publishOne(_event(aliceKey, _auth(alice, ALICE, CAW_POST, 0, 10))), 0);
        _near(_bal(ALICE), 9_990 * ONE);
        _near(_bal(VAL), 10 * ONE);
    }

    function test_OnlyTheValidatorNamesOwnerMaySendWithIt() public {
        _fund(alice, ALICE, 10_000);
        CAWDBPAnchorV4.SignedEvent[] memory batch =
            _one(_event(aliceKey, _auth(alice, ALICE, CAW_POST, 0, 10)));
        vm.prank(bob);
        vm.expectRevert(CAWDBPAnchorV4.NotValidatorOwner.selector);
        anchor.publishEvents(address(names), VAL, batch);
        vm.prank(validator);
        vm.expectRevert(CAWDBPAnchorV4.NotValidatorOwner.selector);
        anchor.publishEvents(address(other), ALICE, batch);
    }

    function test_SendingYourselfTheTipComesBack() public {
        _fund(alice, ALICE, 10_000);
        _fund(bob, BOB, 10_000);
        CAWDBPAnchorV4.SignedEvent[] memory batch =
            _one(_event(aliceKey, _auth(alice, ALICE, LIKE, BOB, 300)));
        vm.prank(alice);
        uint8[] memory reasons = anchor.publishEvents(address(names), ALICE, batch);
        assertEq(reasons[0], 0);
        _near(_bal(ALICE), 8_000 * ONE);
        _near(_bal(BOB), 12_000 * ONE);
    }

    function test_TheSameSignedEventIsPaidOnlyOnce() public {
        _fund(alice, ALICE, 10_000);
        _fund(bob, BOB, 10_000);
        CAWDBPAnchorV4.SignedEvent memory e = _event(aliceKey, _auth(alice, ALICE, LIKE, BOB, 10));
        assertEq(_publishOne(e), 0);
        uint256 alice1 = _bal(ALICE);
        uint256 bob1 = _bal(BOB);
        uint256 val1 = _bal(VAL);
        // Sent again (by the validator, or by Alice herself): skipped, nothing moves.
        assertEq(_publishOne(e), anchor.SKIP_SEQUENCE());
        vm.prank(alice);
        assertEq(anchor.publishEvents(address(names), ALICE, _one(e))[0], anchor.SKIP_SEQUENCE());
        assertEq(_bal(ALICE), alice1);
        assertEq(_bal(BOB), bob1);
        assertEq(_bal(VAL), val1);
        assertEq(anchor.nextCommitIndex(address(names), ALICE), 1);
    }

    function test_OrderIsFixedByTheContract() public {
        _fund(alice, ALICE, 100_000);
        CAWDBPAnchorV4.Auth memory a0 = _auth(alice, ALICE, CAW_POST, 0, 0);
        CAWDBPAnchorV4.Auth memory a1 = _auth(alice, ALICE, CAW_POST, 0, 1);
        a1.sequence = 1;
        a1.previousEventDigest = keccak256(_envelope(a0));
        CAWDBPAnchorV4.Auth memory a2 = _auth(alice, ALICE, CAW_POST, 0, 2);
        a2.sequence = 2;
        a2.previousEventDigest = keccak256(_envelope(a1));

        // Out of order: the second is skipped, the first goes in.
        CAWDBPAnchorV4.SignedEvent[] memory wrong = new CAWDBPAnchorV4.SignedEvent[](2);
        wrong[0] = _event(aliceKey, a1);
        wrong[1] = _event(aliceKey, a0);
        uint8[] memory reasons = _publish(wrong);
        assertEq(reasons[0], anchor.SKIP_SEQUENCE());
        assertEq(reasons[1], 0);

        // In order, a chain in one batch.
        CAWDBPAnchorV4.SignedEvent[] memory chain = new CAWDBPAnchorV4.SignedEvent[](2);
        chain[0] = _event(aliceKey, a1);
        chain[1] = _event(aliceKey, a2);
        reasons = _publish(chain);
        assertEq(reasons[0], 0);
        assertEq(reasons[1], 0);
        assertEq(anchor.nextCommitIndex(address(names), ALICE), 3);
        assertEq(anchor.lastCommitment(address(names), ALICE), keccak256(_envelope(a2)));

        // Right number, wrong previous event.
        CAWDBPAnchorV4.Auth memory a3 = _auth(alice, ALICE, CAW_POST, 0, 3);
        a3.previousEventDigest = keccak256("someone else");
        assertEq(_publishOne(_event(aliceKey, a3)), anchor.SKIP_SEQUENCE());
    }

    function test_ASkippedEventBreaksTheChainBehindIt() public {
        _fund(alice, ALICE, 6_000);
        _fund(bob, BOB, 6_000);
        CAWDBPAnchorV4.Auth memory a0 = _auth(alice, ALICE, CAW_POST, 0, 0);
        CAWDBPAnchorV4.Auth memory a1 = _auth(alice, ALICE, CAW_POST, 0, 0);
        a1.sequence = 1;
        a1.previousEventDigest =
            keccak256(abi.encode("envelope", a1.tokenId, uint64(0), a1.action, uint64(1)));
        a0.tip = 1; // envelope of a0 matches what a1 points at
        CAWDBPAnchorV4.SignedEvent[] memory batch = new CAWDBPAnchorV4.SignedEvent[](3);
        batch[0] = _event(aliceKey, a0); // 5,001: fits
        batch[1] = _event(aliceKey, a1); // another 5,000: not enough left
        batch[2] = _event(bobKey, _auth(bob, BOB, CAW_POST, 0, 0)); // another account goes on
        uint8[] memory reasons = _publish(batch);
        assertEq(reasons[0], 0);
        assertEq(reasons[1], anchor.SKIP_LOW_BALANCE());
        assertEq(reasons[2], 0);
        // a1 can never go in later with this number: a re-signed event is needed.
        assertEq(anchor.nextCommitIndex(address(names), ALICE), 1);
    }

    function test_LowBalanceSkipsAndNothingMoves() public {
        _fund(alice, ALICE, 1_999);
        _fund(bob, BOB, 10_000);
        uint8 r = _publishOne(_event(aliceKey, _auth(alice, ALICE, LIKE, BOB, 0)));
        assertEq(r, anchor.SKIP_LOW_BALANCE());
        assertEq(_bal(ALICE), 1_999 * ONE);
        assertEq(_bal(BOB), 10_000 * ONE);
        assertEq(anchor.nextCommitIndex(address(names), ALICE), 0);
        // The tip counts too.
        r = _publishOne(_event(aliceKey, _auth(alice, ALICE, UNLIKE, 0, 2_000)));
        assertEq(r, anchor.SKIP_LOW_BALANCE());
        // Nothing deposited at all.
        r = _publishOne(_event(carolKey, _auth(carol, CAROL, CAW_POST, 0, 0)));
        assertEq(r, anchor.SKIP_LOW_BALANCE());
        // Free kinds with no tip need no balance.
        r = _publishOne(_event(carolKey, _auth(carol, CAROL, UNFOLLOW, 0, 0)));
        assertEq(r, 0);
    }

    function test_PaymentFieldsAreChecked() public {
        _fund(alice, ALICE, 100_000);
        uint8 bad = anchor.SKIP_PAYMENT();
        // WITHDRAW (6) and unknown kinds.
        assertEq(_publishOne(_event(aliceKey, _auth(alice, ALICE, 6, 0, 0))), bad);
        assertEq(_publishOne(_event(aliceKey, _auth(alice, ALICE, 9, 0, 0))), bad);
        // A like needs an existing receiver of an allowed collection.
        assertEq(_publishOne(_event(aliceKey, _auth(alice, ALICE, LIKE, 0, 0))), bad);
        assertEq(_publishOne(_event(aliceKey, _auth(alice, ALICE, LIKE, 555, 0))), bad);
        CAWDBPAnchorV4.Auth memory a = _auth(alice, ALICE, FOLLOW, BOB, 0);
        a.receiverContract = address(other);
        assertEq(_publishOne(_event(aliceKey, a)), bad);
        // No following oneself.
        assertEq(_publishOne(_event(aliceKey, _auth(alice, ALICE, FOLLOW, ALICE, 0))), bad);
        // Kinds without a receiver keep it empty.
        assertEq(_publishOne(_event(aliceKey, _auth(alice, ALICE, CAW_POST, BOB, 0))), bad);
        assertEq(_publishOne(_event(aliceKey, _auth(alice, ALICE, UNFOLLOW, BOB, 0))), bad);
        assertEq(anchor.nextCommitIndex(address(names), ALICE), 0);
        assertEq(_bal(ALICE), 100_000 * ONE);
    }

    function test_TheValidatorCannotChangeThePaymentFields() public {
        _fund(alice, ALICE, 100_000);
        CAWDBPAnchorV4.SignedEvent memory e = _event(aliceKey, _auth(alice, ALICE, LIKE, BOB, 10));
        e.auth.tip = 5_000;
        assertEq(_publishOne(e), anchor.SKIP_SIGNATURE());
        e = _event(aliceKey, _auth(alice, ALICE, LIKE, BOB, 10));
        e.auth.receiverTokenId = CAROL;
        assertEq(_publishOne(e), anchor.SKIP_SIGNATURE());
        e = _event(aliceKey, _auth(alice, ALICE, LIKE, BOB, 10));
        e.auth.action = FOLLOW;
        assertEq(_publishOne(e), anchor.SKIP_SIGNATURE());
    }

    function test_V3ChecksStillApply() public {
        _fund(alice, ALICE, 100_000);
        CAWDBPAnchorV4.Auth memory a = _auth(alice, ALICE, CAW_POST, 0, 0);
        CAWDBPAnchorV4.SignedEvent memory e = _event(aliceKey, a);
        assertEq(anchor.checkEvent(e), 0);
        // Wrong chain, expired, collection, envelope, signer.
        a.chainId = 1;
        assertEq(anchor.checkEvent(_event(aliceKey, a)), anchor.SKIP_CHAIN());
        a = _auth(alice, ALICE, CAW_POST, 0, 0);
        a.expiresAt = uint64(block.timestamp - 1);
        assertEq(anchor.checkEvent(_event(aliceKey, a)), anchor.SKIP_EXPIRED());
        a = _auth(alice, ALICE, CAW_POST, 0, 0);
        a.nftContract = address(other);
        assertEq(anchor.checkEvent(_event(aliceKey, a)), anchor.SKIP_COLLECTION());
        e = _event(aliceKey, _auth(alice, ALICE, CAW_POST, 0, 0));
        e.envelope = "";
        assertEq(anchor.checkEvent(e), anchor.SKIP_ENVELOPE());
        e.envelope = new bytes(8193);
        assertEq(anchor.checkEvent(e), anchor.SKIP_ENVELOPE());
        assertEq(
            anchor.checkEvent(_event(bobKey, _auth(alice, ALICE, CAW_POST, 0, 0))), anchor.SKIP_SIGNATURE()
        );
        // After a transfer the old owner's signed events are skipped; the balance went with the name.
        e = _event(aliceKey, _auth(alice, ALICE, CAW_POST, 0, 0));
        vm.prank(alice);
        names.transferFrom(alice, bob, ALICE);
        assertEq(_publishOne(e), anchor.SKIP_NOT_OWNER());
        assertEq(_publishOne(_event(bobKey, _auth(bob, ALICE, CAW_POST, 0, 0))), 0);
    }

    function test_SkipsAreLoggedWithTheirReason() public {
        _fund(alice, ALICE, 100_000);
        CAWDBPAnchorV4.SignedEvent memory e = _event(aliceKey, _auth(alice, ALICE, LIKE, 0, 0));
        vm.expectEmit(true, false, false, true, address(anchor));
        emit EventSkipped(0, keccak256(e.envelope), 9);
        _publishOne(e);
        e = _event(aliceKey, _auth(alice, ALICE, CAW_POST, 0, 0));
        vm.expectEmit(true, true, true, true, address(anchor));
        emit EventCommitted(address(names), ALICE, 0, keccak256(e.envelope));
        _publishOne(e);
    }

    function test_BatchLimitsAndConstructor() public {
        CAWDBPAnchorV4.SignedEvent[] memory none = new CAWDBPAnchorV4.SignedEvent[](0);
        vm.prank(validator);
        vm.expectRevert(CAWDBPAnchorV4.EmptyBatch.selector);
        anchor.publishEvents(address(names), VAL, none);
        CAWDBPAnchorV4.SignedEvent[] memory tooMany = new CAWDBPAnchorV4.SignedEvent[](257);
        vm.prank(validator);
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV4.BatchTooLarge.selector, 257));
        anchor.publishEvents(address(names), VAL, tooMany);

        address[] memory collections = new address[](1);
        collections[0] = address(names);
        vm.expectRevert(CAWDBPAnchorV4.InvalidToken.selector);
        new CAWDBPAnchorV4(IERC20(address(0xBEEF)), collections);
        vm.expectRevert(CAWDBPAnchorV4.EmptyCollectionList.selector);
        new CAWDBPAnchorV4(IERC20(address(caw)), new address[](0));
    }

    /// The contract always holds at least every balance, and loses no more than rounding dust.
    function testFuzz_BalancesNeverExceedTheTokensHeld(uint64 seed) public {
        _fund(alice, ALICE, 50_000 + seed % 1_000_000);
        _fund(bob, BOB, 1 + (seed >> 8) % 500_000);
        _fund(carol, CAROL, 7 + (seed >> 16) % 2_000_000);
        uint256 steps = 12;
        for (uint256 i; i < steps; ++i) {
            uint256 pick = uint256(keccak256(abi.encode(seed, i)));
            uint8 action = [CAW_POST, LIKE, UNLIKE, RECAW, FOLLOW, UNFOLLOW, OTHER][pick % 7];
            uint256 receiver =
                (action == LIKE || action == RECAW || action == FOLLOW) ? [BOB, CAROL][(pick >> 8) % 2] : 0;
            uint64 tip = uint64((pick >> 16) % 3_000);
            uint256 who = (pick >> 32) % 3;
            if (who == 0) {
                _publishOne(_event(aliceKey, _auth(alice, ALICE, action, receiver, tip)));
            } else if (who == 1 && receiver != BOB) {
                _publishOne(_event(bobKey, _auth(bob, BOB, action, receiver, tip)));
            } else if (receiver != CAROL) {
                _publishOne(_event(carolKey, _auth(carol, CAROL, action, receiver, tip)));
            }
        }
        uint256 sum = _bal(ALICE) + _bal(BOB) + _bal(CAROL) + _bal(VAL);
        uint256 total = anchor.totalCaw();
        assertLe(sum, total);
        _near(sum, total);
        assertEq(caw.balanceOf(address(anchor)), anchor.totalCaw());
        // Everyone can take everything out.
        uint256[4] memory ids = [ALICE, BOB, CAROL, VAL];
        address[4] memory owners = [alice, bob, carol, validator];
        for (uint256 i; i < 4; ++i) {
            uint256 b = _bal(ids[i]);
            if (b == 0) continue;
            vm.prank(owners[i]);
            anchor.withdraw(address(names), ids[i], b);
        }
        assertLe(caw.balanceOf(address(anchor)), total / 1e14 + DUST);
    }

    function test_GasPerEvent() public {
        _fund(alice, ALICE, 10_000_000);
        _fund(bob, BOB, 1_000);
        _fund(carol, CAROL, 1_000);
        _fund(validator, VAL, 1);
        _publishOne(_event(aliceKey, _auth(alice, ALICE, CAW_POST, 0, 10)));

        CAWDBPAnchorV4.SignedEvent[] memory single =
            _one(_event(aliceKey, _auth(alice, ALICE, CAW_POST, 0, 10)));
        vm.prank(validator);
        uint256 before = gasleft();
        anchor.publishEvents(address(names), VAL, single);
        emit log_named_uint("one post, alone (execution only)", before - gasleft());
        single = _one(_event(aliceKey, _auth(alice, ALICE, LIKE, BOB, 10)));
        vm.prank(validator);
        before = gasleft();
        anchor.publishEvents(address(names), VAL, single);
        emit log_named_uint("one like, alone (execution only)", before - gasleft());

        uint256 n = 20;
        CAWDBPAnchorV4.SignedEvent[] memory batch = new CAWDBPAnchorV4.SignedEvent[](n);
        uint64 start = anchor.nextCommitIndex(address(names), ALICE);
        bytes32 prev = anchor.lastCommitment(address(names), ALICE);
        for (uint256 i; i < n; ++i) {
            // A fresh struct each time: memory structs are shared by reference.
            CAWDBPAnchorV4.Auth memory a = i % 2 == 0
                ? _auth(alice, ALICE, CAW_POST, 0, 10)
                : _auth(alice, ALICE, LIKE, i % 4 == 1 ? BOB : CAROL, 10);
            a.sequence = start + uint64(i);
            a.previousEventDigest = prev;
            a.nonce = keccak256(abi.encode(i));
            batch[i] = _event(aliceKey, a);
            prev = keccak256(batch[i].envelope);
        }
        vm.prank(validator);
        before = gasleft();
        uint8[] memory reasons = anchor.publishEvents(address(names), VAL, batch);
        uint256 used = before - gasleft();
        for (uint256 i; i < n; ++i) {
            assertEq(reasons[i], 0);
        }
        emit log_named_uint("per event, 20 in a batch, half posts half likes (execution only)", used / n);
    }
}
