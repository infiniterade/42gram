// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Errors, IERC721Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {CawNamesV2} from "../src/CawNamesV2.sol";
import {CawNamesV2Launcher} from "../src/CawNamesV2Launcher.sol";
import {TrialCawNamesV2Launcher} from "../src/trial/TrialCawNamesV2Launcher.sol";
import {MockCAW} from "./mocks/MockCAW.sol";
import {TestTree} from "./CawNamesV2.t.sol";

/// Launch names: QL1 #1 elonmusk and #2 donaldtrump are left off the delivery
/// list, and the operator mints them, with the same numbers, when the names
/// contract is deployed, before any delivery, at the normal price.
contract CawNamesV2LauncherTest is Test {
    MockCAW internal cawToken;
    CawNamesV2Launcher internal launcher;

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal operator = makeAddr("operator");
    address internal someone = makeAddr("someone");
    address internal constant DEAD = 0x000000000000000000000000000000000000dEaD;
    uint256 internal constant FIRST_MINT_ID = 3928;

    uint256[] internal ids = [190, 1983, 3927];
    address[] internal owners;
    string[] internal listed;
    bytes32[] internal leaves;
    bytes32 internal root;

    function setUp() public {
        cawToken = new MockCAW(18);
        owners = [alice, bob, alice];
        listed = ["neptune", "123456789012345678901234567890123456789012345678901", "caw"];
        for (uint256 i; i < ids.length; ++i) {
            leaves.push(TestTree.leaf(ids[i], owners[i], listed[i]));
        }
        root = TestTree.root(leaves);
        vm.prank(operator);
        launcher = new CawNamesV2Launcher();
        cawToken.mint(operator, 10_000_000e18);
        cawToken.mint(someone, 10_000_000e18);
        vm.prank(operator);
        cawToken.approve(address(launcher), type(uint256).max);
    }

    function _settings(CawNamesV2.LaunchName[] memory launchNames)
        internal
        view
        returns (CawNamesV2.Settings memory)
    {
        return CawNamesV2.Settings(
            IERC20(address(cawToken)), "", root, ids.length, FIRST_MINT_ID, launchNames, address(0)
        );
    }

    function _names(uint256 id0, string memory name0, uint256 id1, string memory name1)
        internal
        pure
        returns (CawNamesV2.LaunchName[] memory out)
    {
        out = new CawNamesV2.LaunchName[](2);
        out[0] = CawNamesV2.LaunchName(id0, name0);
        out[1] = CawNamesV2.LaunchName(id1, name1);
    }

    /// QL1 #1 elonmusk and #2 donaldtrump, with the same numbers.
    function _pair() internal pure returns (CawNamesV2.LaunchName[] memory) {
        return _names(1, "elonmusk", 2, "donaldtrump");
    }

    function _drops(uint256 from, uint256 to) internal view returns (CawNamesV2.Drop[] memory out) {
        out = new CawNamesV2.Drop[](to - from);
        for (uint256 i = from; i < to; ++i) {
            out[i - from] = CawNamesV2.Drop(ids[i], owners[i], listed[i], TestTree.proof(leaves, i));
        }
    }

    function _launch() internal returns (CawNamesV2 names) {
        vm.prank(operator);
        names = launcher.launch(_settings(_pair()));
    }

    function test_LaunchNamesAreMintedFirstWithTheirQl1Ids() public {
        CawNamesV2 names = _launch();
        assertEq(address(launcher.names()), address(names));
        assertEq(names.ownerOf(1), operator);
        assertEq(names.nameOf(1), "elonmusk");
        assertEq(names.idOf("elonmusk"), 1);
        assertEq(names.ownerOf(2), operator);
        assertEq(names.nameOf(2), "donaldtrump");
        assertEq(names.launchCount(), 2);
        assertEq(names.totalMinted(), 0);
        assertEq(cawToken.balanceOf(DEAD), 2_000_000e18, "1,000,000 CAW burned for each");
        assertEq(cawToken.balanceOf(operator), 8_000_000e18);
        assertEq(cawToken.balanceOf(address(launcher)), 0, "the launcher keeps nothing");
        assertEq(cawToken.allowance(address(launcher), address(names)), 0);
        assertEq(names.balanceOf(address(launcher)), 0);

        // Nothing is delivered yet and minting is closed for everyone.
        assertEq(names.airdropped(), 0);
        assertFalse(names.mintOpen());
        vm.startPrank(someone);
        cawToken.approve(address(names), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.AirdropNotFinished.selector, 0, 3));
        names.mint("newname");
        vm.stopPrank();
    }

    function test_DeliveryAndMintingContinueAfterTheLaunchNames() public {
        CawNamesV2 names = _launch();
        names.airdrop(_drops(0, 3));
        assertEq(names.ownerOf(1983), bob);
        assertTrue(names.mintOpen());

        vm.startPrank(someone);
        cawToken.approve(address(names), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.NameTaken.selector, 1));
        names.mint("elonmusk");
        assertEq(names.mint("newname"), FIRST_MINT_ID, "minted names still start at firstMintId");
        vm.stopPrank();
    }

    function test_LaunchesOnce() public {
        CawNamesV2 names = _launch();
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2Launcher.AlreadyLaunched.selector, address(names)));
        launcher.launch(_settings(_pair()));
    }

    function test_NeedsTheCallersCaw() public {
        vm.startPrank(someone); // has CAW but has not approved their own launcher
        CawNamesV2Launcher own = new CawNamesV2Launcher();
        vm.expectRevert(
            abi.encodeWithSelector(
                IERC20Errors.ERC20InsufficientAllowance.selector, address(own), 0, 2_000_000e18
            )
        );
        own.launch(_settings(_pair()));
        vm.stopPrank();
        assertEq(address(own.names()), address(0), "a failed launch can be tried again");
    }

    function test_BadLaunchNamesRevertTheWholeLaunch() public {
        vm.startPrank(operator);
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.NameTaken.selector, 1));
        launcher.launch(_settings(_names(1, "elonmusk", 2, "elonmusk")));

        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721InvalidSender.selector, address(0)));
        launcher.launch(_settings(_names(1, "elonmusk", 1, "donaldtrump")));

        vm.expectRevert(CawNamesV2.InvalidName.selector);
        launcher.launch(_settings(_names(1, "elonmusk", 2, "Uppercase")));

        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.InvalidLaunchId.selector, 0));
        launcher.launch(_settings(_names(1, "elonmusk", 0, "donaldtrump")));

        // Launch IDs are QL1 numbers, below firstMintId, so they never meet minted IDs.
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.InvalidLaunchId.selector, FIRST_MINT_ID));
        launcher.launch(_settings(_names(1, "elonmusk", FIRST_MINT_ID, "donaldtrump")));
        vm.stopPrank();
        assertEq(cawToken.balanceOf(operator), 10_000_000e18);
    }

    function test_NoLaunchNames() public {
        // Someone else's launcher is theirs to launch (they deployed it).
        vm.startPrank(someone);
        CawNamesV2Launcher own = new CawNamesV2Launcher();
        CawNamesV2 names = own.launch(_settings(new CawNamesV2.LaunchName[](0)));
        vm.stopPrank();
        assertEq(names.launchCount(), 0);
        assertEq(cawToken.balanceOf(someone), 10_000_000e18);
    }

    function test_DeployerIsTheDeployingAccount() public view {
        assertEq(launcher.deployer(), operator);
    }

    function test_OnlyTheDeployerCanLaunch() public {
        // A third party with CAW and an approval still cannot launch: the one
        // launch is reserved to the account that deployed the launcher, so the
        // window between placing the launcher and launching cannot be spent
        // by anyone else. Their CAW is not taken either.
        vm.startPrank(someone);
        cawToken.approve(address(launcher), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2Launcher.NotDeployer.selector, someone));
        launcher.launch(_settings(_pair()));
        vm.stopPrank();
        assertEq(address(launcher.names()), address(0), "the launcher is still unused");
        assertEq(cawToken.balanceOf(someone), 10_000_000e18, "nothing was taken from the third party");
        assertEq(cawToken.balanceOf(operator), 10_000_000e18);

        // The deployer can still launch afterwards, exactly as before.
        CawNamesV2 names = _launch();
        assertEq(names.ownerOf(1), operator);
        assertEq(names.ownerOf(2), operator);
        assertEq(cawToken.balanceOf(DEAD), 2_000_000e18);
    }

    function test_LaunchNamesNeedAnOwner() public {
        vm.expectRevert(CawNamesV2.InvalidLaunchOwner.selector);
        new CawNamesV2(
            CawNamesV2.Settings(
                IERC20(address(cawToken)), "", root, ids.length, FIRST_MINT_ID, _pair(), address(0)
            )
        );
    }

    function test_ALaunchNameOrIdOnTheListCouldNeverBeDelivered() public {
        // Why the list builder refuses a launch name or ID that is on the list.
        CawNamesV2.LaunchName[] memory one = new CawNamesV2.LaunchName[](1);
        one[0] = CawNamesV2.LaunchName(5, "neptune"); // listed as #190
        vm.prank(operator);
        CawNamesV2 names = launcher.launch(_settings(one));
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.NameTaken.selector, 5));
        names.airdrop(_drops(0, 1));
        assertFalse(names.mintOpen());

        cawToken.mint(operator, 1_000_000e18); // the first launch spent 10,000,000 CAW on neptune
        vm.startPrank(operator);
        CawNamesV2Launcher second = new CawNamesV2Launcher();
        cawToken.approve(address(second), type(uint256).max);
        one[0] = CawNamesV2.LaunchName(190, "elonmusk"); // #190 is listed (neptune)
        names = second.launch(_settings(one));
        vm.stopPrank();
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721InvalidSender.selector, address(0)));
        names.airdrop(_drops(0, 1));
    }
}

