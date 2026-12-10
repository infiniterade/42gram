// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

// The refusals of Anchor V4 Bound that the other Bound tests did not reach (found with forge coverage in
// the review before open-sourcing, 2026-12-10): the constructor and the deposit box's errors, the batch's
// errors, every skip reason of _check that had no test, signatures that are not canonical, and the
// prices of UNLIKE, UNFOLLOW and OTHER.
import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CAWDBPAnchorV4Bound} from "../../src/CAWDBPAnchorV4Bound.sol";

contract ChecksCAW is ERC20 {
    constructor() ERC20("Test CAW", "testCAW") {}

    function mint(address to, uint256 value) external {
        _mint(to, value);
    }
}

contract ChecksNames is ERC721 {
    mapping(uint256 => uint64) public transferRevision;

    constructor() ERC721("Checks names", "CHK") {}

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }

    function _update(address to, uint256 tokenId, address auth) internal override returns (address oldOwner) {
        oldOwner = super._update(to, tokenId, auth);
        if (oldOwner != address(0)) transferRevision[tokenId] += 1;
    }
}

contract BoundChecksTest is Test {
    uint256 private constant KEY_A = 0xA11CE; // holder of name 1
    uint256 private constant KEY_B = 0xB0B; // holder of name 2, the validator
    uint256 private constant KEY_X = 0xBAD; // nobody's key
    uint256 private constant ONE = 1e18;
    uint256 private constant SECP256K1_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
    address private a;
    address private b;
    ChecksCAW private token;
    ChecksNames private names;
    ChecksNames private otherNames; // a collection the anchor does not accept
    CAWDBPAnchorV4Bound private anchor;

    function setUp() public {
        vm.warp(1_800_000_000);
        a = vm.addr(KEY_A);
        b = vm.addr(KEY_B);
        token = new ChecksCAW();
        names = new ChecksNames();
        otherNames = new ChecksNames();
        names.mint(a, 1);
        names.mint(b, 2);
        otherNames.mint(a, 1);
        address[] memory collections = new address[](1);
        collections[0] = address(names);
        anchor = new CAWDBPAnchorV4Bound(token, collections);
        token.mint(a, 1_000_000 ether);
        token.mint(b, 1_000_000 ether);
        vm.prank(a);
        token.approve(address(anchor), type(uint256).max);
        vm.prank(b);
        token.approve(address(anchor), type(uint256).max);
        vm.prank(a);
        anchor.deposit(address(names), 1, 500_000 ether);
        vm.prank(b);
        anchor.deposit(address(names), 2, 500_000 ether);
    }

    // ---------------------------------------------------------------- helpers

    function _sig(uint256 key, bytes32 digest) private pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    /// Name 1's next event (not signed yet): the holder's post, LIKE, ... with name 2 as receiver and validator.
    function _event(uint8 action) private view returns (CAWDBPAnchorV4Bound.SignedEvent memory x) {
        x.auth.chainId = block.chainid;
        x.auth.nftContract = address(names);
        x.auth.tokenId = 1;
        x.auth.transferRevision = names.transferRevision(1);
        x.auth.owner = names.ownerOf(1);
        x.auth.sequence = anchor.nextCommitIndex(address(names), 1);
        x.auth.previousEventDigest = anchor.lastCommitment(address(names), 1);
        x.auth.nonce = keccak256(abi.encode(action, x.auth.sequence));
        x.auth.issuedAt = uint64(block.timestamp);
        x.auth.expiresAt = uint64(block.timestamp + 1 days);
        x.auth.action = action;
        if (action == 1 || action == 3 || action == 4) {
            x.auth.receiverContract = address(names);
            x.auth.receiverTokenId = 2;
        }
        x.auth.validatorContract = address(names);
        x.auth.validatorTokenId = 2;
        x.envelope = abi.encode("event", x.auth.sequence, action);
        x.auth.bodyDigest = keccak256(x.envelope);
    }

    function _signed(CAWDBPAnchorV4Bound.SignedEvent memory x, uint256 key)
        private
        view
        returns (CAWDBPAnchorV4Bound.SignedEvent memory)
    {
        x.signature = _sig(key, anchor.eventDigest(x.auth));
        x.envelopeSeal = _sig(key, anchor.envelopeSealDigest(x.auth, x.envelope));
        return x;
    }

    function _reason(CAWDBPAnchorV4Bound.SignedEvent memory x) private returns (uint8) {
        CAWDBPAnchorV4Bound.SignedEvent[] memory batch = new CAWDBPAnchorV4Bound.SignedEvent[](1);
        batch[0] = x;
        vm.prank(b);
        return anchor.publishEvents(address(names), 2, batch)[0];
    }

    // ------------------------------------------------------- constructor, box

    function testConstructorRefusesBadSettings() public {
        address[] memory list = new address[](1);
        list[0] = address(names);
        vm.expectRevert(CAWDBPAnchorV4Bound.InvalidToken.selector);
        new CAWDBPAnchorV4Bound(IERC20(makeAddr("no code")), list);

        vm.expectRevert(CAWDBPAnchorV4Bound.EmptyCollectionList.selector);
        new CAWDBPAnchorV4Bound(token, new address[](0));

        list[0] = address(0);
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV4Bound.InvalidCollection.selector, address(0)));
        new CAWDBPAnchorV4Bound(token, list);

        list[0] = makeAddr("an account");
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV4Bound.InvalidCollection.selector, list[0]));
        new CAWDBPAnchorV4Bound(token, list);

        address[] memory twice = new address[](2);
        twice[0] = address(names);
        twice[1] = address(names);
        vm.expectRevert(
            abi.encodeWithSelector(CAWDBPAnchorV4Bound.DuplicateCollection.selector, address(names))
        );
        new CAWDBPAnchorV4Bound(token, twice);
    }

    function testDepositBoxRefusals() public {
        vm.startPrank(a);
        vm.expectRevert(
            abi.encodeWithSelector(CAWDBPAnchorV4Bound.InvalidCollection.selector, address(otherNames))
        );
        anchor.deposit(address(otherNames), 1, 1 ether);
        vm.expectRevert(CAWDBPAnchorV4Bound.NoSuchName.selector);
        anchor.deposit(address(names), 99, 1 ether);
        vm.expectRevert(CAWDBPAnchorV4Bound.ZeroAmount.selector);
        anchor.deposit(address(names), 1, 0);

        vm.expectRevert(
            abi.encodeWithSelector(CAWDBPAnchorV4Bound.InvalidCollection.selector, address(otherNames))
        );
        anchor.withdraw(address(otherNames), 1, 1 ether);
        vm.expectRevert(CAWDBPAnchorV4Bound.ZeroAmount.selector);
        anchor.withdraw(address(names), 1, 0);
        vm.expectRevert(CAWDBPAnchorV4Bound.InsufficientBalance.selector);
        anchor.withdraw(address(names), 1, 500_001 ether);
        vm.expectRevert(
            abi.encodeWithSelector(CAWDBPAnchorV4Bound.InvalidCollection.selector, address(otherNames))
        );
        anchor.withdrawAll(address(otherNames), 1);

        vm.expectRevert(
            abi.encodeWithSelector(CAWDBPAnchorV4Bound.InvalidCollection.selector, address(otherNames))
        );
        anchor.setDelegate(address(otherNames), 1, vm.addr(KEY_X), uint64(block.timestamp + 1 days), 1, 1);
        vm.expectRevert(
            abi.encodeWithSelector(CAWDBPAnchorV4Bound.InvalidCollection.selector, address(otherNames))
        );
        anchor.revokeDelegate(address(otherNames), 1, vm.addr(KEY_X));
        vm.expectRevert(
            abi.encodeWithSelector(CAWDBPAnchorV4Bound.InvalidCollection.selector, address(otherNames))
        );
        anchor.revokeAllDelegates(address(otherNames), 1);
        vm.stopPrank();

        // Name 2 is b's: a can neither take its CAW nor set or revoke its keys.
        vm.startPrank(a);
        vm.expectRevert(CAWDBPAnchorV4Bound.NotOwner.selector);
        anchor.withdraw(address(names), 2, 1 ether);
        vm.expectRevert(CAWDBPAnchorV4Bound.NotOwner.selector);
        anchor.withdrawAll(address(names), 2);
        vm.expectRevert(CAWDBPAnchorV4Bound.NotOwner.selector);
        anchor.setDelegate(address(names), 2, vm.addr(KEY_X), uint64(block.timestamp + 1 days), 1, 1);
        vm.expectRevert(CAWDBPAnchorV4Bound.NotOwner.selector);
        anchor.revokeDelegate(address(names), 2, vm.addr(KEY_X));
        vm.expectRevert(CAWDBPAnchorV4Bound.NotOwner.selector);
        anchor.revokeAllDelegates(address(names), 2);
        vm.stopPrank();
    }

    function testDelegateSettingsRefused() public {
        address key = vm.addr(KEY_X);
        uint64 later = uint64(block.timestamp + 1 days);
        vm.startPrank(a);
        vm.expectRevert(CAWDBPAnchorV4Bound.InvalidDelegate.selector);
        anchor.setDelegate(address(names), 1, address(0), later, 1, 1);
        vm.expectRevert(CAWDBPAnchorV4Bound.InvalidDelegate.selector);
        anchor.setDelegate(address(names), 1, a, later, 1, 1);
        vm.expectRevert(CAWDBPAnchorV4Bound.InvalidDelegation.selector);
        anchor.setDelegate(address(names), 1, key, uint64(block.timestamp), 1, 1); // not in the future
        vm.expectRevert(CAWDBPAnchorV4Bound.InvalidDelegation.selector);
        anchor.setDelegate(address(names), 1, key, uint64(block.timestamp + 366 days), 1, 1); // too long
        vm.expectRevert(CAWDBPAnchorV4Bound.InvalidDelegation.selector);
        anchor.setDelegate(address(names), 1, key, later, 0, 1); // no cap
        vm.expectRevert(CAWDBPAnchorV4Bound.InvalidDelegation.selector);
        anchor.setDelegate(address(names), 1, key, later, 1, 0); // no action
        vm.expectRevert(CAWDBPAnchorV4Bound.InvalidDelegation.selector);
        anchor.setDelegate(address(names), 1, key, later, 1, 1 << 6); // 6 (WITHDRAW) is never given
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ batches

    function testBatchRefusals() public {
        CAWDBPAnchorV4Bound.SignedEvent[] memory none = new CAWDBPAnchorV4Bound.SignedEvent[](0);
        vm.prank(b);
        vm.expectRevert(CAWDBPAnchorV4Bound.EmptyBatch.selector);
        anchor.publishEvents(address(names), 2, none);

        CAWDBPAnchorV4Bound.SignedEvent[] memory one = new CAWDBPAnchorV4Bound.SignedEvent[](1);
        one[0] = _signed(_event(0), KEY_A);
        // The caller must hold the validator name, of an accepted collection.
        vm.prank(a);
        vm.expectRevert(CAWDBPAnchorV4Bound.NotValidatorOwner.selector);
        anchor.publishEvents(address(names), 2, one);
        vm.prank(a);
        vm.expectRevert(CAWDBPAnchorV4Bound.NotValidatorOwner.selector);
        anchor.publishEvents(address(otherNames), 1, one);
        vm.prank(b);
        vm.expectRevert(CAWDBPAnchorV4Bound.NotValidatorOwner.selector);
        anchor.publishEvents(address(names), 99, one);
    }

    // ------------------------------------------------------------- skip reasons

    function testSkipChainAndEnvelope() public {
        CAWDBPAnchorV4Bound.SignedEvent memory x = _event(0);
        x.auth.chainId = block.chainid + 1;
        assertEq(_reason(_signed(x, KEY_A)), anchor.SKIP_CHAIN());

        x = _event(0);
        x.envelope = "";
        assertEq(_reason(_signed(x, KEY_A)), anchor.SKIP_ENVELOPE());

        x = _event(0);
        x.envelope = new bytes(8193);
        assertEq(_reason(_signed(x, KEY_A)), anchor.SKIP_ENVELOPE());

        x = _event(0);
        x.envelope = new bytes(8192); // the largest allowed
        assertEq(_reason(_signed(x, KEY_A)), anchor.OK());
    }

    function testSkipExpiredAndWindow() public {
        CAWDBPAnchorV4Bound.SignedEvent memory x = _signed(_event(0), KEY_A);
        vm.warp(block.timestamp + 1 days + 1);
        assertEq(_reason(x), anchor.SKIP_EXPIRED());

        // A window that ends before it starts: never valid (here: not started yet).
        x = _event(0);
        x.auth.issuedAt = uint64(block.timestamp + 10);
        x.auth.expiresAt = uint64(block.timestamp + 5);
        assertEq(_reason(_signed(x, KEY_A)), anchor.SKIP_NOT_YET_VALID());
        vm.warp(block.timestamp + 7);
        assertEq(_reason(_signed(x, KEY_A)), anchor.SKIP_EXPIRED());

        // A window of 0 seconds is valid at its one moment.
        x = _event(0);
        x.auth.issuedAt = uint64(block.timestamp);
        x.auth.expiresAt = uint64(block.timestamp);
        assertEq(_reason(_signed(x, KEY_A)), anchor.OK());
    }

    function testSignaturesMustBeCanonical() public {
        CAWDBPAnchorV4Bound.SignedEvent memory x = _signed(_event(0), KEY_A);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(KEY_A, anchor.eventDigest(x.auth));

        // The same signature with the high s (and the other v): ecrecover would accept it, the anchor not.
        bytes32 highS = bytes32(SECP256K1_N - uint256(s));
        x.signature = abi.encodePacked(r, highS, v == 27 ? uint8(28) : uint8(27));
        assertEq(_reason(x), anchor.SKIP_SIGNATURE());

        x.signature = abi.encodePacked(r, s, v + 2); // v of 29/30
        assertEq(_reason(x), anchor.SKIP_SIGNATURE());

        x.signature = abi.encodePacked(r, bytes32(0), v); // s of zero
        assertEq(_reason(x), anchor.SKIP_SIGNATURE());

        x.signature = abi.encodePacked(r, s); // 64 bytes
        assertEq(_reason(x), anchor.SKIP_SIGNATURE());

        x.signature = abi.encodePacked(r, s, v, uint8(0)); // 66 bytes
        assertEq(_reason(x), anchor.SKIP_SIGNATURE());

        // Signed by somebody who is neither the holder nor a key the holder set.
        assertEq(_reason(_signed(_event(0), KEY_X)), anchor.SKIP_SIGNATURE());

        // And the canonical one still goes through, once.
        x.signature = abi.encodePacked(r, s, v);
        assertEq(_reason(x), anchor.OK());
        assertEq(_reason(x), anchor.SKIP_SEQUENCE());
    }

    function testSkipNotOwner() public {
        // Signed by a, naming a as the owner, after the name moved to b.
        CAWDBPAnchorV4Bound.SignedEvent memory x = _signed(_event(0), KEY_A);
        vm.prank(a);
        names.transferFrom(a, b, 1);
        assertEq(_reason(x), anchor.SKIP_NOT_OWNER());
    }

    function testSkipPayment() public {
        // An unknown kind (6 is WITHDRAW in caw.is, never an event here; 8 and above do not exist).
        CAWDBPAnchorV4Bound.SignedEvent memory x = _event(6);
        assertEq(_reason(_signed(x, KEY_A)), anchor.SKIP_PAYMENT());
        x = _event(8);
        assertEq(_reason(_signed(x, KEY_A)), anchor.SKIP_PAYMENT());

        // LIKE of a name in a collection the anchor does not accept.
        x = _event(1);
        x.auth.receiverContract = address(otherNames);
        x.auth.receiverTokenId = 1;
        assertEq(_reason(_signed(x, KEY_A)), anchor.SKIP_PAYMENT());

        // RECAW of a name that does not exist.
        x = _event(3);
        x.auth.receiverTokenId = 99;
        assertEq(_reason(_signed(x, KEY_A)), anchor.SKIP_PAYMENT());

        // FOLLOW oneself.
        x = _event(4);
        x.auth.receiverTokenId = 1;
        assertEq(_reason(_signed(x, KEY_A)), anchor.SKIP_PAYMENT());

        // A post (or UNLIKE, OTHER) that names a receiver.
        x = _event(0);
        x.auth.receiverContract = address(names);
        x.auth.receiverTokenId = 2;
        assertEq(_reason(_signed(x, KEY_A)), anchor.SKIP_PAYMENT());
        x = _event(2);
        x.auth.receiverTokenId = 2; // contract left empty, token id set
        assertEq(_reason(_signed(x, KEY_A)), anchor.SKIP_PAYMENT());

        // LIKE of one's own post is allowed (only FOLLOW of oneself is refused).
        x = _event(1);
        x.auth.receiverTokenId = 1;
        assertEq(_reason(_signed(x, KEY_A)), anchor.OK());
    }

    function testSkipLowBalanceCountsTheTip() public {
        vm.startPrank(a);
        anchor.withdraw(address(names), 1, 500_000 ether - 5_000 ether); // exactly one post left
        vm.stopPrank();
        CAWDBPAnchorV4Bound.SignedEvent memory x = _event(0);
        x.auth.tip = 1; // the post's 5,000 plus 1 CAW of tip is more than the name has
        assertEq(_reason(_signed(x, KEY_A)), anchor.SKIP_LOW_BALANCE());
        x = _event(0);
        assertEq(_reason(_signed(x, KEY_A)), anchor.OK());
        assertEq(anchor.balanceOf(address(names), 1), 0);
    }

    // ------------------------------------------------------------------ prices

    function testPricesOfFreeAndOtherActions() public {
        (CAWDBPAnchorV4Bound.Price memory p, bool ok) = anchor.priceOf(2, 0); // UNLIKE
        assertTrue(ok);
        assertEq(p.cost + p.toDepositors + p.toReceiver + p.toValidator, 0);
        (p, ok) = anchor.priceOf(5, 3); // UNFOLLOW with a tip: the tip only
        assertTrue(ok);
        assertEq(p.cost, 0);
        assertEq(p.toValidator, 3 * ONE);
        (p, ok) = anchor.priceOf(7, 0); // OTHER without a tip: the 1,000 CAW floor to the validator
        assertEq(p.toValidator, 1_000 * ONE);
        (p, ok) = anchor.priceOf(7, 5); // OTHER with a tip: the tip instead of the floor
        assertEq(p.toValidator, 5 * ONE);
        (, ok) = anchor.priceOf(6, 0);
        assertFalse(ok);

        // An UNLIKE with a tip moves exactly the tip from the signer's name to the validator's.
        uint256 before1 = anchor.balanceOf(address(names), 1);
        uint256 before2 = anchor.balanceOf(address(names), 2);
        CAWDBPAnchorV4Bound.SignedEvent memory x = _event(2);
        x.auth.tip = 7;
        assertEq(_reason(_signed(x, KEY_A)), anchor.OK());
        assertEq(anchor.balanceOf(address(names), 1), before1 - 7 * ONE);
        assertEq(anchor.balanceOf(address(names), 2), before2 + 7 * ONE);
    }

    function testEveryPaidActionKeepsTheBooks() public {
        uint8[6] memory kinds = [0, 1, 2, 3, 4, 7];
        for (uint256 i; i < kinds.length; ++i) {
            CAWDBPAnchorV4Bound.SignedEvent memory x = _event(kinds[i]);
            x.auth.tip = uint64(i);
            assertEq(_reason(_signed(x, KEY_A)), anchor.OK());
            uint256 sum = anchor.balanceRawOf(address(names), 1) + anchor.balanceRawOf(address(names), 2);
            assertEq(sum, anchor.totalCaw() * anchor.BALANCE_SCALE());
            assertEq(anchor.totalCaw(), token.balanceOf(address(anchor)));
        }
    }
}
