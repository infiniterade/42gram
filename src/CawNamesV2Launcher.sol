// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {CawNamesV2} from "./CawNamesV2.sol";
import {CawNamePrice} from "./CawNamePrice.sol";

/// @title Deploy CawNamesV2 and mint its launch names in one transaction
/// @notice CawNamesV2 mints its launch names in its constructor and takes their
///         price in CAW from whoever deploys it. A wallet cannot approve a
///         contract that does not exist yet, so this launcher does it: it takes
///         the total price from the caller, approves the address the names
///         contract is about to get, and deploys it with the caller as the
///         launch owner. If anything fails, the whole transaction reverts.
///         It can launch once, keeps nothing, and has no owner. The one call
///         is reserved to the account that deployed the launcher, so nobody
///         else can spend the window between deployment and launch; after
///         the launch the deployer holds no power over anything.
/// @dev Not audited.
contract CawNamesV2Launcher {
    using SafeERC20 for IERC20;

    /// @notice The names contract this launcher deployed (zero until then).
    CawNamesV2 public names;

    /// @notice The account that deployed this launcher; the only one that may launch.
    address public deployer;

    error AlreadyLaunched(address names);
    error NotDeployer(address caller);
    error UnexpectedAddress(address expected, address deployed);

    constructor() {
        deployer = msg.sender;
    }

    /// @notice Deploy CawNamesV2 with `settings` and mint its launch names for the
    ///         caller (settings.launchOwner is set to the caller). Only the
    ///         account that deployed this launcher may call it. The caller must
    ///         first approve this launcher for the total price in CAW (the manifesto
    ///         price of each launch name).
    function launch(CawNamesV2.Settings calldata settings) external returns (CawNamesV2 deployed) {
        if (msg.sender != deployer) revert NotDeployer(msg.sender);
        if (address(names) != address(0)) revert AlreadyLaunched(address(names));

        uint256 cost;
        for (uint256 i; i < settings.launchNames.length; ++i) {
            cost += CawNamePrice.forLength(bytes(settings.launchNames[i].name).length);
        }
        // A contract's first CREATE uses nonce 1, and this launcher creates nothing else.
        address expected = address(
            uint160(
                uint256(keccak256(abi.encodePacked(bytes1(0xd6), bytes1(0x94), address(this), bytes1(0x01))))
            )
        );
        if (cost != 0) {
            settings.caw.safeTransferFrom(msg.sender, address(this), cost);
            settings.caw.forceApprove(expected, cost);
        }
        CawNamesV2.Settings memory withOwner = settings;
        withOwner.launchOwner = msg.sender;
        deployed = _create(withOwner);
        if (address(deployed) != expected) revert UnexpectedAddress(expected, address(deployed));
        names = deployed;
    }

    /// @dev Creates the names contract (the trial launcher creates the trial version).
    function _create(CawNamesV2.Settings memory settings) internal virtual returns (CawNamesV2) {
        return new CawNamesV2(settings);
    }
}
