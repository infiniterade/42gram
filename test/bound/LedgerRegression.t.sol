// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {CAWDBPAnchorV4Bound} from "../../src/CAWDBPAnchorV4Bound.sol";

interface VmAccounting {
    function addr(uint256 key) external returns (address);
    function sign(uint256 key, bytes32 digest) external returns (uint8, bytes32, bytes32);
    function prank(address sender) external;
}

contract MockAccountingCAW is ERC20 {
    constructor() ERC20("Local accounting test CAW", "testCAW") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract MockAccountingNames is ERC721 {
    mapping(uint256 => uint64) public transferRevision;

    function _update(address to, uint256 id, address auth) internal override returns (address old) {
        old = super._update(to, id, auth);
        if (old != address(0)) transferRevision[id] += 1;
    }

    constructor() ERC721("Local accounting names", "TEST") {}

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }
}

/// @dev Tests the revised ledger in Forge's in-process EVM: no RPC, fork,
///      broadcast, external wallet or real token. All accounts are local mocks.
///      Regression tests assert correct conservation, not defect reproduction.
contract LedgerRegressionTest {
    VmAccounting constant vm = VmAccounting(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 constant UNIT = 1e18;
    uint256 constant FEE = 5000 * UNIT;
    uint256 constant INITIAL = 15000 * UNIT;
    MockAccountingCAW token;
    MockAccountingNames names;
    CAWDBPAnchorV4Bound anchor;
    address[3] owners;
    event log_named_uint(string key, uint256 val);

    function setUp() public {
        token = new MockAccountingCAW();
        names = new MockAccountingNames();
        for (uint256 i; i < 3; ++i) {
            owners[i] = vm.addr(i + 1); // Test-only deterministic keys, never funded externally.
            names.mint(owners[i], i + 1);
        }
        address[] memory collections = new address[](1);
        collections[0] = address(names);
        anchor = new CAWDBPAnchorV4Bound(token, collections);
        _deposit(1, 10000 * UNIT);
        _deposit(2, 5000 * UNIT);
    }

    function _balance(uint256 id) internal view returns (uint256) {
        return anchor.balanceOf(address(names), id);
    }

    function _sum() internal view returns (uint256) {
        return _balance(1) + _balance(2) + _balance(3);
    }

    function _backing() internal view {
        require(token.balanceOf(address(anchor)) == anchor.totalCaw(), "actual holdings != totalCaw");
        require(_sum() == anchor.totalCaw(), "claims do not equal holdings");
    }

    function _deposit(uint256 id, uint256 amount) internal {
        address who = owners[id - 1];
        token.mint(who, amount);
        vm.prank(who);
        token.approve(address(anchor), amount);
        vm.prank(who);
        anchor.deposit(address(names), id, amount);
        _backing();
    }

    function _withdraw(uint256 id, uint256 amount) internal {
        vm.prank(owners[id - 1]);
        anchor.withdraw(address(names), id, amount);
        _backing();
    }

    function _post(uint256 id) internal {
        CAWDBPAnchorV4Bound.SignedEvent[] memory items = new CAWDBPAnchorV4Bound.SignedEvent[](1);
        CAWDBPAnchorV4Bound.Auth memory a;
        a.chainId = block.chainid;
        a.nftContract = address(names);
        a.tokenId = id;
        a.owner = owners[id - 1];
        a.sequence = anchor.nextCommitIndex(address(names), id);
        a.previousEventDigest = anchor.lastCommitment(address(names), id);
        a.expiresAt = uint64(block.timestamp + 1 days);
        a.issuedAt = uint64(block.timestamp);
        a.nonce = keccak256(abi.encode(id, a.sequence));
        a.bodyDigest = keccak256("Local accounting test");
        a.action = 0; // ACTION_CAW. No tip or receiver: every fee stays among depositors.
        a.validatorContract = address(names);
        a.validatorTokenId = id;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(id, anchor.eventDigest(a));
        items[0].auth = a;
        items[0].signature = abi.encodePacked(r, s, v);
        // A nonempty accounting fixture, NOT a complete CBOR/Indexer/UI trial.
        // Envelope semantics are irrelevant to _pay(), but this limitation is explicit.
        items[0].envelope = abi.encode("local-accounting", id, a.sequence);
        (v, r, s) = vm.sign(id, anchor.envelopeSealDigest(a, items[0].envelope));
        items[0].envelopeSeal = abi.encodePacked(r, s, v);
        require(anchor.checkEvent(items[0]) == 0, "accounting event rejected");
        uint256 beforeTotal = anchor.totalCaw();
        vm.prank(owners[id - 1]);
        uint8[] memory results = anchor.publishEvents(address(names), id, items);
        require(results[0] == 0, "post skipped");
        require(anchor.nextCommitIndex(address(names), id) == a.sequence + 1, "post not recorded");
        require(anchor.totalCaw() == beforeTotal, "post changes custody total");
        _backing();
    }

    function _repeat(uint256 count) internal {
        for (uint256 i; i < count; ++i) {
            uint256 id = _balance(1) >= _balance(2) ? 1 : 2;
            require(_balance(id) >= FEE, "fixture cannot afford next post");
            _post(id);
        }
    }

    function testBaseline_DepositAndWithdrawalAreExactAtInitialRate() public {
        _deposit(3, UNIT);
        require(_balance(3) == UNIT, "baseline deposit differs");
        _withdraw(3, UNIT / 4);
        require(_balance(3) == UNIT * 3 / 4, "baseline partial withdrawal differs");
        _withdraw(3, _balance(3));
        require(token.balanceOf(owners[2]) == UNIT, "baseline return differs");
        require(_sum() == anchor.totalCaw(), "baseline unallocated funds");
    }

    function testBaseline_FirstPostRedistributesExactly() public {
        _post(1);
        require(_balance(1) == 5000 * UNIT, "payer baseline");
        require(_balance(2) == 10000 * UNIT, "receiver baseline");
        require(_sum() == INITIAL, "first post loses funds");
    }

    function testBaseline_SoleDepositorKeepsRefundedFees() public {
        _withdraw(2, 5000 * UNIT);
        for (uint256 i; i < 100; ++i) {
            _post(1);
        }
        require(_balance(1) == 10000 * UNIT, "sole depositor loses funds");
        require(_sum() == anchor.totalCaw(), "sole depositor accounting differs");
    }

    function testRegression_RepeatedPostsPreserveAllBalances() public {
        _repeat(69);
        uint256 difference = anchor.totalCaw() - _sum();
        require(difference == 0, "unallocated balance remains");
        require(token.balanceOf(address(anchor)) == INITIAL, "tokens actually left custody");
        emit log_named_uint("accepted_posts", 69);
        emit log_named_uint("account_1_wei", _balance(1));
        emit log_named_uint("account_2_wei", _balance(2));
        emit log_named_uint("custody_wei", token.balanceOf(address(anchor)));
        emit log_named_uint("unallocated_wei", difference);
    }

    function testRegression_OneCAWDepositCreditsOne() public {
        _repeat(69);
        uint256 beforeTotal = anchor.totalCaw();
        uint256 beforeWallet = token.balanceOf(owners[2]);
        _deposit(3, UNIT);
        require(anchor.totalCaw() == beforeTotal + UNIT, "deposit was not received");
        require(token.balanceOf(owners[2]) == beforeWallet, "mock deposit not transferred");
        require(_balance(3) == UNIT, "deposit credit differs");
        emit log_named_uint("deposit_received_wei", UNIT);
        emit log_named_uint("credited_wei", _balance(3));
    }

    function testRegression_OneWeiAndRepeatedDepositsAreExact() public {
        _repeat(69);
        _deposit(3, 1);
        require(_balance(3) == 1, "one wei deposit differs");
        _deposit(3, 123 * UNIT + 1);
        require(_balance(3) == 123 * UNIT + 2, "repeat deposit differs");
        _withdraw(3, 1);
        require(_balance(3) == 123 * UNIT + 1, "one wei withdrawal differs");
    }

    function testRegression_OneCAWWithdrawalDebitsOne() public {
        _repeat(69);
        uint256 beforeBalance = _balance(1);
        uint256 beforeWallet = token.balanceOf(owners[0]);
        _withdraw(1, UNIT);
        uint256 debited = beforeBalance - _balance(1);
        require(token.balanceOf(owners[0]) - beforeWallet == UNIT, "wrong transfer amount");
        require(debited == UNIT, "withdrawal debit differs");
        emit log_named_uint("wallet_received_wei", UNIT);
        emit log_named_uint("account_debited_wei", debited);
        emit log_named_uint("extra_debit_wei", debited - UNIT);
    }

    function testRegression_FullWithdrawalsLeaveNoFunds() public {
        _repeat(69);
        uint256 claimable = _sum();
        _withdraw(1, _balance(1));
        _withdraw(2, _balance(2));
        require(_sum() == 0, "not all recorded balances withdrawn");
        require(
            token.balanceOf(owners[0]) + token.balanceOf(owners[1]) == claimable,
            "withdrawal transfers differ"
        );
        require(anchor.totalCaw() == 0, "stranded funds remain");
        require(token.balanceOf(address(anchor)) + claimable == INITIAL, "mock token conservation");
        emit log_named_uint("withdrawn_wei", claimable);
        emit log_named_uint("remaining_custody_wei", token.balanceOf(address(anchor)));
        emit log_named_uint("sum_recorded_balances_wei", _sum());
    }

    function testBaseline_InvalidWithdrawalsDoNotChangeAccounting() public {
        _repeat(69);
        uint256 beforeBalance = _balance(1);
        uint256 beforeTotal = anchor.totalCaw();
        vm.prank(owners[1]);
        (bool ownerOk,) = address(anchor).call(abi.encodeCall(anchor.withdraw, (address(names), 1, UNIT)));
        require(!ownerOk, "wrong owner withdrawal accepted");
        vm.prank(owners[0]);
        (bool amountOk,) =
            address(anchor).call(abi.encodeCall(anchor.withdraw, (address(names), 1, beforeBalance + 1)));
        require(!amountOk, "excess withdrawal accepted");
        require(_balance(1) == beforeBalance && anchor.totalCaw() == beforeTotal, "revert changed state");
        _backing();
    }

    function testFuzz_BaselineDepositWithdrawPreservesEveryUnit(uint128 amount) public {
        amount = uint128(uint256(amount) % (anchor.MAX_TOTAL_CAW_WEI() - anchor.totalCaw()));
        if (amount == 0) return;
        _deposit(3, amount);
        require(_balance(3) == amount, "initial rate lost units");
        _withdraw(3, amount);
        require(token.balanceOf(owners[2]) == amount, "initial return differs");
        require(_sum() == anchor.totalCaw(), "initial total differs");
    }

    function testRegression_AllExitThenNewDepositorStartsExact() public {
        _repeat(69);
        _withdraw(1, _balance(1));
        _withdraw(2, _balance(2));
        _deposit(3, 1);
        require(_balance(3) == 1 && anchor.totalCaw() == 1, "new depositor inherits dust");
        _withdraw(3, 1);
        require(anchor.totalCaw() == 0, "new depositor leaves dust");
    }
}
