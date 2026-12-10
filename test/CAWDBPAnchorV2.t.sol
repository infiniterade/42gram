// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {CAWDBPAnchorV2} from "../src/CAWDBPAnchorV2.sol";
import {MockIIDPNFT} from "./mocks/MockIIDPNFT.sol";

contract AnchorV2Caller {
    function publish(
        CAWDBPAnchorV2 anchor,
        address collection,
        uint256 tokenId,
        uint64 index,
        bytes32 digest,
        bytes calldata envelope
    ) external {
        anchor.publishEvent(collection, tokenId, index, digest, envelope);
    }
}

contract CAWDBPAnchorV2Test is Test {
    MockIIDPNFT internal iidp;
    MockIIDPNFT internal second;
    CAWDBPAnchorV2 internal anchorV2;

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal operator = makeAddr("operator");
    uint256 internal constant TOKEN = 123;

    event EventCommitted(
        address indexed nftContract,
        uint256 indexed tokenId,
        uint64 indexed commitIndex,
        bytes32 eventCommitment
    );

    function setUp() public {
        iidp = new MockIIDPNFT();
        second = new MockIIDPNFT();
        address[] memory collections = new address[](2);
        collections[0] = address(iidp);
        collections[1] = address(second);
        anchorV2 = new CAWDBPAnchorV2(collections);
        iidp.mint(alice, TOKEN);
    }

    function _publishAs(address caller, uint256 token, uint64 index, bytes memory data) internal {
        vm.prank(caller, caller);
        anchorV2.publishEvent(address(iidp), token, index, keccak256(data), data);
    }

    function test_AllowlistAndInitialCounters() public view {
        assertTrue(anchorV2.allowedCollection(address(iidp)));
        assertTrue(anchorV2.allowedCollection(address(second)));
        assertFalse(anchorV2.allowedCollection(address(0xBAD)));
        assertEq(anchorV2.nextCommitIndex(address(iidp), TOKEN), 0);
        assertEq(anchorV2.MAX_ENVELOPE_BYTES(), 8192);
    }

    function test_ConstructorRejectsEmptyCollectionSet() public {
        address[] memory collections = new address[](0);
        vm.expectRevert(CAWDBPAnchorV2.EmptyCollectionList.selector);
        new CAWDBPAnchorV2(collections);
    }

    function test_ConstructorRejectsZeroAddress() public {
        address[] memory collections = new address[](1);
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV2.InvalidCollection.selector, address(0)));
        new CAWDBPAnchorV2(collections);
    }

    function test_ConstructorRejectsEOACollection() public {
        address[] memory collections = new address[](1);
        collections[0] = alice;
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV2.InvalidCollection.selector, alice));
        new CAWDBPAnchorV2(collections);
    }

    function test_ConstructorRejectsDuplicate() public {
        address[] memory collections = new address[](2);
        collections[0] = address(iidp);
        collections[1] = address(iidp);
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV2.DuplicateCollection.selector, address(iidp)));
        new CAWDBPAnchorV2(collections);
    }

    function test_EmitsCanonicalEventAndIncrementsCounter() public {
        bytes memory data = hex"a100";
        vm.expectEmit(true, true, true, true, address(anchorV2));
        emit EventCommitted(address(iidp), TOKEN, 0, keccak256(data));
        _publishAs(alice, TOKEN, 0, data);
        assertEq(anchorV2.nextCommitIndex(address(iidp), TOKEN), 1);
    }

    function test_AppendOnlyCommitIndices() public {
        _publishAs(alice, TOKEN, 0, hex"01");
        _publishAs(alice, TOKEN, 1, hex"02");
        _publishAs(alice, TOKEN, 2, hex"03");
        assertEq(anchorV2.nextCommitIndex(address(iidp), TOKEN), 3);
    }

    function test_TransferReassignsAuthorityKeepsCommitIndex() public {
        _publishAs(alice, TOKEN, 0, hex"01");
        vm.prank(alice);
        iidp.transferFrom(alice, bob, TOKEN);

        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV2.NotTokenOwner.selector, bob, alice));
        vm.prank(alice, alice);
        anchorV2.publishEvent(address(iidp), TOKEN, 1, keccak256(hex"02"), hex"02");

        _publishAs(bob, TOKEN, 1, hex"03");
        assertEq(anchorV2.nextCommitIndex(address(iidp), TOKEN), 2);
    }

    function test_TransferAtoBtoAContinuesCounterWithoutRevivingOldAuthority() public {
        _publishAs(alice, TOKEN, 0, hex"01");
        vm.prank(alice);
        iidp.transferFrom(alice, bob, TOKEN);
        _publishAs(bob, TOKEN, 1, hex"02");
        vm.prank(bob);
        iidp.transferFrom(bob, alice, TOKEN);
        _publishAs(alice, TOKEN, 2, hex"03");
        assertEq(anchorV2.nextCommitIndex(address(iidp), TOKEN), 3);
    }

    function test_RevertsUnlistedCollection() public {
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV2.CollectionNotAllowed.selector, address(0xBAD)));
        vm.prank(alice, alice);
        anchorV2.publishEvent(address(0xBAD), TOKEN, 0, keccak256(hex"01"), hex"01");
    }

    function test_RevertsWrongOwner() public {
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV2.NotTokenOwner.selector, alice, bob));
        vm.prank(bob, bob);
        anchorV2.publishEvent(address(iidp), TOKEN, 0, keccak256(hex"01"), hex"01");
    }

    function test_OperatorApprovalDoesNotConferPublishRight() public {
        vm.prank(alice);
        iidp.setApprovalForAll(operator, true);
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV2.NotTokenOwner.selector, alice, operator));
        vm.prank(operator, operator);
        anchorV2.publishEvent(address(iidp), TOKEN, 0, keccak256(hex"01"), hex"01");
    }

    function test_RevertsEmptyEnvelopeWithoutAdvancingCounter() public {
        bytes memory data = "";
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV2.InvalidEnvelopeLength.selector, 0));
        vm.prank(alice, alice);
        anchorV2.publishEvent(address(iidp), TOKEN, 0, keccak256(data), data);
        assertEq(anchorV2.nextCommitIndex(address(iidp), TOKEN), 0);
    }

    function test_RevertsOversizedEnvelope() public {
        bytes memory data = new bytes(8193);
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV2.InvalidEnvelopeLength.selector, 8193));
        vm.prank(alice, alice);
        anchorV2.publishEvent(address(iidp), TOKEN, 0, keccak256(data), data);
    }

    function test_AllowsEnvelopeAtMaximumLength() public {
        bytes memory data = new bytes(8192);
        _publishAs(alice, TOKEN, 0, data);
        assertEq(anchorV2.nextCommitIndex(address(iidp), TOKEN), 1);
    }

    function test_RevertsWrongCommitment() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                CAWDBPAnchorV2.CommitmentMismatch.selector, bytes32(uint256(1)), keccak256(hex"01")
            )
        );
        vm.prank(alice, alice);
        anchorV2.publishEvent(address(iidp), TOKEN, 0, bytes32(uint256(1)), hex"01");
        assertEq(anchorV2.nextCommitIndex(address(iidp), TOKEN), 0);
    }

    function test_RevertsWrongCommitIndex() public {
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV2.CommitIndexMismatch.selector, 0, 1));
        vm.prank(alice, alice);
        anchorV2.publishEvent(address(iidp), TOKEN, 1, keccak256(hex"01"), hex"01");
    }

    function test_RevertsStaleCommitIndex() public {
        _publishAs(alice, TOKEN, 0, hex"01");
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV2.CommitIndexMismatch.selector, 1, 0));
        vm.prank(alice, alice);
        anchorV2.publishEvent(address(iidp), TOKEN, 0, keccak256(hex"01"), hex"01");
    }

    function test_ContractForwarderCannotPublish() public {
        AnchorV2Caller forwarder = new AnchorV2Caller();
        vm.expectRevert(CAWDBPAnchorV2.DirectEOAOnly.selector);
        vm.prank(alice, alice);
        forwarder.publish(anchorV2, address(iidp), TOKEN, 0, keccak256(hex"01"), hex"01");
    }

    function test_BurnRetainsCounterAndBlocksSubsequentPublish() public {
        _publishAs(alice, TOKEN, 0, hex"01");
        vm.prank(alice);
        iidp.burn(TOKEN);
        vm.expectRevert();
        vm.prank(alice, alice);
        anchorV2.publishEvent(address(iidp), TOKEN, 1, keccak256(hex"02"), hex"02");
        assertEq(anchorV2.nextCommitIndex(address(iidp), TOKEN), 1);
    }

    function test_RemintSameTokenDoesNotResetHistory() public {
        _publishAs(alice, TOKEN, 0, hex"01");
        vm.prank(alice);
        iidp.burn(TOKEN);
        iidp.mint(bob, TOKEN);
        _publishAs(bob, TOKEN, 1, hex"02");
        assertEq(anchorV2.nextCommitIndex(address(iidp), TOKEN), 2);
    }

    function test_CountersAreIndependentByCollectionAndToken() public {
        iidp.mint(alice, TOKEN + 1);
        second.mint(alice, TOKEN);
        _publishAs(alice, TOKEN, 0, hex"01");
        _publishAs(alice, TOKEN + 1, 0, hex"01");
        vm.prank(alice, alice);
        second.ownerOf(TOKEN);
        vm.prank(alice, alice);
        anchorV2.publishEvent(address(second), TOKEN, 0, keccak256(hex"01"), hex"01");
        assertEq(anchorV2.nextCommitIndex(address(iidp), TOKEN), 1);
        assertEq(anchorV2.nextCommitIndex(address(iidp), TOKEN + 1), 1);
        assertEq(anchorV2.nextCommitIndex(address(second), TOKEN), 1);
    }

    function test_InvalidCBORMayConsumeCounter_ValidationIsOffChain() public {
        _publishAs(alice, TOKEN, 0, hex"ff");
        assertEq(anchorV2.nextCommitIndex(address(iidp), TOKEN), 1);
    }

    function test_SelectorMatchesAWP0001() public pure {
        assertEq(uint32(CAWDBPAnchorV2.publishEvent.selector), uint32(0xbde5653d));
        assertEq(
            keccak256("EventCommitted(address,uint256,uint64,bytes32)"),
            bytes32(0x326d62b787570198bc1dca337deaa9e2f6dee95f9be61e29b42429be890d6eac)
        );
    }

    function testFuzz_PublishNonemptyEnvelope(bytes memory data) public {
        vm.assume(data.length > 0 && data.length <= 8192);
        _publishAs(alice, TOKEN, 0, data);
        assertEq(anchorV2.nextCommitIndex(address(iidp), TOKEN), 1);
    }

    function testFuzz_RejectWrongCommitment(bytes memory data, bytes32 incorrect) public {
        vm.assume(data.length > 0 && data.length <= 8192 && incorrect != keccak256(data));
        vm.expectRevert(
            abi.encodeWithSelector(CAWDBPAnchorV2.CommitmentMismatch.selector, incorrect, keccak256(data))
        );
        vm.prank(alice, alice);
        anchorV2.publishEvent(address(iidp), TOKEN, 0, incorrect, data);
    }

    function testFuzz_RejectWrongCounter(uint64 index) public {
        vm.assume(index != 0);
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV2.CommitIndexMismatch.selector, 0, index));
        vm.prank(alice, alice);
        anchorV2.publishEvent(address(iidp), TOKEN, index, keccak256(hex"01"), hex"01");
    }
}
