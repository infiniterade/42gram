// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;
import {CAWDBPAnchorV4Bound} from "../../src/CAWDBPAnchorV4Bound.sol";
import {MockAccountingCAW, MockAccountingNames, VmAccounting} from "./LedgerRegression.t.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

contract RewardDistributionTest {
    VmAccounting constant vm = VmAccounting(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 constant Q = 1 << 128;
    uint256 constant F = 5000 ether;
    MockAccountingCAW token;
    MockAccountingNames names;
    CAWDBPAnchorV4Bound anchor;
    address holder;
    event log_named_uint(string label, uint256 value);

    function fixture(uint256[3] memory order) private {
        fixtureAmounts(order, [uint256(2 * F), F, 1]);
    }

    function fixtureAmounts(uint256[3] memory order, uint256[3] memory amounts) private {
        token = new MockAccountingCAW();
        names = new MockAccountingNames();
        holder = vm.addr(42);
        for (uint256 i = 1; i <= 3; ++i) {
            names.mint(holder, i);
        }
        address[] memory allowed = new address[](1);
        allowed[0] = address(names);
        anchor = new CAWDBPAnchorV4Bound(token, allowed);
        token.mint(holder, amounts[0] + amounts[1] + amounts[2]);
        vm.prank(holder);
        token.approve(address(anchor), type(uint256).max);
        for (uint256 i; i < 3; ++i) {
            vm.prank(holder);
            anchor.deposit(address(names), order[i], amounts[order[i] - 1]);
        }
    }

    function raw(uint256 id) private view returns (uint256) {
        return anchor.balanceRawOf(address(names), id);
    }

    function check() private view {
        uint256 sum = raw(1) + raw(2) + raw(3);
        uint256 whole = anchor.balanceOf(address(names), 1) + anchor.balanceOf(address(names), 2)
            + anchor.balanceOf(address(names), 3);
        require(sum == anchor.totalCaw() * Q, "raw entitlement conservation");
        require(anchor.totalCaw() == token.balanceOf(address(anchor)), "custody differs");
        require(whole <= anchor.totalCaw() && anchor.totalCaw() - whole < 3, "whole-unit gap unbounded");
        for (uint256 j = 1; j <= 3; ++j) {
            require(raw(j) == 0 || raw(j) >= Q, "sub-wei-only compounding stake");
        }
    }

    function post(uint256 payer) private {
        CAWDBPAnchorV4Bound.Auth memory a;
        a.chainId = block.chainid;
        a.nftContract = address(names);
        a.tokenId = payer;
        a.owner = holder;
        a.sequence = anchor.nextCommitIndex(address(names), payer);
        a.previousEventDigest = anchor.lastCommitment(address(names), payer);
        a.expiresAt = uint64(block.timestamp + 1 days);
        a.issuedAt = uint64(block.timestamp);
        a.action = 0;
        a.validatorContract = address(names);
        a.validatorTokenId = payer;
        a.bodyDigest = keccak256("local distribution fixture");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(42, anchor.eventDigest(a));
        CAWDBPAnchorV4Bound.SignedEvent[] memory items = new CAWDBPAnchorV4Bound.SignedEvent[](1);
        items[0] = CAWDBPAnchorV4Bound.SignedEvent(
            a, abi.encodePacked(r, s, v), abi.encode(payer, a.sequence), hex""
        );
        (v, r, s) = vm.sign(42, anchor.envelopeSealDigest(a, items[0].envelope));
        items[0].envelopeSeal = abi.encodePacked(r, s, v);
        vm.prank(holder);
        uint8[] memory reason = anchor.publishEvents(address(names), payer, items);
        require(reason[0] == 0, "legitimate distribution rejected");
        check();
    }

    function richest() private view returns (uint256 id) {
        id = 1;
        for (uint256 j = 2; j <= 3; ++j) {
            if (raw(j) > raw(id)) id = j;
        }
    }

    function distance(uint256 a, uint256 b) private pure returns (uint256) {
        return a > b ? a - b : b - a;
    }

    function test69PostsEveryRegistrationOrderMatchesIndependentDecimalOracle() public {
        uint256[3][6] memory orders = [
            [uint256(1), 2, 3],
            [uint256(1), 3, 2],
            [uint256(2), 1, 3],
            [uint256(2), 3, 1],
            [uint256(3), 1, 2],
            [uint256(3), 2, 1]
        ];
        // floor(Decimal200 rational-model entitlement * 2^128); independent Python model.
        uint256 expectedRawC = 193372925547391644165897642403747997479556657307721754911204;
        for (uint256 p; p < 6; ++p) {
            fixture(orders[p]);
            for (uint256 i; i < 69; ++i) {
                post(richest());
            }
            require(distance(raw(3), expectedRawC) < Q / 1000000, "large order-dependent entitlement bias");
            require(
                anchor.balanceOf(address(names), 3) == 568271953957344190028,
                "whole-wei reward differs from oracle"
            );
            emit log_named_uint("small_holder_after_69_wei", anchor.balanceOf(address(names), 3));
        }
    }

    function testEachStepIsProportionalAtRawPrecisionAndPayerExcluded() public {
        fixture([uint256(3), 1, 2]);
        for (uint256 i; i < 300; ++i) {
            uint256 payer = richest();
            uint256[3] memory before;
            for (uint256 j; j < 3; ++j) {
                before[j] = raw(j + 1);
            }
            uint256 denominator = anchor.totalCaw() * Q - before[payer - 1];
            post(payer);
            for (uint256 j; j < 3; ++j) {
                uint256 expected = before[j];
                if (denominator > 0) {
                    if (j + 1 == payer) expected -= F * Q;
                    else expected += Math.mulDiv(F * Q, before[j], denominator);
                }
                // Two tree levels: each step differs from the direct raw formula
                // by only a handful of 2^-128 wei, rather than whole token wei.
                require(distance(raw(j + 1), expected) <= 4, "step deviates from proportional formula");
            }
        }
    }

    function testPartialWithdrawalRetainsFractionAndWholeDepositIsExact() public {
        fixture([uint256(3), 1, 2]);
        post(1);
        post(richest());
        uint256 before = raw(3);
        require(before % Q != 0, "fixture lacks fraction");
        vm.prank(holder);
        anchor.withdraw(address(names), 3, 1);
        require(raw(3) == before - Q, "partial withdrawal destroys owned fraction");
        token.mint(holder, 1);
        vm.prank(holder);
        anchor.deposit(address(names), 3, 1);
        require(raw(3) == before, "deposit loses fractional entitlement");
        check();
    }

    function testLastWholeWeiWithdrawalClosesFractionAndAllFundsDrain() public {
        fixture([uint256(3), 1, 2]);
        post(1);
        uint256 whole = anchor.balanceOf(address(names), 3);
        vm.prank(holder);
        anchor.withdraw(address(names), 3, whole);
        require(raw(3) == 0, "fraction remains after last whole wei withdrawal");
        check();
        vm.prank(holder);
        anchor.withdrawAll(address(names), 1);
        vm.prank(holder);
        anchor.withdrawAll(address(names), 2);
        require(anchor.totalCaw() == 0 && token.balanceOf(address(anchor)) == 0, "final custody stranded");
    }

    function testWithdrawAllRequiresOwnerAndRejectsEmptyWithoutStateChange() public {
        fixture([uint256(1), 2, 3]);
        uint256 before = raw(1);
        (bool ok,) = address(anchor).call(abi.encodeCall(anchor.withdrawAll, (address(names), 1)));
        require(!ok && raw(1) == before, "wrong owner closed account");
        vm.prank(holder);
        anchor.withdrawAll(address(names), 3);
        vm.prank(holder);
        (ok,) = address(anchor).call(abi.encodeCall(anchor.withdrawAll, (address(names), 3)));
        require(!ok, "empty close accepted");
        check();
    }

    function testCapacityOverflowRejectsAndRollsBackTokenTransfer() public {
        fixture([uint256(1), 2, 3]);
        uint256 amount = anchor.MAX_TOTAL_CAW_WEI();
        token.mint(holder, amount);
        uint256 wallet = token.balanceOf(holder);
        uint256 total = anchor.totalCaw();
        vm.prank(holder);
        (bool ok,) = address(anchor).call(abi.encodeCall(anchor.deposit, (address(names), 1, amount)));
        require(
            !ok && token.balanceOf(holder) == wallet && anchor.totalCaw() == total,
            "capacity rejection not atomic"
        );
        check();
    }

    function testPayerSpendingLastWholeWeiClosesFraction() public {
        fixture([uint256(3), 1, 2]);
        post(1);
        uint256 take = anchor.balanceOf(address(names), 2) - F;
        vm.prank(holder);
        anchor.withdraw(address(names), 2, take);
        require(raw(2) > F * Q && raw(2) < (F + 1) * Q, "fixture lacks payer fraction");
        post(2);
        require(raw(2) == 0, "payer residual can compound");
        check();
    }

    function testNearCapacityResidualCannotRegrowInAnyRegistrationOrder() public {
        uint256[3][6] memory orders = [
            [uint256(1), 2, 3],
            [uint256(1), 3, 2],
            [uint256(2), 1, 3],
            [uint256(2), 3, 1],
            [uint256(3), 1, 2],
            [uint256(3), 2, 1]
        ];
        uint256 small = (type(uint128).max - 2 * F + 1) / F;
        uint256 others = F * small - 1;
        for (uint256 p; p < 6; ++p) {
            fixtureAmounts(orders[p], [uint256(2 * F), others - small, small]);
            post(1);
            uint256 c = anchor.balanceOf(address(names), 3);
            vm.prank(holder);
            anchor.withdraw(address(names), 3, c);
            require(raw(3) == 0, "withdraw leaves near-zero stake");
            uint256 b = anchor.balanceOf(address(names), 2) - F;
            vm.prank(holder);
            anchor.withdraw(address(names), 2, b);
            token.mint(holder, F);
            vm.prank(holder);
            anchor.deposit(address(names), 1, F);
            for (uint256 i; i < 250; ++i) {
                post(richest());
            }
            require(raw(3) == 0, "closed residual regrew");
            require(
                anchor.balanceOf(address(names), 1) == 2 * F && anchor.balanceOf(address(names), 2) == F,
                "residual changes other allocations"
            );
        }
    }
}
