// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC721Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {MockIIDPNFT} from "./mocks/MockIIDPNFT.sol";

contract MockIIDPNFTTest is Test {
    MockIIDPNFT internal nft;
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    function setUp() public {
        nft = new MockIIDPNFT();
    }

    function test_ImplementsERC721() public view {
        assertTrue(nft.supportsInterface(type(IERC721).interfaceId));
        assertEq(nft.name(), "Mock IIDP");
        assertEq(nft.symbol(), "mIIDP");
    }

    function test_MintIsPermissionlessForTesting() public {
        vm.prank(bob);
        nft.mint(alice, 1);
        assertEq(nft.ownerOf(1), alice);
        assertEq(nft.balanceOf(alice), 1);
    }

    function test_MintRejectsZeroRecipient() public {
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721InvalidReceiver.selector, address(0)));
        nft.mint(address(0), 1);
    }

    function test_MintRejectsDuplicateTokenId() public {
        nft.mint(alice, 1);
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721InvalidSender.selector, address(0)));
        nft.mint(bob, 1);
        assertEq(nft.ownerOf(1), alice);
    }

    function test_OnlyOwnerCanBurn() public {
        nft.mint(alice, 1);
        vm.expectRevert(MockIIDPNFT.NotTokenOwner.selector);
        vm.prank(bob);
        nft.burn(1);
        assertEq(nft.ownerOf(1), alice);
        vm.prank(alice);
        nft.burn(1);
        assertEq(nft.balanceOf(alice), 0);
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, 1));
        nft.ownerOf(1);
    }
}
