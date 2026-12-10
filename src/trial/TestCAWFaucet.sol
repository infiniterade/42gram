// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title testCAW with a daily claim — a practice token with no value, for the public testnet
/// @notice TESTNET ONLY. Stands in for CAW on the 42 Chain Testnet so that anyone can try
///         42GRAM, 42Channel and 42gAvaterMaker for free. It is not CAW, is not bridged from
///         anywhere and has no value. Any account can claim `CLAIM_AMOUNT` once every
///         `CLAIM_INTERVAL`; the account that placed it can also create tokens (to set up a
///         validator, for example). Nothing else is special: no pause, no upgrade, no owner
///         functions, and the amounts and the minter can never be changed.
contract TestCAWFaucet is ERC20 {
    /// @notice What one claim gives: 10,000,000 testCAW (18 decimals, like CAW).
    uint256 public constant CLAIM_AMOUNT = 10_000_000 ether;
    /// @notice How long an account waits between two claims.
    uint256 public constant CLAIM_INTERVAL = 1 days;

    /// @notice The only account that can create testCAW besides the claims. Fixed at deployment.
    address public immutable minter;
    /// @notice When each account claimed last (0: never).
    mapping(address account => uint256 time) public lastClaimAt;

    event Claimed(address indexed account, uint256 amount);

    error NotMinter(address caller);
    error ClaimTooSoon(uint256 nextClaimAt);

    constructor() ERC20("testCAW (no value)", "tCAW") {
        minter = msg.sender;
    }

    /// @notice When `account` can claim next (now or earlier: it can claim now).
    function nextClaimAt(address account) public view returns (uint256) {
        uint256 last = lastClaimAt[account];
        return last == 0 ? 0 : last + CLAIM_INTERVAL;
    }

    /// @notice Give the caller `CLAIM_AMOUNT` testCAW, once every `CLAIM_INTERVAL`.
    function claim() external {
        uint256 next = nextClaimAt(msg.sender);
        if (block.timestamp < next) revert ClaimTooSoon(next);
        lastClaimAt[msg.sender] = block.timestamp;
        _mint(msg.sender, CLAIM_AMOUNT);
        emit Claimed(msg.sender, CLAIM_AMOUNT);
    }

    /// @notice Create `amount` testCAW for `to`. Only the account that placed this contract.
    function mint(address to, uint256 amount) external {
        if (msg.sender != minter) revert NotMinter(msg.sender);
        _mint(to, amount);
    }
}
