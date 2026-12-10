// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {Test, Vm} from "forge-std/Test.sol";
import {CAWDBPAnchorV3} from "../src/CAWDBPAnchorV3.sol";
import {MockIIDPNFT} from "./mocks/MockIIDPNFT.sol";

contract CAWDBPAnchorV3Test is Test {
    MockIIDPNFT internal names;
    MockIIDPNFT internal other;
    CAWDBPAnchorV3 internal anchor;

    uint256 internal aliceKey = 0xA11CE;
    uint256 internal bobKey = 0xB0B;
    address internal alice;
    address internal bob;
    address internal validator = makeAddr("validator");
    uint256 internal constant TOKEN = 7;
    uint256 internal constant HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    uint256 internal constant N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141;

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
        names = new MockIIDPNFT();
        other = new MockIIDPNFT();
        address[] memory collections = new address[](1);
        collections[0] = address(names);
        anchor = new CAWDBPAnchorV3(collections);
        names.mint(alice, TOKEN);
        other.mint(alice, TOKEN);
        vm.warp(1_000_000);
    }

    function _auth(address owner, uint64 sequence) internal view returns (CAWDBPAnchorV3.Auth memory a) {
        a = CAWDBPAnchorV3.Auth({
            chainId: block.chainid,
            nftContract: address(names),
            tokenId: TOKEN,
            transferRevision: 0,
            ownershipBlock: uint64(block.number),
            ownershipBlockHash: bytes32(uint256(1)),
            owner: owner,
            sequence: sequence,
            previousEventDigest: bytes32(0),
            nonce: keccak256(abi.encode(owner, sequence)),
            expiresAt: uint64(block.timestamp + 900),
            bodyDigest: keccak256(abi.encode("body", sequence))
        });
    }

    function _sign(uint256 key, CAWDBPAnchorV3.Auth memory a) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, this.digestOf(a));
        return abi.encodePacked(r, s, v);
    }

    function digestOf(CAWDBPAnchorV3.Auth calldata a) external view returns (bytes32) {
        return anchor.eventDigest(a);
    }

    function _event(uint256 key, CAWDBPAnchorV3.Auth memory a, bytes memory envelope)
        internal
        view
        returns (CAWDBPAnchorV3.SignedEvent memory)
    {
        return CAWDBPAnchorV3.SignedEvent({auth: a, signature: _sign(key, a), envelope: envelope});
    }

    function _one(CAWDBPAnchorV3.SignedEvent memory e)
        internal
        pure
        returns (CAWDBPAnchorV3.SignedEvent[] memory list)
    {
        list = new CAWDBPAnchorV3.SignedEvent[](1);
        list[0] = e;
    }

    function test_DigestIsEip712OfTheIndexerType() public view {
        CAWDBPAnchorV3.Auth memory a = _auth(alice, 0);
        bytes32 domain = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("CAWDBProtocol"),
                keccak256("1"),
                block.chainid,
                address(anchor)
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256(
                    "CAWDBEvent(uint256 chainId,address nftContract,uint256 tokenId,uint64 transferRevision,uint64 ownershipBlock,bytes32 ownershipBlockHash,address owner,uint64 sequence,bytes32 previousEventDigest,bytes32 nonce,uint64 expiresAt,bytes32 bodyDigest)"
                ),
                a.chainId,
                a.nftContract,
                a.tokenId,
                a.transferRevision,
                a.ownershipBlock,
                a.ownershipBlockHash,
                a.owner,
                a.sequence,
                a.previousEventDigest,
                a.nonce,
                a.expiresAt,
                a.bodyDigest
            )
        );
        assertEq(this.digestOf(a), keccak256(abi.encodePacked("\x19\x01", domain, structHash)));
    }

    function test_AnyoneMayPublishTheOwnersSignedEvent() public {
        bytes memory envelope = hex"a1617601";
        CAWDBPAnchorV3.SignedEvent memory e = _event(aliceKey, _auth(alice, 0), envelope);
        assertEq(anchor.checkEvent(e), 0);
        vm.expectEmit(true, true, true, true, address(anchor));
        emit EventCommitted(address(names), TOKEN, 0, keccak256(envelope));
        vm.prank(validator);
        assertEq(anchor.publishEvents(_one(e)), 1);
        assertEq(anchor.nextCommitIndex(address(names), TOKEN), 1);
    }

    function test_ABatchKeepsGoodEventsAndSkipsBadOnesWithAReason() public {
        names.mint(bob, 8);
        CAWDBPAnchorV3.SignedEvent[] memory batch = new CAWDBPAnchorV3.SignedEvent[](3);
        batch[0] = _event(aliceKey, _auth(alice, 0), hex"01");
        // Bob signs as if he were Alice.
        batch[1] = _event(bobKey, _auth(alice, 1), hex"02");
        CAWDBPAnchorV3.Auth memory b = _auth(bob, 0);
        b.tokenId = 8;
        batch[2] = _event(bobKey, b, hex"03");
        vm.expectEmit(true, true, true, true, address(anchor));
        emit EventCommitted(address(names), TOKEN, 0, keccak256(hex"01"));
        vm.expectEmit(true, false, false, true, address(anchor));
        emit EventSkipped(1, keccak256(hex"02"), anchor.SKIP_SIGNATURE());
        vm.expectEmit(true, true, true, true, address(anchor));
        emit EventCommitted(address(names), 8, 0, keccak256(hex"03"));
        vm.prank(validator);
        assertEq(anchor.publishEvents(batch), 2);
        assertEq(anchor.nextCommitIndex(address(names), TOKEN), 1);
        assertEq(anchor.nextCommitIndex(address(names), 8), 1);
    }

    function test_SkipReasons() public view {
        CAWDBPAnchorV3.Auth memory a;

        a = _auth(alice, 0);
        a.nftContract = address(other);
        assertEq(anchor.checkEvent(_event(aliceKey, a, hex"01")), anchor.SKIP_COLLECTION());

        a = _auth(alice, 0);
        a.chainId = block.chainid + 1;
        assertEq(anchor.checkEvent(_event(aliceKey, a, hex"01")), anchor.SKIP_CHAIN());

        a = _auth(alice, 0);
        a.expiresAt = uint64(block.timestamp - 1);
        assertEq(anchor.checkEvent(_event(aliceKey, a, hex"01")), anchor.SKIP_EXPIRED());
        a.expiresAt = uint64(block.timestamp);
        assertEq(anchor.checkEvent(_event(aliceKey, a, hex"01")), 0);

        a = _auth(alice, 0);
        assertEq(anchor.checkEvent(_event(aliceKey, a, "")), anchor.SKIP_ENVELOPE());
        assertEq(anchor.checkEvent(_event(aliceKey, a, new bytes(8193))), anchor.SKIP_ENVELOPE());
        assertEq(anchor.checkEvent(_event(aliceKey, a, new bytes(8192))), 0);

        // A changed field after signing.
        CAWDBPAnchorV3.SignedEvent memory e = _event(aliceKey, a, hex"01");
        e.auth.bodyDigest = bytes32(uint256(2));
        assertEq(anchor.checkEvent(e), anchor.SKIP_SIGNATURE());
    }

    function test_OnlyTheCurrentOwnerCounts() public {
        CAWDBPAnchorV3.SignedEvent memory e = _event(aliceKey, _auth(alice, 0), hex"01");
        vm.prank(alice);
        names.transferFrom(alice, bob, TOKEN);
        assertEq(anchor.checkEvent(e), anchor.SKIP_NOT_OWNER());
        vm.prank(bob);
        names.burn(TOKEN);
        assertEq(anchor.checkEvent(e), anchor.SKIP_NOT_OWNER());
        vm.prank(validator);
        assertEq(anchor.publishEvents(_one(e)), 0);
        assertEq(anchor.nextCommitIndex(address(names), TOKEN), 0);
    }

    function test_OnlyCanonicalSignatures() public view {
        CAWDBPAnchorV3.Auth memory a = _auth(alice, 0);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(aliceKey, this.digestOf(a));
        CAWDBPAnchorV3.SignedEvent memory e =
            CAWDBPAnchorV3.SignedEvent({auth: a, signature: "", envelope: hex"01"});
        e.signature = abi.encodePacked(r, s, v);
        assertEq(anchor.checkEvent(e), 0);
        // The same signature with high s (and the other v) recovers the same key; not accepted.
        e.signature = abi.encodePacked(r, bytes32(N - uint256(s)), v == 27 ? uint8(28) : uint8(27));
        assertGt(N - uint256(s), HALF_N);
        assertEq(anchor.checkEvent(e), anchor.SKIP_SIGNATURE());
        e.signature = abi.encodePacked(r, s, v - 27);
        assertEq(anchor.checkEvent(e), anchor.SKIP_SIGNATURE());
        e.signature = abi.encodePacked(r, s);
        assertEq(anchor.checkEvent(e), anchor.SKIP_SIGNATURE());
    }

    function test_CommitIndexCountsAnchoredEventsOnly() public {
        CAWDBPAnchorV3.SignedEvent[] memory batch = new CAWDBPAnchorV3.SignedEvent[](3);
        batch[0] = _event(aliceKey, _auth(alice, 0), hex"01");
        batch[1] = _event(bobKey, _auth(alice, 1), hex"02");
        batch[2] = _event(aliceKey, _auth(alice, 1), hex"03");
        vm.recordLogs();
        anchor.publishEvents(batch);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 3);
        assertEq(uint256(logs[0].topics[3]), 0);
        assertEq(logs[1].topics[0], keccak256("EventSkipped(uint256,bytes32,uint8)"));
        assertEq(uint256(logs[2].topics[3]), 1);
        assertEq(anchor.nextCommitIndex(address(names), TOKEN), 2);
    }

    function test_BatchLimits() public {
        CAWDBPAnchorV3.SignedEvent[] memory none = new CAWDBPAnchorV3.SignedEvent[](0);
        vm.expectRevert(CAWDBPAnchorV3.EmptyBatch.selector);
        anchor.publishEvents(none);
        CAWDBPAnchorV3.SignedEvent[] memory many = new CAWDBPAnchorV3.SignedEvent[](257);
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV3.BatchTooLarge.selector, 257));
        anchor.publishEvents(many);
    }

    function test_ConstructorRules() public {
        address[] memory none = new address[](0);
        vm.expectRevert(CAWDBPAnchorV3.EmptyCollectionList.selector);
        new CAWDBPAnchorV3(none);
        address[] memory eoa = new address[](1);
        eoa[0] = alice;
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV3.InvalidCollection.selector, alice));
        new CAWDBPAnchorV3(eoa);
        address[] memory twice = new address[](2);
        twice[0] = address(names);
        twice[1] = address(names);
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV3.DuplicateCollection.selector, address(names)));
        new CAWDBPAnchorV3(twice);
    }

    function test_GasPerEventInABatch() public {
        uint256 n = 20;
        CAWDBPAnchorV3.SignedEvent[] memory batch = new CAWDBPAnchorV3.SignedEvent[](n);
        bytes memory envelope = new bytes(600);
        for (uint256 i; i < n; ++i) {
            envelope[0] = bytes1(uint8(i));
            batch[i] = _event(aliceKey, _auth(alice, uint64(i)), envelope);
        }
        anchor.publishEvents(_one(batch[0]));
        uint256 before = gasleft();
        anchor.publishEvents(batch);
        uint256 used = before - gasleft();
        emit log_named_uint("gas per event (20 in a batch, 600-byte envelope, execution only)", used / n);
    }
}
