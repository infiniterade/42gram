// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {CAWDBPAnchorV4Bound} from "../../src/CAWDBPAnchorV4Bound.sol";

contract CallbackNames is ERC721 {
    constructor() ERC721("Local callback names", "TEST") {}

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }
}

contract CallbackCAW is ERC20 {
    CAWDBPAnchorV4Bound private target;
    address private names;
    uint8 private mode;
    bool public attempted;
    bool public succeeded;
    constructor() ERC20("Local callback token", "testCAW") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function arm(CAWDBPAnchorV4Bound a, address n, uint8 m) external {
        target = a;
        names = n;
        mode = m;
        _approve(address(this), address(a), type(uint256).max);
    }

    function transferFrom(address from, address to, uint256 value) public override returns (bool) {
        bool ok = super.transferFrom(from, to, value);
        if (mode == 1) {
            mode = 0;
            attempted = true;
            (succeeded,) = address(target).call(abi.encodeCall(target.deposit, (names, 2, 1 ether)));
        }
        return ok;
    }

    function transfer(address to, uint256 value) public override returns (bool) {
        bool ok = super.transfer(to, value);
        if (mode == 2) {
            mode = 0;
            attempted = true;
            (succeeded,) = address(target).call(abi.encodeCall(target.withdraw, (names, 2, 1 ether)));
        }
        return ok;
    }
}

contract LedgerCallbackTest {
    CallbackCAW token;
    CallbackNames names;
    CAWDBPAnchorV4Bound anchor;

    function setUp() public {
        token = new CallbackCAW();
        names = new CallbackNames();
        names.mint(address(this), 1);
        names.mint(address(token), 2);
        address[] memory collections = new address[](1);
        collections[0] = address(names);
        anchor = new CAWDBPAnchorV4Bound(token, collections);
        token.mint(address(this), 100 ether);
        token.mint(address(token), 10 ether);
        token.approve(address(anchor), type(uint256).max);
        anchor.deposit(address(names), 1, 10 ether);
        anchor.deposit(address(names), 2, 10 ether);
    }

    function check(uint256 first, uint256 total) private view {
        require(token.attempted() && !token.succeeded(), "callback reentry not rejected");
        require(anchor.balanceOf(address(names), 1) == first, "outer balance differs");
        require(anchor.balanceOf(address(names), 2) == 10 ether, "callback changed balance");
        require(anchor.totalCaw() == total && token.balanceOf(address(anchor)) == total, "custody differs");
    }

    function testDepositCallbackCannotEnterDepositOrDistortReceivedAmount() public {
        token.arm(anchor, address(names), 1);
        anchor.deposit(address(names), 1, 1 ether);
        check(11 ether, 21 ether);
    }

    function testWithdrawalCallbackCannotEnterWithdrawal() public {
        token.arm(anchor, address(names), 2);
        anchor.withdraw(address(names), 1, 1 ether);
        check(9 ether, 19 ether);
    }
}
