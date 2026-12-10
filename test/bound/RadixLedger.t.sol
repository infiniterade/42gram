// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;
import {RadixLedger} from "../../src/RadixLedger.sol";

contract RadixHarness {
    using RadixLedger for RadixLedger.State;
    RadixLedger.State private state;

    function set(bytes32 k, uint256 n) external {
        state.set(k, n);
    }

    function balance(bytes32 k) external view returns (uint256) {
        return state.balanceOf(k);
    }

    function total() external view returns (uint256) {
        return state.total();
    }

    function distribute(uint256 n) external {
        state.distribute(n);
    }
}

contract RadixLedgerTest {
    function testMaximum256BitPathAndPendingInsertion() public {
        RadixHarness h = new RadixHarness();
        h.set(0, 1);
        for (uint256 i; i < 256; ++i) {
            h.set(bytes32(uint256(1) << i), i + 2);
        }
        h.distribute(123456);
        uint256[257] memory before;
        before[0] = h.balance(0);
        for (uint256 i; i < 256; ++i) {
            before[i + 1] = h.balance(bytes32(uint256(1) << i));
        }
        h.set(bytes32(uint256(3)), 123);
        require(h.balance(0) == before[0], "keyzero changed");
        uint256 sum = before[0] + 123;
        for (uint256 i; i < 256; ++i) {
            require(h.balance(bytes32(uint256(1) << i)) == before[i + 1], "pending insert changes balance");
            sum += before[i + 1];
        }
        require(sum == h.total(), "total differs");
    }

    function testFuzzCanonicalInsertionOrderAndMixedOperations(uint256 seed) public {
        RadixHarness a = new RadixHarness();
        RadixHarness b = new RadixHarness();
        bytes32[9] memory keys;
        for (uint256 i; i < 9; ++i) {
            keys[i] = keccak256(abi.encode(seed, i));
            a.set(keys[i], (i + 1) * 1e30);
        }
        for (uint256 i = 9; i > 0; --i) {
            b.set(keys[i - 1], i * 1e30);
        }
        for (uint256 n; n < 30; ++n) {
            seed = uint256(keccak256(abi.encode(seed, n)));
            if (seed % 3 == 0) {
                a.distribute(918273);
                b.distribute(918273);
            } else {
                uint256 i = seed % 9;
                uint256 value = a.balance(keys[i]) + seed % 1000;
                a.set(keys[i], value);
                b.set(keys[i], value);
            }
            uint256 sum;
            for (uint256 i; i < 9; ++i) {
                require(a.balance(keys[i]) == b.balance(keys[i]), "registration order changes raw result");
                sum += a.balance(keys[i]);
            }
            require(sum == a.total() && sum == b.total(), "raw conservation");
        }
    }

    function test4096AccountsAnd512BitProducts() public {
        RadixHarness h = new RadixHarness();
        for (uint256 i; i < 4096; ++i) {
            h.set(keccak256(abi.encode(i)), uint256(1) << 200);
        }
        h.distribute(uint256(1) << 212);
        uint256 sum;
        for (uint256 i; i < 4096; ++i) {
            sum += h.balance(keccak256(abi.encode(i)));
        }
        require(sum == h.total(), "large tree conservation");
        bytes32 key = keccak256(abi.encode(uint256(100)));
        uint256 before = h.balance(key);
        h.set(key, before + 1);
        require(h.balance(key) == before + 1, "unit credit lost");
    }
}