contract TrialCawNamesV2LauncherTest is Test {
    function test_TrialLauncherCreatesTheTrialCollection() public {
        MockCAW cawToken = new MockCAW(18);
        address operator = makeAddr("operator");
        vm.prank(operator);
        TrialCawNamesV2Launcher launcher = new TrialCawNamesV2Launcher();
        cawToken.mint(operator, 2_000_000e18);
        CawNamesV2.LaunchName[] memory pair = new CawNamesV2.LaunchName[](2);
        pair[0] = CawNamesV2.LaunchName(1, "elonmusk");
        pair[1] = CawNamesV2.LaunchName(2, "donaldtrump");
        vm.startPrank(operator);
        cawToken.approve(address(launcher), type(uint256).max);
        CawNamesV2 names = launcher.launch(
            CawNamesV2.Settings(IERC20(address(cawToken)), "", keccak256("root"), 1, 3928, pair, address(0))
        );
        vm.stopPrank();
        assertEq(names.name(), "CAW NAME TEST V2");
        assertEq(names.symbol(), "tcawNAME2");
        assertEq(names.ownerOf(1), operator);
        assertEq(names.nameOf(2), "donaldtrump");
        assertEq(cawToken.balanceOf(0x000000000000000000000000000000000000dEaD), 2_000_000e18);
        assertEq(address(launcher.names()), address(names));
    }
}
