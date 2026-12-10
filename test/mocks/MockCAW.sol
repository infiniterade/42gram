// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice TEST ONLY: an 18-decimal CAW stand-in with permissionless minting.
contract MockCAW is ERC20 {
    uint8 private immutable _decimals;

    constructor(uint8 decimals_) ERC20("A Hunters Dream (mock)", "CAW") {
        _decimals = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
