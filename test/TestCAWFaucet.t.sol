// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {TestCAWFaucet} from "../src/trial/TestCAWFaucet.sol";

contract TestCAWFaucetTest is Test {
    address internal deployer = makeAddr("deployer");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    TestCAWFaucet internal token;

    function setUp() public {
        vm.warp(1_800_000_000);
        vm.prank(deployer);
        token = new TestCAWFaucet();
    }

    function testNameAndNumbers() public view {
        assertEq(token.name(), "testCAW (no value)");
        assertEq(token.symbol(), "tCAW");
        assertEq(token.decimals(), 18);
        assertEq(token.totalSupply(), 0);
        assertEq(token.minter(), deployer);
        assertEq(token.CLAIM_AMOUNT(), 10_000_000 ether);
        assertEq(token.CLAIM_INTERVAL(), 1 days);
        assertEq(token.nextClaimAt(alice), 0);
    }

    function testClaimOncePerDay() public {
        vm.prank(alice);
        token.claim();
        assertEq(token.balanceOf(alice), 10_000_000 ether);
        assertEq(token.lastClaimAt(alice), block.timestamp);
        uint256 next = block.timestamp + 1 days;
        assertEq(token.nextClaimAt(alice), next);

        vm.warp(next - 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TestCAWFaucet.ClaimTooSoon.selector, next));
        token.claim();

        vm.warp(next);
        vm.prank(alice);
        token.claim();
        assertEq(token.balanceOf(alice), 20_000_000 ether);
    }

    function testEachAccountHasItsOwnDay() public {
        vm.prank(alice);
        token.claim();
        vm.prank(bob);
        token.claim(); // alice's claim does not stop bob
        assertEq(token.balanceOf(bob), 10_000_000 ether);
        assertEq(token.totalSupply(), 20_000_000 ether);
    }

    function testClaimEmitsAndTransfers() public {
        vm.expectEmit(true, false, false, true, address(token));
        emit TestCAWFaucet.Claimed(alice, 10_000_000 ether);
        vm.prank(alice);
        token.claim();
        vm.prank(alice);
        token.transfer(bob, 1 ether);
        assertEq(token.balanceOf(bob), 1 ether);
    }

    function testOnlyTheMinterMints() public {
        vm.prank(deployer);
        token.mint(bob, 5 ether);
        assertEq(token.balanceOf(bob), 5 ether);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TestCAWFaucet.NotMinter.selector, alice));
        token.mint(alice, 5 ether);
    }

    function testFuzzWaitBetweenClaims(uint32 wait) public {
        vm.prank(alice);
        token.claim();
        uint256 next = token.nextClaimAt(alice);
        vm.warp(block.timestamp + wait);
        vm.prank(alice);
        if (wait < 1 days) {
            vm.expectRevert(abi.encodeWithSelector(TestCAWFaucet.ClaimTooSoon.selector, next));
            token.claim();
        } else {
            token.claim();
            assertEq(token.balanceOf(alice), 20_000_000 ether);
        }
    }
}
