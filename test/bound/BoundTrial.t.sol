// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {CAWDBPAnchorV4Bound} from "../../src/CAWDBPAnchorV4Bound.sol";

interface Vm {
    function addr(uint256 privateKey) external returns (address);
    function sign(uint256 privateKey, bytes32 digest) external returns (uint8 v, bytes32 r, bytes32 s);
    function prank(address sender) external;
    function warp(uint256 newTimestamp) external;
}

contract TestCAW is ERC20 {
    constructor() ERC20("Test CAW", "testCAW") {}

    function mint(address to, uint256 value) external {
        _mint(to, value);
    }
}

// This is a mock, not the deployed or production name contract.
contract RevisionNames is ERC721 {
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

contract LegacyNames is ERC721 {
    constructor() ERC721("Legacy names", "LEGACY") {}

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }
}

contract BoundTrialTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant KEY_A = 0xA11CE;
    uint256 private constant KEY_B = 0xB0B;
    address private a;
    address private b;
    TestCAW private token;
    RevisionNames private names;
    CAWDBPAnchorV4Bound private anchor;

    function setUp() public {
        a = vm.addr(KEY_A);
        b = vm.addr(KEY_B);
        token = new TestCAW();
        names = new RevisionNames();
        names.mint(a, 1);
        names.mint(b, 2);
        address[] memory collections = new address[](1);
        collections[0] = address(names);
        anchor = new CAWDBPAnchorV4Bound(token, collections);
        token.mint(a, 10_000 ether);
        token.mint(b, 10_000 ether);
        vm.prank(a);
        token.approve(address(anchor), 10_000 ether);
        vm.prank(b);
        token.approve(address(anchor), 10_000 ether);
        vm.prank(a);
        anchor.deposit(address(names), 1, 10_000 ether);
        vm.prank(b);
        anchor.deposit(address(names), 2, 10_000 ether);
    }

    function sign(uint256 key, bytes32 digest) private returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function item(uint64 revision) private returns (CAWDBPAnchorV4Bound.SignedEvent memory x) {
        x.auth.chainId = block.chainid;
        x.auth.nftContract = address(names);
        x.auth.tokenId = 1;
        x.auth.transferRevision = revision;
        x.auth.owner = a;
        x.auth.sequence = anchor.nextCommitIndex(address(names), 1);
        x.auth.previousEventDigest = anchor.lastCommitment(address(names), 1);
        x.auth.expiresAt = uint64(block.timestamp + 1 days);
        x.auth.issuedAt = uint64(block.timestamp);
        x.auth.bodyDigest = keccak256("mock body");
        x.auth.action = anchor.ACTION_CAW();
        x.auth.validatorContract = address(names);
        x.auth.validatorTokenId = 2;
        x.signature = sign(KEY_A, anchor.eventDigest(x.auth));
        // The trial contract does not decode CBOR: actual protocol validation remains off-chain.
        x.envelope = hex"010203";
        x.envelopeSeal = sign(KEY_A, anchor.envelopeSealDigest(x.auth, x.envelope));
    }

    function send(CAWDBPAnchorV4Bound.SignedEvent memory x) private returns (uint8) {
        CAWDBPAnchorV4Bound.SignedEvent[] memory batch = new CAWDBPAnchorV4Bound.SignedEvent[](1);
        batch[0] = x;
        vm.prank(b);
        return anchor.publishEvents(address(names), 2, batch)[0];
    }

    // Decision 06-A: the 50-event batch cap is a contract constant, so it
    // binds every submission path, not only the official validator.
    function testBatchCapIsFifty() public {
        require(anchor.MAX_BATCH() == 50, "MAX_BATCH must be 50");
        CAWDBPAnchorV4Bound.SignedEvent[] memory items51 = new CAWDBPAnchorV4Bound.SignedEvent[](51);
        vm.prank(b);
        try anchor.publishEvents(address(names), 2, items51) returns (uint8[] memory) {
            revert("51 items must revert");
        } catch (bytes memory reason) {
            require(
                keccak256(reason)
                    == keccak256(
                        abi.encodeWithSelector(CAWDBPAnchorV4Bound.BatchTooLarge.selector, uint256(51))
                    ),
                "51 items must revert with BatchTooLarge regardless of content"
            );
        }
        // 50 items pass the count check: the dummy items are skipped per-item
        // (empty envelope), not rejected as a batch.
        CAWDBPAnchorV4Bound.SignedEvent[] memory items50 = new CAWDBPAnchorV4Bound.SignedEvent[](50);
        vm.prank(b);
        uint8[] memory reasons = anchor.publishEvents(address(names), 2, items50);
        require(reasons.length == 50, "50 items must be processed");
        require(reasons[0] == anchor.SKIP_COLLECTION(), "dummy item must skip, not revert the batch");
    }

    function testValidSealAndRevisionAccept() public {
        uint256 beforeA = anchor.balanceOf(address(names), 1);
        require(send(item(0)) == 0, "legitimate item rejected");
        require(anchor.nextCommitIndex(address(names), 1) == 1, "sequence not advanced");
        require(anchor.balanceOf(address(names), 1) < beforeA, "testCAW fee missing");
        require(anchor.lastCommitment(address(names), 1) == keccak256(hex"010203"), "wrong commitment");
    }

    function testOneWeiOtherStakeReceivesEntirePostReward() public {
        vm.prank(b);
        anchor.withdrawAll(address(names), 2);
        vm.prank(b);
        token.approve(address(anchor), 1);
        vm.prank(b);
        anchor.deposit(address(names), 2, 1);
        require(send(item(0)) == 0, "small pool post rejected");
        require(
            anchor.balanceOf(address(names), 2) == 5000 ether + 1, "small pool reward refunded or rounded"
        );
        require(anchor.balanceOf(address(names), 1) == 5000 ether, "payer was not charged");
    }

    function testEnvelopeSubstitutionCannotChargeOrConsumeSequence() public {
        CAWDBPAnchorV4Bound.SignedEvent memory x = item(0);
        x.envelope = hex"01";
        uint256 beforeA = anchor.balanceOf(address(names), 1);
        uint256 beforeB = anchor.balanceOf(address(names), 2);
        require(send(x) == anchor.SKIP_ENVELOPE_SEAL(), "substitution accepted");
        require(anchor.nextCommitIndex(address(names), 1) == 0, "sequence changed");
        require(anchor.lastCommitment(address(names), 1) == bytes32(0), "commitment changed");
        require(anchor.balanceOf(address(names), 1) == beforeA, "victim charged");
        require(anchor.balanceOf(address(names), 2) == beforeB, "validator credited");
    }

    function testTransferAwayAndBackRejectsOldSignature() public {
        CAWDBPAnchorV4Bound.SignedEvent memory old = item(0);
        vm.prank(a);
        names.transferFrom(a, b, 1);
        vm.prank(b);
        names.transferFrom(b, a, 1);
        require(names.transferRevision(1) == 2, "revision must increase twice");
        uint256 beforeA = anchor.balanceOf(address(names), 1);
        require(send(old) == anchor.SKIP_TRANSFER_REVISION(), "old signature accepted");
        require(anchor.nextCommitIndex(address(names), 1) == 0, "sequence changed");
        require(anchor.balanceOf(address(names), 1) == beforeA, "victim charged");
        require(send(item(2)) == 0, "fresh revision rejected");
    }

    function testSelfTransferInvalidatesOldSignature() public {
        CAWDBPAnchorV4Bound.SignedEvent memory old = item(0);
        vm.prank(a);
        names.transferFrom(a, a, 1);
        require(names.transferRevision(1) == 1, "self transfer did not increment");
        require(send(old) == anchor.SKIP_TRANSFER_REVISION(), "self transfer did not invalidate");
        require(send(item(1)) == 0, "fresh self transfer revision rejected");
    }

    function testMismatchedAuthAndSealFails() public {
        CAWDBPAnchorV4Bound.SignedEvent memory x = item(0);
        bytes memory previousSeal = x.envelopeSeal;
        x.auth.tip = 1;
        x.signature = sign(KEY_A, anchor.eventDigest(x.auth));
        x.envelopeSeal = previousSeal;
        require(send(x) == anchor.SKIP_ENVELOPE_SEAL(), "seal from another auth accepted");
        require(anchor.nextCommitIndex(address(names), 1) == 0, "sequence changed");
    }

    function testReplayingSignedItemCannotChargeTwice() public {
        CAWDBPAnchorV4Bound.SignedEvent memory x = item(0);
        require(send(x) == 0, "initial submit failed");
        uint256 afterFirst = anchor.balanceOf(address(names), 1);
        require(send(x) == anchor.SKIP_SEQUENCE(), "replay accepted");
        require(anchor.balanceOf(address(names), 1) == afterFirst, "replay charged");
    }

    function testUnsealedItemRejected() public {
        CAWDBPAnchorV4Bound.SignedEvent memory x = item(0);
        x.envelopeSeal = "";
        require(send(x) == anchor.SKIP_ENVELOPE_SEAL(), "unsealed item accepted");
    }

    function testLegacyNftWithoutRevisionGetterFailsClosed() public {
        LegacyNames legacy = new LegacyNames();
        legacy.mint(a, 1);
        address[] memory collections = new address[](1);
        collections[0] = address(legacy);
        CAWDBPAnchorV4Bound other = new CAWDBPAnchorV4Bound(token, collections);
        CAWDBPAnchorV4Bound.SignedEvent memory x;
        x.auth.chainId = block.chainid;
        x.auth.nftContract = address(legacy);
        x.auth.tokenId = 1;
        x.auth.owner = a;
        x.auth.expiresAt = uint64(block.timestamp + 1 days);
        x.signature = sign(KEY_A, other.eventDigest(x.auth));
        x.envelope = hex"01";
        x.envelopeSeal = sign(KEY_A, other.envelopeSealDigest(x.auth, x.envelope));
        require(other.checkEvent(x) == other.SKIP_TRANSFER_REVISION(), "legacy did not fail closed");
    }

    // The tip recipient is signed (v2): a copied event submitted under a
    // different validator name skips instead of redirecting the tip.
    function _resign(CAWDBPAnchorV4Bound.SignedEvent memory x)
        private
        returns (CAWDBPAnchorV4Bound.SignedEvent memory)
    {
        x.signature = sign(KEY_A, anchor.eventDigest(x.auth));
        x.envelopeSeal = sign(KEY_A, anchor.envelopeSealDigest(x.auth, x.envelope));
        return x;
    }

    function testFrontRunnerCannotRedirectTip() public {
        CAWDBPAnchorV4Bound.SignedEvent memory x = item(0);
        x.auth.tip = 100; // 100 whole CAW, signed for validator name 2 (b)
        x = _resign(x);
        uint256 tipWei = 100 ether;
        uint256 beforeB = anchor.balanceOf(address(names), 2);
        uint256 beforeA = anchor.balanceOf(address(names), 1);
        // The author copies the event and submits it first, naming their own
        // name 1 as validator: the item must skip, not pay the tip to name 1.
        CAWDBPAnchorV4Bound.SignedEvent[] memory batch = new CAWDBPAnchorV4Bound.SignedEvent[](1);
        batch[0] = x;
        vm.prank(a);
        uint8[] memory reasons = anchor.publishEvents(address(names), 1, batch);
        require(reasons[0] == anchor.SKIP_VALIDATOR(), "front-run copy was not skipped");
        require(anchor.nextCommitIndex(address(names), 1) == 0, "front-run consumed the sequence");
        require(anchor.balanceOf(address(names), 1) == beforeA, "front-run charged the author");
        require(anchor.balanceOf(address(names), 2) == beforeB, "front-run paid the validator");
        // The intended validator can still submit the very same event and is paid.
        require(send(x) == 0, "intended validator submission rejected");
        require(
            anchor.balanceOf(address(names), 2) >= beforeB + tipWei - 1 ether,
            "signed validator did not receive the tip"
        );
    }

    function testEventLifetimeCap() public {
        require(anchor.MAX_EVENT_TTL() == 7 days, "TTL constant changed");
        CAWDBPAnchorV4Bound.SignedEvent memory x = item(0);
        x.auth.expiresAt = uint64(block.timestamp + 7 days + 1);
        x = _resign(x);
        require(send(x) == anchor.SKIP_TTL(), "over-long event lifetime accepted");
        require(anchor.nextCommitIndex(address(names), 1) == 0, "TTL skip consumed the sequence");
        // Exactly at the cap is allowed.
        CAWDBPAnchorV4Bound.SignedEvent memory y = item(0);
        y.auth.expiresAt = uint64(block.timestamp + 7 days);
        y = _resign(y);
        require(send(y) == 0, "event at exactly the TTL cap rejected");
    }

    function testLongWindowCannotBeStretchedByWaiting() public {
        // A signature issued with a 30-day window must stay invalid even
        // in its last 7 days: the span is measured on the signed window.
        CAWDBPAnchorV4Bound.SignedEvent memory x = item(0);
        x.auth.expiresAt = uint64(block.timestamp + 30 days);
        x = _resign(x);
        require(send(x) == anchor.SKIP_TTL(), "30-day window accepted at issue");
        vm.warp(block.timestamp + 24 days); // 6 days before expiry
        require(send(x) == anchor.SKIP_TTL(), "waiting stretched a 30-day window into validity");
        require(anchor.nextCommitIndex(address(names), 1) == 0, "TTL skip consumed the sequence");
    }

    function testNotYetValidAndWindowStart() public {
        CAWDBPAnchorV4Bound.SignedEvent memory x = item(0);
        x.auth.issuedAt = uint64(block.timestamp + 1 days);
        x.auth.expiresAt = uint64(block.timestamp + 2 days);
        x = _resign(x);
        require(send(x) == anchor.SKIP_NOT_YET_VALID(), "future-window event accepted early");
        vm.warp(block.timestamp + 1 days); // window opens
        require(send(x) == 0, "event rejected inside its signed window");
    }
}
