// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

/// @title The CAW manifesto's price table for CAW NAMEs (V2)
/// @notice CAW (18 decimals) burned to mint a name of `length` characters.
///         Names are 1-255 characters, as on caw.is. It can never be changed.
library CawNamePrice {
    uint256 internal constant MAX_NAME_LENGTH = 255;

    error InvalidName();

    function forLength(uint256 length) internal pure returns (uint256) {
        if (length == 0 || length > MAX_NAME_LENGTH) revert InvalidName();
        uint256 whole;
        if (length == 1) whole = 1_000_000_000_000;
        else if (length == 2) whole = 240_000_000_000;
        else if (length == 3) whole = 60_000_000_000;
        else if (length == 4) whole = 6_000_000_000;
        else if (length == 5) whole = 200_000_000;
        else if (length == 6) whole = 20_000_000;
        else if (length == 7) whole = 10_000_000;
        else whole = 1_000_000;
        return whole * 1e18;
    }
}
