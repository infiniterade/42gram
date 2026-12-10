// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title testCAW — a practice token with no value
/// @notice TRIAL ONLY. Stands in for CAW when trying out CAW NAME minting. It is
///         not CAW, is not bridged from anywhere and has no value. Only the
///         account that deployed it can create tokens, so the deployer decides
///         who takes part in a trial. Nothing else is special: no pause, no
///         upgrade, and the minter can never be changed.
contract TestCAW is ERC20 {
    /// @notice The only account that can create testCAW. Fixed at deployment.
    address public immutable minter;

    error NotMinter(address caller);

    constructor() ERC20("testCAW (no value)", "tCAW") {
        minter = msg.sender;
    }

    /// @notice Create `amount` testCAW for `to`. 18 decimals, like CAW.
    function mint(address to, uint256 amount) external {
        if (msg.sender != minter) revert NotMinter(msg.sender);
        _mint(to, amount);
    }
}
