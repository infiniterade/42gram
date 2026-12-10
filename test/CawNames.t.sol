// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Errors, IERC721Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {CawNames} from "../src/CawNames.sol";
import {CAWDBPAnchorV2} from "../src/CAWDBPAnchorV2.sol";
import {MockCAW} from "./mocks/MockCAW.sol";

contract CawNamesTest is Test {
    MockCAW internal cawToken;
    CawNames internal names;

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal constant DEAD = 0x000000000000000000000000000000000000dEaD;

    event NameMinted(uint256 indexed tokenId, address indexed owner, string name, uint256 burnedCaw);

    function setUp() public {
        cawToken = new MockCAW(18);
        names = new CawNames(IERC20(address(cawToken)), "");
        cawToken.mint(alice, 2_000_000_000_000e18);
        cawToken.mint(bob, 2_000_000_000_000e18);
        vm.prank(alice);
        cawToken.approve(address(names), type(uint256).max);
        vm.prank(bob);
        cawToken.approve(address(names), type(uint256).max);
    }

    function _mint(address who, string memory name) internal returns (uint256) {
        vm.prank(who);
        return names.mint(name);
    }

    function test_MetadataAndConstants() public view {
        assertEq(names.name(), "CAW NAME");
        assertEq(names.symbol(), "cawNAME");
        assertEq(address(names.caw()), address(cawToken));
        assertEq(names.BURN_ADDRESS(), DEAD);
        assertEq(names.MAX_NAME_LENGTH(), 32);
        assertEq(names.totalMinted(), 0);
    }

    function test_ManifestoPriceTable() public view {
        uint256[9] memory whole = [
            uint256(0),
            1_000_000_000_000,
            240_000_000_000,
            60_000_000_000,
            6_000_000_000,
            200_000_000,
            20_000_000,
            10_000_000,
            1_000_000
        ];
        for (uint256 length = 1; length <= 8; ++length) {
            assertEq(names.priceOf(length), whole[length] * 1e18);
        }
        assertEq(names.priceOf(32), 1_000_000e18);
    }

    function test_PriceRejectsEmptyAndTooLong() public {
        vm.expectRevert(CawNames.InvalidName.selector);
        names.priceOf(0);
        vm.expectRevert(CawNames.InvalidName.selector);
        names.priceOf(33);
    }

    function test_MintBurnsExactPriceAndRecordsName() public {
        uint256 before = cawToken.balanceOf(alice);
        vm.expectEmit(true, true, false, true, address(names));
        emit NameMinted(1, alice, "poorboy", 10_000_000e18);
        uint256 id = _mint(alice, "poorboy");
        assertEq(id, 1);
        assertEq(names.ownerOf(1), alice);
        assertEq(names.nameOf(1), "poorboy");
        assertEq(names.idOf("poorboy"), 1);
        assertEq(names.totalMinted(), 1);
        assertEq(cawToken.balanceOf(DEAD), 10_000_000e18);
        assertEq(before - cawToken.balanceOf(alice), 10_000_000e18);
        assertEq(cawToken.balanceOf(address(names)), 0, "the contract never holds CAW");
        assertFalse(names.isAvailable("poorboy"));
        assertTrue(names.isAvailable("poorgirl"));
        assertEq(_mint(bob, "a1"), 2);
        assertEq(cawToken.balanceOf(DEAD), 10_000_000e18 + 240_000_000_000e18);
    }

    function test_RejectsInvalidNames() public {
        string[8] memory bad = [
            "",
            "Caw",
            "caw!",
            "caw name",
            "caw_name",
            "caw-name",
            unicode"ｃａｗ",
            "abcdefghijklmnopqrstuvwxyz0123456"
        ];
        for (uint256 i; i < bad.length; ++i) {
            assertFalse(names.isValidName(bad[i]));
            assertFalse(names.isAvailable(bad[i]));
            vm.prank(alice);
            vm.expectRevert(CawNames.InvalidName.selector);
            names.mint(bad[i]);
        }
        assertTrue(names.isValidName("abcdefghijklmnopqrstuvwxyz012345"));
        assertTrue(names.isValidName("0"));
        assertEq(cawToken.balanceOf(DEAD), 0);
    }

    function test_NamesAreUnique() public {
        _mint(alice, "cawdev");
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(CawNames.NameTaken.selector, 1));
        names.mint("cawdev");
        assertEq(names.ownerOf(1), alice);
    }

    function test_RequiresAllowanceAndBalance() public {
        address carol = makeAddr("carol");
        cawToken.mint(carol, 1_000_000e18);
        vm.prank(carol);
        vm.expectRevert(
            abi.encodeWithSelector(
                IERC20Errors.ERC20InsufficientAllowance.selector, address(names), 0, 1_000_000e18
            )
        );
        names.mint("carolcaw");
        vm.prank(carol);
        cawToken.approve(address(names), type(uint256).max);
        vm.prank(carol);
        vm.expectRevert(
            abi.encodeWithSelector(
                IERC20Errors.ERC20InsufficientBalance.selector, carol, 1_000_000e18, 10_000_000e18
            )
        );
        names.mint("carolca");
        assertEq(names.totalMinted(), 0, "failed mints leave no state");
        assertEq(names.idOf("carolca"), 0);
        vm.prank(carol);
        assertEq(names.mint("carolcaw"), 1);
    }

    function test_TransferMovesTheAccountAndKeepsTheName() public {
        _mint(alice, "hunter");
        vm.prank(alice);
        names.transferFrom(alice, bob, 1);
        assertEq(names.ownerOf(1), bob);
        assertEq(names.nameOf(1), "hunter");
        assertEq(names.idOf("hunter"), 1);
    }

    function test_TokenUriIsOnChainJson() public {
        _mint(alice, "poorboy");
        string memory uri = names.tokenURI(1);
        assertEq(_prefix(uri, 29), "data:application/json;base64,");
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, 2));
        names.tokenURI(2);
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, 2));
        names.nameOf(2);
    }

    string internal constant AT_MARK =
        '<rect x="112" y="44" width="176" height="176" rx="44" fill="#151426"/><text x="200" y="172" fill="#fac237" font-family="monospace" font-size="120" font-weight="700" text-anchor="middle">@</text>';

    /// @dev Rebuilds the full card so any change to the on-chain artwork is deliberate.
    function _expectedUri(string memory name, uint256 id, string memory corner)
        internal
        view
        returns (string memory)
    {
        uint256 size = 533 / (bytes(name).length + 1);
        if (size > 36) size = 36;
        string memory svg = string.concat(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="#fac237"/>',
            corner,
            '<rect x="40" y="318" width="320" height="2" fill="#151426" opacity="0.25"/>',
            '<text x="40" y="290" fill="#151426" font-family="monospace" font-weight="700" font-size="',
            Strings.toString(size),
            '">@',
            name,
            '</text><text x="40" y="352" fill="#151426" opacity="0.7" font-family="monospace" font-size="15">CAW NAME #',
            Strings.toString(id),
            "</text></svg>"
        );
        string memory json = string.concat(
            '{"name":"',
            name,
            '","description":"caw.is username. Minted by burning CAW.","image":"data:image/svg+xml;base64,',
            vm.toBase64(svg),
            '","attributes":[{"trait_type":"length","value":',
            Strings.toString(bytes(name).length),
            "}]}"
        );
        return string.concat("data:application/json;base64,", vm.toBase64(json));
    }

    function test_CardUsesCawColoursAndAtMarkByDefault() public {
        assertEq(names.mark(), "");
        _mint(alice, "poorboy");
        assertEq(names.tokenURI(1), _expectedUri("poorboy", 1, AT_MARK));
        _mint(bob, "abcdefghijklmnopqrstuvwxyz012345");
        assertEq(names.tokenURI(2), _expectedUri("abcdefghijklmnopqrstuvwxyz012345", 2, AT_MARK));
    }

    function test_DeployerMarkIsDrawnInTheCorner() public {
        string memory markUri =
            "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=";
        CawNames marked = new CawNames(IERC20(address(cawToken)), markUri);
        assertEq(marked.mark(), markUri);
        vm.startPrank(alice);
        cawToken.approve(address(marked), type(uint256).max);
        marked.mint("poorboy");
        vm.stopPrank();
        assertEq(
            marked.tokenURI(1),
            _expectedUri(
                "poorboy",
                1,
                string.concat('<image x="112" y="44" width="176" height="176" href="', markUri, '"/>')
            )
        );
        assertTrue(names.isValidMark("data:image/png;base64,iVBORw0KGgo="));
    }

    function test_RejectsUnsafeOrOversizedMarks() public {
        string[7] memory bad = [
            "data:image/svg+xml;base64,",
            'data:image/svg+xml;base64,AAAA" onload="x',
            "data:image/svg+xml,<svg/>",
            "data:text/html;base64,PHN2Zy8+",
            "https://example.com/caw.svg",
            "DATA:IMAGE/PNG;BASE64,AAAA",
            "data:image/png;base64,AA AA"
        ];
        for (uint256 i; i < bad.length; ++i) {
            assertFalse(names.isValidMark(bad[i]));
            vm.expectRevert(CawNames.InvalidMark.selector);
            new CawNames(IERC20(address(cawToken)), bad[i]);
        }
        bytes memory big =
            bytes(string.concat("data:image/png;base64,", new string(names.MAX_MARK_LENGTH() - 21)));
        for (uint256 i = 22; i < big.length; ++i) {
            big[i] = "A";
        }
        assertEq(big.length, names.MAX_MARK_LENGTH() + 1);
        assertFalse(names.isValidMark(string(big)));
        vm.expectRevert(CawNames.InvalidMark.selector);
        new CawNames(IERC20(address(cawToken)), string(big));
        assembly {
            mstore(big, sub(mload(big), 1))
        }
        assertTrue(names.isValidMark(string(big)));
    }

    function testFuzz_MarkRejectsNonBase64Bytes(uint8 c) public view {
        bool base64 = (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39)
            || c == 0x2b || c == 0x2f || c == 0x3d;
        bytes memory raw = bytes("data:image/svg+xml;base64,AAAA");
        raw[27] = bytes1(c);
        assertEq(names.isValidMark(string(raw)), base64);
    }

    function test_ConstructorRejectsNonContractAndWrongDecimals() public {
        vm.expectRevert(abi.encodeWithSelector(CawNames.InvalidCawToken.selector, address(0xCA11)));
        new CawNames(IERC20(address(0xCA11)), "");
        MockCAW six = new MockCAW(6);
        vm.expectRevert(abi.encodeWithSelector(CawNames.InvalidCawToken.selector, address(six)));
        new CawNames(IERC20(address(six)), "");
    }

    function test_NamesAreAccountsForAnchorV2() public {
        address[] memory collections = new address[](1);
        collections[0] = address(names);
        CAWDBPAnchorV2 anchor = new CAWDBPAnchorV2(collections);
        _mint(alice, "poorboy");
        bytes memory envelope = hex"a1617601";
        vm.prank(alice, alice);
        anchor.publishEvent(address(names), 1, 0, keccak256(envelope), envelope);
        assertEq(anchor.nextCommitIndex(address(names), 1), 1);
        vm.prank(bob, bob);
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV2.NotTokenOwner.selector, alice, bob));
        anchor.publishEvent(address(names), 1, 1, keccak256(envelope), envelope);
    }

    function testFuzz_ValidNamesRoundTrip(uint256 seed, uint8 rawLength) public {
        uint256 length = bound(rawLength, 8, 32);
        bytes memory raw = new bytes(length);
        bytes memory alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
        for (uint256 i; i < length; ++i) {
            raw[i] = alphabet[uint256(keccak256(abi.encode(seed, i))) % alphabet.length];
        }
        string memory name = string(raw);
        uint256 id = _mint(alice, name);
        assertEq(names.idOf(name), id);
        assertEq(names.nameOf(id), name);
        assertEq(cawToken.balanceOf(DEAD), 1_000_000e18);
    }

    function testFuzz_RejectsAnyOtherByte(uint8 c) public {
        vm.assume(!((c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39)));
        bytes memory raw = bytes("abcdefgh");
        raw[3] = bytes1(c);
        assertFalse(names.isValidName(string(raw)));
    }

    function _prefix(string memory value, uint256 length) internal pure returns (string memory) {
        bytes memory raw = bytes(value);
        bytes memory out = new bytes(length);
        for (uint256 i; i < length; ++i) {
            out[i] = raw[i];
        }
        return string(out);
    }
}
