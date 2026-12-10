// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC721Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {CAWDBPAnchor} from "../src/CAWDBPAnchor.sol";
import {MockIIDPNFT} from "./mocks/MockIIDPNFT.sol";

contract CAWDBPAnchorTest is Test {
    MockIIDPNFT internal nft;
    CAWDBPAnchor internal registry;
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal operator = makeAddr("operator");
    uint256 internal constant TOKEN_ID = 1;
    bytes32 internal constant HASH_A = keccak256("document A");
    bytes32 internal constant HASH_B = keccak256("document B");

    event DocumentAnchored(
        uint256 indexed tokenId,
        uint256 indexed index,
        address indexed submitter,
        bytes32 documentHash,
        uint256 timestamp
    );

    function setUp() public {
        nft = new MockIIDPNFT();
        registry = new CAWDBPAnchor(address(nft));
        nft.mint(alice, TOKEN_ID);
    }

    function test_ConstructorStoresIIDP() public view {
        assertEq(address(registry.iidp()), address(nft));
    }

    function test_ConstructorRejectsZeroAddress() public {
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchor.InvalidIIDPContract.selector, address(0)));
        new CAWDBPAnchor(address(0));
    }

    function test_ConstructorRejectsEOA() public {
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchor.InvalidIIDPContract.selector, alice));
        new CAWDBPAnchor(alice);
    }

    function test_OwnerCanAnchorAndReadRecord() public {
        vm.warp(1_800_000_000);
        vm.prank(alice);
        uint256 index = registry.anchor(TOKEN_ID, HASH_A);

        assertEq(index, 0);
        assertEq(registry.anchorCount(TOKEN_ID), 1);
        assertTrue(registry.isAnchored(TOKEN_ID, HASH_A));
        _assertRecord(TOKEN_ID, 0, HASH_A, alice, 1_800_000_000);
    }

    function test_EmitsCompleteAnchorEvent() public {
        vm.warp(1234);
        vm.expectEmit(true, true, true, true, address(registry));
        emit DocumentAnchored(TOKEN_ID, 0, alice, HASH_A, 1234);
        vm.prank(alice);
        registry.anchor(TOKEN_ID, HASH_A);
    }

    function test_EntriesAppendWithoutOverwriting() public {
        vm.warp(100);
        vm.prank(alice);
        registry.anchor(TOKEN_ID, HASH_A);
        vm.warp(200);
        vm.prank(alice);
        assertEq(registry.anchor(TOKEN_ID, HASH_B), 1);

        assertEq(registry.anchorCount(TOKEN_ID), 2);
        _assertRecord(TOKEN_ID, 0, HASH_A, alice, 100);
        _assertRecord(TOKEN_ID, 1, HASH_B, alice, 200);
    }

    function test_RejectsNonOwnerWithoutChangingState() public {
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchor.NotTokenOwner.selector, TOKEN_ID, bob));
        vm.prank(bob);
        registry.anchor(TOKEN_ID, HASH_A);
        _assertEmpty(TOKEN_ID, HASH_A);
    }

    function test_RejectsZeroHash() public {
        vm.expectRevert(CAWDBPAnchor.EmptyDocumentHash.selector);
        vm.prank(alice);
        registry.anchor(TOKEN_ID, bytes32(0));
        _assertEmpty(TOKEN_ID, bytes32(0));
    }

    function test_RejectsDuplicateWithoutChangingHistory() public {
        vm.warp(100);
        vm.prank(alice);
        registry.anchor(TOKEN_ID, HASH_A);
        vm.warp(200);
        vm.expectRevert(
            abi.encodeWithSelector(CAWDBPAnchor.DocumentAlreadyAnchored.selector, TOKEN_ID, HASH_A)
        );
        vm.prank(alice);
        registry.anchor(TOKEN_ID, HASH_A);
        assertEq(registry.anchorCount(TOKEN_ID), 1);
        _assertRecord(TOKEN_ID, 0, HASH_A, alice, 100);
    }

    function test_RejectsNonexistentToken() public {
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, 999));
        vm.prank(alice);
        registry.anchor(999, HASH_A);
        _assertEmpty(999, HASH_A);
    }

    function test_ApprovedAddressCannotAnchor() public {
        vm.prank(alice);
        nft.approve(operator, TOKEN_ID);
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchor.NotTokenOwner.selector, TOKEN_ID, operator));
        vm.prank(operator);
        registry.anchor(TOKEN_ID, HASH_A);
        _assertEmpty(TOKEN_ID, HASH_A);
    }

    function test_ApprovedOperatorCannotAnchor() public {
        vm.prank(alice);
        nft.setApprovalForAll(operator, true);
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchor.NotTokenOwner.selector, TOKEN_ID, operator));
        vm.prank(operator);
        registry.anchor(TOKEN_ID, HASH_A);
        _assertEmpty(TOKEN_ID, HASH_A);
    }

    function test_OwningAnotherTokenDoesNotGrantAccess() public {
        nft.mint(bob, 2);
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchor.NotTokenOwner.selector, TOKEN_ID, bob));
        vm.prank(bob);
        registry.anchor(TOKEN_ID, HASH_A);
        _assertEmpty(TOKEN_ID, HASH_A);
    }

    function test_TransferMovesAuthorityAndPreservesHistory() public {
        vm.warp(100);
        vm.prank(alice);
        registry.anchor(TOKEN_ID, HASH_A);
        vm.prank(alice);
        nft.transferFrom(alice, bob, TOKEN_ID);

        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchor.NotTokenOwner.selector, TOKEN_ID, alice));
        vm.prank(alice);
        registry.anchor(TOKEN_ID, HASH_B);

        vm.warp(200);
        vm.prank(bob);
        assertEq(registry.anchor(TOKEN_ID, HASH_B), 1);
        _assertRecord(TOKEN_ID, 0, HASH_A, alice, 100);
        _assertRecord(TOKEN_ID, 1, HASH_B, bob, 200);
    }

    function test_NewOwnerCannotRepeatPreviousHash() public {
        vm.startPrank(alice);
        registry.anchor(TOKEN_ID, HASH_A);
        nft.transferFrom(alice, bob, TOKEN_ID);
        vm.stopPrank();
        vm.expectRevert(
            abi.encodeWithSelector(CAWDBPAnchor.DocumentAlreadyAnchored.selector, TOKEN_ID, HASH_A)
        );
        vm.prank(bob);
        registry.anchor(TOKEN_ID, HASH_A);
        assertEq(registry.anchorCount(TOKEN_ID), 1);
    }

    function test_SameHashAllowedForDifferentTokens() public {
        nft.mint(bob, 2);
        vm.prank(alice);
        registry.anchor(TOKEN_ID, HASH_A);
        vm.prank(bob);
        registry.anchor(2, HASH_A);
        assertEq(registry.anchorCount(TOKEN_ID), 1);
        assertEq(registry.anchorCount(2), 1);
        assertTrue(registry.isAnchored(2, HASH_A));
        assertFalse(registry.isAnchored(2, HASH_B));
    }

    function test_BurnPreservesHistoryAndBlocksNewEntries() public {
        vm.warp(100);
        vm.startPrank(alice);
        registry.anchor(TOKEN_ID, HASH_A);
        nft.burn(TOKEN_ID);
        vm.stopPrank();
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, TOKEN_ID));
        vm.prank(alice);
        registry.anchor(TOKEN_ID, HASH_B);
        assertEq(registry.anchorCount(TOKEN_ID), 1);
        assertTrue(registry.isAnchored(TOKEN_ID, HASH_A));
        assertFalse(registry.isAnchored(TOKEN_ID, HASH_B));
        _assertRecord(TOKEN_ID, 0, HASH_A, alice, 100);
    }

    function test_RemintDoesNotResetTokenHistory() public {
        vm.warp(100);
        vm.startPrank(alice);
        registry.anchor(TOKEN_ID, HASH_A);
        nft.burn(TOKEN_ID);
        vm.stopPrank();
        nft.mint(bob, TOKEN_ID);
        vm.warp(200);
        vm.prank(bob);
        assertEq(registry.anchor(TOKEN_ID, HASH_B), 1);
        _assertRecord(TOKEN_ID, 0, HASH_A, alice, 100);
        _assertRecord(TOKEN_ID, 1, HASH_B, bob, 200);
    }

    function test_MissingHistoryIsEmpty() public view {
        _assertEmpty(999, HASH_A);
    }

    function test_GetAnchorRejectsMissingHistory() public {
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchor.AnchorNotFound.selector, 999, 0));
        registry.getAnchor(999, 0);
    }

    function test_GetAnchorRejectsOutOfBoundsIndex() public {
        vm.prank(alice);
        registry.anchor(TOKEN_ID, HASH_A);
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchor.AnchorNotFound.selector, TOKEN_ID, 1));
        registry.getAnchor(TOKEN_ID, 1);
    }

    function testFuzz_OwnerCanAnchorNonzeroHash(bytes32 documentHash, uint64 timestamp) public {
        vm.assume(documentHash != bytes32(0));
        vm.warp(timestamp);
        vm.prank(alice);
        assertEq(registry.anchor(TOKEN_ID, documentHash), 0);
        _assertRecord(TOKEN_ID, 0, documentHash, alice, timestamp);
        assertTrue(registry.isAnchored(TOKEN_ID, documentHash));
    }

    function testFuzz_NonOwnersCannotAnchor(address caller, bytes32 documentHash) public {
        vm.assume(caller != alice && documentHash != bytes32(0));
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchor.NotTokenOwner.selector, TOKEN_ID, caller));
        vm.prank(caller);
        registry.anchor(TOKEN_ID, documentHash);
        _assertEmpty(TOKEN_ID, documentHash);
    }

    function testFuzz_TokenIdsHaveIndependentHistories(uint256 tokenId) public {
        vm.assume(tokenId != TOKEN_ID);
        nft.mint(bob, tokenId);
        vm.prank(alice);
        registry.anchor(TOKEN_ID, HASH_A);
        _assertEmpty(tokenId, HASH_A);
        vm.prank(bob);
        registry.anchor(tokenId, HASH_A);
        assertEq(registry.anchorCount(tokenId), 1);
        assertEq(registry.anchorCount(TOKEN_ID), 1);
    }

    function testFuzz_HistoryIsAppendOnlyAcrossTransfers(bytes32 seed, uint8 count) public {
        uint256 length = bound(uint256(count), 1, 32);
        address owner = alice;
        for (uint256 i; i < length; ++i) {
            bytes32 documentHash = keccak256(abi.encode(seed, i));
            vm.assume(documentHash != bytes32(0));
            vm.warp(1000 + i);
            vm.prank(owner);
            assertEq(registry.anchor(TOKEN_ID, documentHash), i);
            address nextOwner = owner == alice ? bob : alice;
            vm.prank(owner);
            nft.transferFrom(owner, nextOwner, TOKEN_ID);
            owner = nextOwner;
        }
        assertEq(registry.anchorCount(TOKEN_ID), length);
        for (uint256 i; i < length; ++i) {
            bytes32 documentHash = keccak256(abi.encode(seed, i));
            _assertRecord(TOKEN_ID, i, documentHash, i % 2 == 0 ? alice : bob, 1000 + i);
            assertTrue(registry.isAnchored(TOKEN_ID, documentHash));
        }
    }

    function _assertRecord(
        uint256 tokenId,
        uint256 index,
        bytes32 documentHash,
        address submitter,
        uint256 timestamp
    ) internal view {
        CAWDBPAnchor.AnchorRecord memory record = registry.getAnchor(tokenId, index);
        assertEq(record.documentHash, documentHash);
        assertEq(record.submitter, submitter);
        assertEq(record.timestamp, timestamp);
    }

    function _assertEmpty(uint256 tokenId, bytes32 documentHash) internal view {
        assertEq(registry.anchorCount(tokenId), 0);
        assertFalse(registry.isAnchored(tokenId, documentHash));
    }
}
