// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CawNames} from "../CawNames.sol";

/// @title CAW NAME TEST — trial deployment of CawNames
/// @notice TRIAL ONLY. Exactly the CawNames rules (names, prices, burning,
///         no administrator), paid for with a practice token instead of CAW.
///         Only the collection name and symbol differ, so wallets and explorers
///         show that these are not the real CAW NAME accounts.
contract TrialCawNames is CawNames {
    constructor(IERC20 practiceToken, string memory markDataUri) CawNames(practiceToken, markDataUri) {}

    function name() public pure override returns (string memory) {
        return "CAW NAME TEST";
    }

    function symbol() public pure override returns (string memory) {
        return "tcawNAME";
    }
}
