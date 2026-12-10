// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {CawNamesV2} from "../CawNamesV2.sol";

/// @title CAW NAME TEST V2 — trial deployment of CawNamesV2
/// @notice TRIAL ONLY. Exactly the CawNamesV2 rules (names, prices, burning,
///         delivery list, launch names, card, no administrator), paid for with a
///         practice token instead of CAW. Only the collection name and symbol
///         differ, so wallets and explorers show that these are not real CAW NAMEs.
contract TrialCawNamesV2 is CawNamesV2 {
    constructor(Settings memory settings) CawNamesV2(settings) {}

    function name() public pure override returns (string memory) {
        return "CAW NAME TEST V2";
    }

    function symbol() public pure override returns (string memory) {
        return "tcawNAME2";
    }
}
