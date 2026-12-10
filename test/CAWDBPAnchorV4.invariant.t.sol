// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {CAWDBPAnchorV4} from "../src/CAWDBPAnchorV4.sol";
import {MockIIDPNFT} from "./mocks/MockIIDPNFT.sol";
import {MockCAW} from "./mocks/MockCAW.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice Drives Anchor V4 through random deposits, withdrawals, paid events
///         and name transfers, and keeps its own account of what went in and out.
contract AnchorV4Handler is Test {
    CAWDBPAnchorV4 public immutable anchor;
    MockCAW public immutable caw;
    MockIIDPNFT public immutable names;
    address public immutable validator;
    uint256 public constant VAL = 100;
    uint256 internal constant ONE = 1e18;

    uint256[] public keys; // the people
    uint256[] public tokens; // the names they pass around (the validator's name is apart)

    uint256 public deposited; // wei that went in
    uint256 public withdrawn; // wei that went out
    uint256 public published; // events anchored
    uint256 public strangerWithdrawals; // withdrawals by someone who does not hold the name (must stay 0)
    uint256 public failedFullWithdrawals; // a holder could not take out the whole balance (must stay 0)
    uint256 public calls;

    constructor(CAWDBPAnchorV4 anchor_, MockCAW caw_, MockIIDPNFT names_, address validator_) {
        anchor = anchor_;
        caw = caw_;
        names = names_;
        validator = validator_;
        for (uint256 i; i < 4; ++i) {
            uint256 key = 0xA11CE + i;
            keys.push(key);
            tokens.push(i + 1);
            names_.mint(vm.addr(key), i + 1);
        }
    }

    function tokenCount() external view returns (uint256) {
        return tokens.length;
    }

    function _person(uint256 seed) internal view returns (address who, uint256 key) {
        key = keys[seed % keys.length];
        who = vm.addr(key);
    }

    function _keyOf(address who) internal view returns (uint256) {
        for (uint256 i; i < keys.length; ++i) {
            if (vm.addr(keys[i]) == who) return keys[i];
        }
        revert("unknown holder");
    }

    /// Anyone puts CAW into any name (or the validator's).
    function deposit(uint256 personSeed, uint256 nameSeed, uint256 amount) external {
        ++calls;
        (address who,) = _person(personSeed);
        uint256 tokenId = nameSeed % 5 == 4 ? VAL : tokens[nameSeed % tokens.length];
        amount = bound(amount, 1, 200_000) * ONE + bound(amount, 0, 999);
        caw.mint(who, amount);
        vm.startPrank(who);
        caw.approve(address(anchor), amount);
        anchor.deposit(address(names), tokenId, amount);
        vm.stopPrank();
        deposited += amount;
    }

    /// The holder takes out part (or all) of a name's balance.
    function withdraw(uint256 nameSeed, uint256 part) external {
        ++calls;
        uint256 tokenId = nameSeed % 5 == 4 ? VAL : tokens[nameSeed % tokens.length];
        address holder = names.ownerOf(tokenId);
        uint256 balance = anchor.balanceOf(address(names), tokenId);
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

    /// Someone who does not hold the name tries to take its CAW: it must fail.
    function strangerWithdraw(uint256 personSeed, uint256 nameSeed) external {
        ++calls;
        uint256 tokenId = tokens[nameSeed % tokens.length];
        (address who,) = _person(personSeed);
        if (names.ownerOf(tokenId) == who) return;
        uint256 balance = anchor.balanceOf(address(names), tokenId);
        if (balance == 0) return;
        vm.prank(who);
        try anchor.withdraw(address(names), tokenId, balance) {
            ++strangerWithdrawals;
            withdrawn += balance;
        } catch {}
    }

    /// A name's holder signs one paid event; the validator anchors it.
    function publish(uint256 nameSeed, uint8 actionSeed, uint256 receiverSeed, uint64 tip) external {
        ++calls;
        uint256 tokenId = tokens[nameSeed % tokens.length];
        address holder = names.ownerOf(tokenId);
        uint8[6] memory kinds = [0, 1, 2, 3, 4, 7];
        uint8 action = kinds[actionSeed % 6];
        tip = uint64(bound(tip, 0, 5_000));
        // Usually top the name up first, so that most events are paid (some still find too little).
        if (nameSeed % 3 != 0 && anchor.balanceOf(address(names), tokenId) < 60_000 * ONE) {
            uint256 amount = 100_000 * ONE;
            caw.mint(holder, amount);
            vm.startPrank(holder);
            caw.approve(address(anchor), amount);
            anchor.deposit(address(names), tokenId, amount);
            vm.stopPrank();
            deposited += amount;
        }
        CAWDBPAnchorV4.Auth memory a;
        a.chainId = block.chainid;
        a.nftContract = address(names);
        a.tokenId = tokenId;
        a.ownershipBlock = uint64(block.number);
        a.owner = holder;
        a.sequence = anchor.nextCommitIndex(address(names), tokenId);
        a.previousEventDigest = anchor.lastCommitment(address(names), tokenId);
        a.nonce = keccak256(abi.encode(tokenId, a.sequence));
        a.expiresAt = uint64(block.timestamp + 900);
        a.action = action;
        a.tip = tip;
        if (action == 1 || action == 3 || action == 4) {
            uint256 receiver = tokens[receiverSeed % tokens.length];
            if (action == 4 && receiver == tokenId) {
                receiver = tokens[(receiverSeed % tokens.length + 1) % tokens.length];
            }
            a.receiverContract = address(names);
            a.receiverTokenId = receiver;
        }
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(_keyOf(holder), anchor.eventDigest(a));
        CAWDBPAnchorV4.SignedEvent[] memory batch = new CAWDBPAnchorV4.SignedEvent[](1);
        batch[0] = CAWDBPAnchorV4.SignedEvent({
            auth: a, signature: abi.encodePacked(r, s, v), envelope: abi.encode(tokenId, a.sequence)
        });
        vm.prank(validator);
        uint8[] memory reasons = anchor.publishEvents(address(names), VAL, batch);
        if (reasons[0] == 0) ++published;
    }

    /// A name changes hands; its CAW goes with it.
    function transferName(uint256 nameSeed, uint256 personSeed) external {
        ++calls;
        uint256 tokenId = tokens[nameSeed % tokens.length];
        address holder = names.ownerOf(tokenId);
        (address to,) = _person(personSeed);
        if (to == holder) return;
        vm.prank(holder);
        names.transferFrom(holder, to, tokenId);
    }

    function wait(uint256 seconds_) external {
        ++calls;
        vm.warp(block.timestamp + bound(seconds_, 1, 3 days));
        vm.roll(block.number + 1);
    }
}

/// Rules the deposit box (預け箱) must keep, whatever is done in whatever order.
contract CAWDBPAnchorV4InvariantTest is StdInvariant, Test {
    MockCAW internal caw;
    MockIIDPNFT internal names;
    CAWDBPAnchorV4 internal anchor;
    AnchorV4Handler internal handler;
    address internal validator = makeAddr("validator");

    function setUp() public {
        caw = new MockCAW(18);
        names = new MockIIDPNFT();
        address[] memory collections = new address[](1);
        collections[0] = address(names);
        anchor = new CAWDBPAnchorV4(IERC20(address(caw)), collections);
        handler = new AnchorV4Handler(anchor, caw, names, validator);
        names.mint(validator, handler.VAL());
        vm.warp(1_000_000);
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

    /// The CAW in the contract is exactly what went in minus what went out, and
    /// totalCaw says the same: paid events only move CAW between names.
    /// forge-config: default.invariant.runs = 128
    /// forge-config: default.invariant.depth = 80
    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_tokensMatchTheBooks() public view {
        uint256 held = caw.balanceOf(address(anchor));
        assertEq(held, handler.deposited() - handler.withdrawn(), "CAW in the contract");
        assertEq(anchor.totalCaw(), held, "totalCaw");
    }

    /// All names together never hold more than the contract has: everyone can be paid out.
    /// forge-config: default.invariant.runs = 128
    /// forge-config: default.invariant.depth = 80
    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_namesNeverHoldMoreThanTheContract() public view {
        uint256[] memory list = _names();
        uint256 sum;
        for (uint256 i; i < list.length; ++i) {
            sum += anchor.balanceOf(address(names), list[i]);
        }
        assertLe(sum, caw.balanceOf(address(anchor)), "sum of name balances");
    }

    /// Only a name's holder can take its CAW out, and a holder can always take out all of it.
    /// forge-config: default.invariant.runs = 128
    /// forge-config: default.invariant.depth = 80
    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_onlyHoldersWithdrawAndAlwaysCan() public view {
        assertEq(handler.strangerWithdrawals(), 0, "withdrawn by someone else");
        assertEq(handler.failedFullWithdrawals(), 0, "a holder could not take out everything");
    }

    /// When every holder takes out everything, almost nothing is left behind:
    /// rounding leaves at most a little dust, never real CAW.
    /// forge-config: default.invariant.runs = 128
    /// forge-config: default.invariant.depth = 80
    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_everythingCanBeTakenOut() public {
        uint256 snapshot = vm.snapshotState();
        uint256[] memory list = _names();
        for (uint256 i; i < list.length; ++i) {
            uint256 balance = anchor.balanceOf(address(names), list[i]);
            if (balance == 0) continue;
            vm.prank(names.ownerOf(list[i]));
            anchor.withdraw(address(names), list[i], balance);
        }
        uint256 left = caw.balanceOf(address(anchor));
        // 1e-9 CAW per call is far more than rounding needs, and far less than anything worth having.
        assertLe(left, (handler.calls() + 1) * 1e9, "left behind after everyone took everything");
        vm.revertToState(snapshot);
    }
}
