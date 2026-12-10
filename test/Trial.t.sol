// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CawNames} from "../src/CawNames.sol";
import {CAWDBPAnchorV2} from "../src/CAWDBPAnchorV2.sol";
import {TestCAW} from "../src/trial/TestCAW.sol";
import {TrialCawNames} from "../src/trial/TrialCawNames.sol";

contract TrialTest is Test {
    address internal constant BURN = 0x000000000000000000000000000000000000dEaD;
    address internal deployer = makeAddr("deployer");
    address internal friend = makeAddr("friend");
    address internal stranger = makeAddr("stranger");
    TestCAW internal token;
    TrialCawNames internal names;

    function setUp() public {
        vm.startPrank(deployer);
        token = new TestCAW();
        names = new TrialCawNames(IERC20(address(token)), "");
        vm.stopPrank();
    }

    function test_TestCawSaysItIsATestAndHasEighteenDecimals() public view {
        assertEq(token.name(), "testCAW (no value)");
        assertEq(token.symbol(), "tCAW");
        assertEq(token.decimals(), 18);
        assertEq(token.minter(), deployer);
        assertEq(token.totalSupply(), 0);
    }

    function test_OnlyTheDeployerCreatesTestCaw() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(TestCAW.NotMinter.selector, stranger));
        token.mint(stranger, 1);

        vm.prank(deployer);
        token.mint(friend, 5e18);
        assertEq(token.balanceOf(friend), 5e18);

        // Holding testCAW does not let anyone create more.
        vm.prank(friend);
        vm.expectRevert(abi.encodeWithSelector(TestCAW.NotMinter.selector, friend));
        token.mint(friend, 1);
    }

    function testFuzz_NobodyElseCreatesTestCaw(address caller, address to, uint256 amount) public {
        vm.assume(caller != deployer);
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(TestCAW.NotMinter.selector, caller));
        token.mint(to, amount);
    }

    function test_TrialNamesAreLabelledAsATest() public view {
        assertEq(names.name(), "CAW NAME TEST");
        assertEq(names.symbol(), "tcawNAME");
        assertEq(address(names.caw()), address(token));
        assertEq(names.mark(), "");
        assertEq(names.totalMinted(), 0);
    }

    function test_TrialNamesFollowTheCawNamesRules() public {
        uint256 price = names.priceOf(8);
        assertEq(price, 1_000_000e18);
        vm.prank(deployer);
        token.mint(friend, price);

        vm.startPrank(friend);
        token.approve(address(names), price);
        uint256 id = names.mint("mineoshi");
        vm.stopPrank();

        assertEq(id, 1);
        assertEq(names.ownerOf(1), friend);
        assertEq(names.nameOf(1), "mineoshi");
        assertEq(names.idOf("mineoshi"), 1);
        assertEq(token.balanceOf(friend), 0);
        assertEq(token.balanceOf(BURN), price);

        // Same name again, and anyone without testCAW, are refused.
        vm.prank(deployer);
        token.mint(stranger, price);
        vm.startPrank(stranger);
        token.approve(address(names), price);
        vm.expectRevert(abi.encodeWithSelector(CawNames.NameTaken.selector, 1));
        names.mint("mineoshi");
        vm.expectRevert(CawNames.InvalidName.selector);
        names.mint("Mineoshi");
        vm.stopPrank();
    }

    function test_WithoutTestCawNoNameCanBeMinted() public {
        vm.startPrank(stranger);
        token.approve(address(names), type(uint256).max);
        vm.expectRevert();
        names.mint("freename");
        vm.stopPrank();
        assertEq(names.totalMinted(), 0);
    }

    function test_TrialAnchorAcceptsOnlyTheTrialNames() public {
        address[] memory list = new address[](1);
        list[0] = address(names);
        CAWDBPAnchorV2 anchor = new CAWDBPAnchorV2(list);
        assertTrue(anchor.allowedCollection(address(names)));
        assertFalse(anchor.allowedCollection(address(token)));
        assertFalse(anchor.allowedCollection(0x2B8878725CC7906FADb40D315A97B68C4AF95040));
    }
}
