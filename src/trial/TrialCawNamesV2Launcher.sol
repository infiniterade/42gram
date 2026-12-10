// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {CawNamesV2} from "../CawNamesV2.sol";
import {CawNamesV2Launcher} from "../CawNamesV2Launcher.sol";
import {TrialCawNamesV2} from "./TrialCawNamesV2.sol";

/// @title Launcher for CAW NAME TEST V2 (trial only)
/// @notice CawNamesV2Launcher, creating TrialCawNamesV2 instead of CawNamesV2.
contract TrialCawNamesV2Launcher is CawNamesV2Launcher {
    function _create(CawNamesV2.Settings memory settings) internal override returns (CawNamesV2) {
        return new TrialCawNamesV2(settings);
    }
}
