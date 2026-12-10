// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;
import {RadixLedger} from "../../src/RadixLedger.sol";

/// @dev Arithmetic/policy harness, not a complete Anchor/CBOR/Indexer test.
contract RewardPolicyHarness {
    using RadixLedger for RadixLedger.State;
    RadixLedger.State private ledger;
    uint256 constant Q = 1 << 128;
    uint256 constant F = 5000 ether;
    bool immutable threshold;

    constructor(bool useThreshold) {
        threshold = useThreshold;
        ledger.set(bytes32(uint256(2)), 2 * F * Q); // P
        ledger.set(bytes32(uint256(1)), (12 * F / 5 - 4) * Q); // A
        ledger.set(bytes32(uint256(3)), (F / 5 - 1) * Q); // B
        ledger.set(bytes32(uint256(0)), (2 * F / 5) * Q); // C
    }

    function balance(uint256 key) external view returns (uint256) {
        return ledger.balanceOf(bytes32(key));
    }

    function touch() external {
        ledger.increase(bytes32(uint256(1)), Q);
        ledger.decrease(bytes32(uint256(1)), Q);
    }

    function post(uint256 id) external returns (bool distributed) {
        bytes32 key = bytes32(id);
        uint256 b = ledger.balanceOf(key);
        uint256 total = ledger.total();
        require(b >= F * Q, "fixture cannot pay");
        uint256 others = total - b;
        distributed = others > 0 && (!threshold || total / Q - b / Q >= F);
        if (distributed) {
            ledger.set(key, 0);
            ledger.distribute(F * Q);
            ledger.set(key, b - F * Q);
        }
        require(ledger.total() == total, "custody changed");
        uint256 sum;
        for (uint256 i; i < 4; ++i) {
            sum += ledger.balanceOf(bytes32(i));
        }
        require(sum == total, "raw claims not conserved");
    }
}

contract RewardPolicyComparisonTest {
    uint256 constant Q = 1 << 128;
    event log_named_uint(string label, uint256 value);

    function run(bool threshold) private returns (bool a, bool b, uint256 x, uint256 y) {
        RewardPolicyHarness plain = new RewardPolicyHarness(threshold);
        RewardPolicyHarness touched = new RewardPolicyHarness(threshold);
        plain.post(2);
        touched.post(2);
        for (uint256 i; i < 4; ++i) {
            require(plain.balance(i) == touched.balance(i), "initial states differ");
        }
        touched.touch();
        for (uint256 i; i < 4; ++i) {
            require(plain.balance(i) == touched.balance(i), "touch changed immediate balances");
        }
        plain.post(2);
        touched.post(2);
        a = plain.post(1);
        b = touched.post(1);
        x = plain.balance(1);
        y = touched.balance(1);
    }

    function testReproduce_RefundCutoffAmplifiesMaterializationHistory() public {
        (bool a, bool b, uint256 x, uint256 y) = run(true);
        require(a && !b, "expected cutoff difference not reproduced");
        require(y / Q - x / Q == 5000 ether + 1, "expected 5000 CAW branch difference");
        emit log_named_uint("without_touch_A_wei", x / Q);
        emit log_named_uint("with_touch_A_wei", y / Q);
    }

    function testAlternative_NoSmallPoolRefundRemovesThisCutoffDifference() public {
        (bool a, bool b, uint256 x, uint256 y) = run(false);
        require(a && b, "alternative did not distribute both");
        require((x > y ? x - y : y - x) <= Q, "alternative has large difference in this case");
        emit log_named_uint("alternative_without_touch_A_wei", x / Q);
        emit log_named_uint("alternative_with_touch_A_wei", y / Q);
    }
}
