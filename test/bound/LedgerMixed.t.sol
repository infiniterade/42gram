// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {CAWDBPAnchorV4Bound} from "../../src/CAWDBPAnchorV4Bound.sol";

interface VmLedgerMixed {
    function addr(uint256 key) external returns (address);
    function sign(uint256 key, bytes32 digest) external returns (uint8, bytes32, bytes32);
    function prank(address sender) external;
}

contract MixedMockCAW is ERC20 {
    constructor() ERC20("Local mixed ledger testCAW", "testCAW") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract MixedMockNames is ERC721 {
    mapping(uint256 => uint64) public transferRevision;

    function _update(address to, uint256 id, address auth) internal override returns (address old) {
        old = super._update(to, id, auth);
        if (old != address(0)) transferRevision[id] += 1;
    }

    constructor() ERC721("Local mixed ledger names", "TEST") {}

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }
}

/// @notice Independent public-ABI ledger regressions. Local mocks only.
/// @dev Envelopes are accounting fixtures; these tests do not exercise CBOR/UI/Indexer.
contract LedgerMixedTest {
    VmLedgerMixed private constant vm =
        VmLedgerMixed(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant U = 1e18;
    uint256 private constant N = 8;
    MixedMockCAW private token;
    MixedMockNames private names;
    CAWDBPAnchorV4Bound private anchor;
    address[8] private owners;

    function setUp() public {
        token = new MixedMockCAW();
        names = new MixedMockNames();
        for (uint256 i; i < N; ++i) {
            owners[i] = vm.addr(1000 + i + 1);
            names.mint(owners[i], i + 1);
        }
        address[] memory collections = new address[](1);
        collections[0] = address(names);
        anchor = new CAWDBPAnchorV4Bound(token, collections);
    }

    function _balance(uint256 id) private view returns (uint256) {
        return anchor.balanceOf(address(names), id);
    }

    function _checkAll() private view {
        uint256 sum;
        uint256 rawSum;
        for (uint256 id = 1; id <= N; ++id) {
            sum += _balance(id);
            rawSum += anchor.balanceRawOf(address(names), id);
        }
        require(
            rawSum == anchor.totalCaw() * anchor.BALANCE_SCALE(), "owned raw entitlements differ from total"
        );
        require(
            sum <= anchor.totalCaw() && anchor.totalCaw() - sum < N, "fractional gap exceeds account bound"
        );
        require(
            anchor.totalCaw() == token.balanceOf(address(anchor)), "account claims differ from held testCAW"
        );
    }

    function _credit(uint256 id, uint256 amount) private {
        require(amount != 0, "invalid fixture deposit");
        uint256 beforeBalance = _balance(id);
        uint256 beforeTotal = anchor.totalCaw();
        address who = owners[id - 1];
        token.mint(who, amount);
        vm.prank(who);
        token.approve(address(anchor), amount);
        vm.prank(who);
        anchor.deposit(address(names), id, amount);
        require(_balance(id) - beforeBalance == amount, "deposit was not credited exactly");
        require(anchor.totalCaw() - beforeTotal == amount, "deposit custody differs");
        _checkAll();
    }

    function _take(uint256 id, uint256 amount) private {
        uint256 beforeBalance = _balance(id);
        uint256 beforeTotal = anchor.totalCaw();
        address who = owners[id - 1];
        uint256 beforeWallet = token.balanceOf(who);
        vm.prank(who);
        anchor.withdraw(address(names), id, amount);
        require(beforeBalance - _balance(id) == amount, "withdrawal overcharged account");
        require(token.balanceOf(who) - beforeWallet == amount, "wrong wallet withdrawal");
        require(beforeTotal - anchor.totalCaw() == amount, "withdrawal custody differs");
        _checkAll();
    }

    function _drain() private {
        for (uint256 id = 1; id <= N; ++id) {
            if (anchor.balanceRawOf(address(names), id) != 0) {
                uint256 b = _balance(id);
                uint256 wallet = token.balanceOf(owners[id - 1]);
                vm.prank(owners[id - 1]);
                uint256 paid = anchor.withdrawAll(address(names), id);
                require(
                    paid == b && token.balanceOf(owners[id - 1]) == wallet + b, "full close payout differs"
                );
                require(anchor.balanceRawOf(address(names), id) == 0, "full close leaves entitlement");
                _checkAll();
            }
        }
        require(anchor.totalCaw() == 0, "total remains after every account exits");
        require(token.balanceOf(address(anchor)) == 0, "unallocated tokens remain");
    }

    function _makeItem(uint256 payer, uint8 action, uint256 receiver, uint256 validator, uint64 tip)
        private
        returns (CAWDBPAnchorV4Bound.SignedEvent memory item)
    {
        CAWDBPAnchorV4Bound.Auth memory a;
        a.chainId = block.chainid;
        a.nftContract = address(names);
        a.tokenId = payer;
        a.transferRevision = names.transferRevision(payer);
        a.owner = owners[payer - 1];
        a.sequence = anchor.nextCommitIndex(address(names), payer);
        a.previousEventDigest = anchor.lastCommitment(address(names), payer);
        a.expiresAt = uint64(block.timestamp + 1 days);
        a.issuedAt = uint64(block.timestamp);
        a.nonce = keccak256(abi.encode(payer, a.sequence));
        a.bodyDigest = keccak256("Local mixed accounting test");
        a.action = action;
        if (receiver != 0) {
            a.receiverContract = address(names);
            a.receiverTokenId = receiver;
        }
        a.tip = tip;
        a.validatorContract = address(names);
        a.validatorTokenId = validator;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(1000 + payer, anchor.eventDigest(a));
        item.auth = a;
        item.signature = abi.encodePacked(r, s, v);
        item.envelope = abi.encode("mixed-ledger", payer, a.sequence, action);
        (v, r, s) = vm.sign(1000 + payer, anchor.envelopeSealDigest(a, item.envelope));
        item.envelopeSeal = abi.encodePacked(r, s, v);
    }

    function _act(uint256 payer, uint8 action, uint256 receiver, uint256 validator, uint64 tip) private {
        uint256 beforeTotal;
        uint256 expectedPayer;
        {
            (CAWDBPAnchorV4Bound.Price memory price, bool known) = anchor.priceOf(action, tip);
            require(known, "unknown action fixture");
            uint256 spend = price.cost + price.toValidator;
            if (_balance(payer) < spend) _credit(payer, spend - _balance(payer) + 10000 * U);
            uint256 oldPayer = _balance(payer);
            beforeTotal = anchor.totalCaw();
            uint256 others = beforeTotal - oldPayer;
            expectedPayer = oldPayer - spend;
            if (others == 0) expectedPayer += price.toDepositors;
            if (receiver == payer) expectedPayer += price.toReceiver;
            if (validator == payer) expectedPayer += price.toValidator;
        }
        CAWDBPAnchorV4Bound.SignedEvent[] memory items = new CAWDBPAnchorV4Bound.SignedEvent[](1);
        items[0] = _makeItem(payer, action, receiver, validator, tip);
        require(anchor.checkEvent(items[0]) == 0, "valid mixed action rejected");
        vm.prank(owners[validator - 1]);
        uint8[] memory reasons = anchor.publishEvents(address(names), validator, items);
        require(reasons[0] == 0, "valid action skipped");
        require(
            anchor.nextCommitIndex(address(names), payer) == items[0].auth.sequence + 1,
            "sequence not committed"
        );
        require(_balance(payer) == expectedPayer, "payer/refund/alias economics changed");
        require(anchor.totalCaw() == beforeTotal, "action changes total custody");
        _checkAll();
    }

    function testLongRun_1200PostsDormantWeiAndExactSmallTransfers() public {
        _credit(1, 10000 * U);
        _credit(2, 5000 * U);
        _credit(3, 1); // Remains untouched by deposit/withdraw through all 1200 posts.
        for (uint256 i; i < 1200; ++i) {
            uint256 payer = _balance(1) >= _balance(2) ? 1 : 2;
            _act(payer, 0, 0, payer, 0);
        }
        _credit(3, 1);
        _take(3, 1);
        _credit(8, U);
        _take(8, U);
        _drain();
        _credit(4, 1); // Re-entry after the entire ledger is empty.
        _take(4, 1);
        _drain();
    }

    function testReceiverValidatorAliasesAndEveryActionType() public {
        for (uint256 id = 1; id <= N; ++id) {
            _credit(id, 100000 * U + id);
        }
        // self/other receiver crossed with self/same/third-party validator.
        for (uint256 receiver = 1; receiver <= 2; ++receiver) {
            for (uint256 validator = 1; validator <= 3; ++validator) {
                _act(1, 1, receiver, validator, 37);
                _act(1, 3, receiver, validator, 29);
            }
        }
        _act(1, 4, 2, 1, 0);
        _act(1, 4, 2, 2, 11);
        _act(1, 4, 2, 3, 5);
        _act(1, 2, 0, 2, 0);
        _act(1, 2, 0, 2, 19);
        _act(1, 5, 0, 2, 0);
        _act(1, 5, 0, 2, 17);
        _act(1, 7, 0, 1, 0);
        _act(1, 7, 0, 2, 0);
        _act(1, 7, 0, 3, 23);
        _drain();
    }

    function testSmallPoolStillReceivesFullDistribution() public {
        _credit(1, 50000 * U);
        _credit(2, 5000 * U - 1);
        uint256 beforePayer = _balance(1);
        uint256 beforeOther = _balance(2);
        _act(1, 0, 0, 1, 0);
        require(
            _balance(1) == beforePayer - 5000 * U && _balance(2) == beforeOther + 5000 * U,
            "small pool must receive distribution"
        );
        _credit(2, 1);
        _act(1, 0, 0, 1, 0);
        require(_balance(2) == 15000 * U, "second post must distribute");
        _act(1, 0, 0, 1, 0);
        require(_balance(2) == 20000 * U, "third post must distribute");
        _drain();
    }

    function testNftTransferPreservesFundsAndChangesWithdrawalOwner() public {
        _credit(1, 10000 * U);
        _credit(2, 5000 * U);
        for (uint256 i; i < 100; ++i) {
            _act(_balance(1) >= _balance(2) ? 1 : 2, 0, 0, 2, 0);
        }
        uint256 beforeBalance = _balance(1);
        uint256 beforeTotal = anchor.totalCaw();
        address formerOwner = owners[0];
        address nextOwner = owners[6];
        vm.prank(formerOwner);
        names.transferFrom(formerOwner, nextOwner, 1);
        require(_balance(1) == beforeBalance && anchor.totalCaw() == beforeTotal, "transfer changes ledger");
        vm.prank(formerOwner);
        (bool oldCanWithdraw,) = address(anchor).call(abi.encodeCall(anchor.withdraw, (address(names), 1, 1)));
        require(!oldCanWithdraw, "former NFT owner can withdraw");
        require(_balance(1) == beforeBalance, "failed withdraw changed balance");
        owners[0] = nextOwner;
        _take(1, beforeBalance);
        _drain();
    }

    function testFuzz_MixedDepositsWithdrawalsActionsAndDraining(uint64 seed) public {
        for (uint256 id = 1; id <= N; ++id) {
            _credit(id, 50000 * U + id);
        }
        uint256 random = uint256(seed);
        uint8[7] memory actions = [uint8(0), 1, 2, 3, 4, 5, 7];
        for (uint256 step; step < 48; ++step) {
            random = uint256(keccak256(abi.encode(random, step)));
            uint256 id = random % N + 1;
            uint256 operation = (random >> 8) % 4;
            if (operation == 0) {
                _credit(id, ((random >> 16) % (1000 * U)) + 1);
            } else if (operation == 1) {
                uint256 b = _balance(id);
                if (b != 0) _take(id, (random >> 16) % b + 1);
            } else {
                uint8 action = actions[(random >> 16) % 7];
                uint256 receiver;
                if (action == 1 || action == 3 || action == 4) {
                    receiver = (random >> 24) % N + 1;
                    if (action == 4 && receiver == id) receiver = id % N + 1;
                }
                _act(id, action, receiver, (random >> 32) % N + 1, uint64((random >> 40) % 100));
            }
        }
        _drain();
    }
}
