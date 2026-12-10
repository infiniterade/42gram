// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {Hashes} from "@openzeppelin/contracts/utils/cryptography/Hashes.sol";
import {CawNamesV2} from "../src/CawNamesV2.sol";
import {CAWDBPAnchorV2} from "../src/CAWDBPAnchorV2.sol";
import {MockCAW} from "./mocks/MockCAW.sol";

/// @dev Builds a Merkle tree with sorted-pair hashing (what MerkleProof and the
///      OpenZeppelin StandardMerkleTree use); an odd node moves up unchanged.
library TestTree {
    function leaf(uint256 tokenId, address owner, string memory name) internal pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(tokenId, owner, name))));
    }

    function root(bytes32[] memory layer) internal pure returns (bytes32) {
        while (layer.length > 1) layer = _up(layer);
        return layer[0];
    }

    function proof(bytes32[] memory layer, uint256 index) internal pure returns (bytes32[] memory out) {
        bytes32[] memory tmp = new bytes32[](64);
        uint256 count;
        while (layer.length > 1) {
            uint256 sibling = index ^ 1;
            if (sibling < layer.length) tmp[count++] = layer[sibling];
            layer = _up(layer);
            index /= 2;
        }
        out = new bytes32[](count);
        for (uint256 i; i < count; ++i) {
            out[i] = tmp[i];
        }
    }

    function _up(bytes32[] memory layer) private pure returns (bytes32[] memory next) {
        next = new bytes32[]((layer.length + 1) / 2);
        for (uint256 i; i < next.length; ++i) {
            uint256 a = 2 * i;
            next[i] = a + 1 < layer.length ? Hashes.commutativeKeccak256(layer[a], layer[a + 1]) : layer[a];
        }
    }
}

contract CawNamesV2Test is Test {
    MockCAW internal cawToken;
    CawNamesV2 internal names;

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal constant DEAD = 0x000000000000000000000000000000000000dEaD;

    // A small QL1-like list: IDs keep their QL1 numbers and are not contiguous
    // (a name held by a contract was left out), and #1983 is 51 digits long.
    uint256 internal constant FIRST_MINT_ID = 3928;
    uint256[] internal ids;
    address[] internal owners;
    string[] internal listed;
    bytes32[] internal leaves;
    bytes32 internal root;

    event NameMinted(uint256 indexed tokenId, address indexed owner, string name, uint256 burnedCaw);
    event NameAirdropped(uint256 indexed tokenId, address indexed owner, string name);

    string internal constant LONG51 = "123456789012345678901234567890123456789012345678901";
    CawNamesV2.LaunchName[] internal NONE;

    function setUp() public {
        cawToken = new MockCAW(18);
        _add(1, alice, "elonmusk");
        _add(2, bob, "donaldtrump");
        _add(190, alice, "neptune");
        _add(1983, carol, LONG51);
        _add(3927, bob, "caw");
        root = TestTree.root(leaves);
        names = new CawNamesV2(
            CawNamesV2.Settings(
                IERC20(address(cawToken)), "", root, ids.length, FIRST_MINT_ID, NONE, address(0)
            )
        );

        cawToken.mint(alice, 2_000_000_000_000e18);
        cawToken.mint(bob, 2_000_000_000_000e18);
        vm.prank(alice);
        cawToken.approve(address(names), type(uint256).max);
        vm.prank(bob);
        cawToken.approve(address(names), type(uint256).max);
    }

    function _add(uint256 id, address owner, string memory name) internal {
        ids.push(id);
        owners.push(owner);
        listed.push(name);
        leaves.push(TestTree.leaf(id, owner, name));
    }

    function _drop(uint256 i) internal view returns (CawNamesV2.Drop memory) {
        return CawNamesV2.Drop(ids[i], owners[i], listed[i], TestTree.proof(leaves, i));
    }

    function _drops(uint256 from, uint256 to) internal view returns (CawNamesV2.Drop[] memory out) {
        out = new CawNamesV2.Drop[](to - from);
        for (uint256 i = from; i < to; ++i) {
            out[i - from] = _drop(i);
        }
    }

    function _deliverAll() internal {
        names.airdrop(_drops(0, ids.length));
    }

    function _mint(address who, string memory name) internal returns (uint256) {
        vm.prank(who);
        return names.mint(name);
    }

    function _repeat(bytes1 c, uint256 length) internal pure returns (string memory) {
        bytes memory raw = new bytes(length);
        for (uint256 i; i < length; ++i) {
            raw[i] = c;
        }
        return string(raw);
    }

    // ---------------------------------------------------------------- set-up

    function test_MetadataAndConstants() public view {
        assertEq(names.name(), "CAW NAME");
        assertEq(names.symbol(), "cawNAME");
        assertEq(address(names.caw()), address(cawToken));
        assertEq(names.BURN_ADDRESS(), DEAD);
        assertEq(names.MAX_NAME_LENGTH(), 255);
        assertEq(names.airdropRoot(), root);
        assertEq(names.airdropTotal(), 5);
        assertEq(names.firstMintId(), FIRST_MINT_ID);
        assertEq(names.airdropped(), 0);
        assertEq(names.totalMinted(), 0);
        assertFalse(names.mintOpen());
    }

    function test_ConstructorRejectsInconsistentLists() public {
        IERC20 token = IERC20(address(cawToken));
        vm.expectRevert(CawNamesV2.InvalidAirdropList.selector);
        new CawNamesV2(CawNamesV2.Settings(token, "", bytes32(0), 0, 0, NONE, address(0)));
        vm.expectRevert(CawNamesV2.InvalidAirdropList.selector);
        new CawNamesV2(CawNamesV2.Settings(token, "", root, 5, 5, NONE, address(0))); // five IDs cannot all be below 5
        vm.expectRevert(CawNamesV2.InvalidAirdropList.selector);
        new CawNamesV2(CawNamesV2.Settings(token, "", root, 0, 10, NONE, address(0))); // a root with no names
        vm.expectRevert(CawNamesV2.InvalidAirdropList.selector);
        new CawNamesV2(CawNamesV2.Settings(token, "", bytes32(0), 3, 10, NONE, address(0))); // names with no root
        new CawNamesV2(CawNamesV2.Settings(token, "", root, 5, 6, NONE, address(0)));
        CawNamesV2 plain = new CawNamesV2(CawNamesV2.Settings(token, "", bytes32(0), 0, 1, NONE, address(0)));
        assertTrue(plain.mintOpen());
    }

    function test_ConstructorRejectsNonContractAndWrongDecimals() public {
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.InvalidCawToken.selector, address(0xCA11)));
        new CawNamesV2(CawNamesV2.Settings(IERC20(address(0xCA11)), "", bytes32(0), 0, 1, NONE, address(0)));
        MockCAW six = new MockCAW(6);
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.InvalidCawToken.selector, address(six)));
        new CawNamesV2(CawNamesV2.Settings(IERC20(address(six)), "", bytes32(0), 0, 1, NONE, address(0)));
        vm.expectRevert(CawNamesV2.InvalidMark.selector);
        new CawNamesV2(
            CawNamesV2.Settings(
                IERC20(address(cawToken)), "https://example.com/caw.svg", bytes32(0), 0, 1, NONE, address(0)
            )
        );
    }

    // ---------------------------------------------------------------- delivery

    function test_DeliversListedNamesFreeWithTheirQl1Ids() public {
        uint256 supply = cawToken.totalSupply();
        uint256 aliceCaw = cawToken.balanceOf(alice);
        vm.expectEmit(true, true, false, true, address(names));
        emit NameAirdropped(1983, carol, LONG51);
        vm.prank(makeAddr("anyone"));
        names.airdrop(_drops(3, 4));
        assertEq(names.ownerOf(1983), carol);
        assertEq(names.nameOf(1983), LONG51);
        assertEq(names.idOf(LONG51), 1983);
        assertEq(names.airdropped(), 1);

        _deliverAll();
        for (uint256 i; i < ids.length; ++i) {
            assertEq(names.ownerOf(ids[i]), owners[i]);
            assertEq(names.nameOf(ids[i]), listed[i]);
            assertEq(names.idOf(listed[i]), ids[i]);
        }
        assertEq(names.airdropped(), 5);
        assertEq(names.balanceOf(alice), 2);
        assertTrue(names.mintOpen());
        assertEq(cawToken.totalSupply(), supply, "no CAW moves");
        assertEq(cawToken.balanceOf(alice), aliceCaw);
        assertEq(cawToken.balanceOf(DEAD), 0);
    }

    function test_MintIsClosedUntilEveryListedNameIsDelivered() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.AirdropNotFinished.selector, 0, 5));
        names.mint("elonmusk");
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.AirdropNotFinished.selector, 0, 5));
        names.mint("somethingnew");
        assertTrue(names.isAvailable("elonmusk"), "listed but not yet delivered");

        names.airdrop(_drops(0, 4));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.AirdropNotFinished.selector, 4, 5));
        names.mint("somethingnew");

        names.airdrop(_drops(4, 5));
        assertFalse(names.isAvailable("elonmusk"));
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.NameTaken.selector, 1));
        names.mint("elonmusk");

        vm.expectEmit(true, true, false, true, address(names));
        emit NameMinted(FIRST_MINT_ID, alice, "somethingnew", 1_000_000e18);
        assertEq(_mint(alice, "somethingnew"), FIRST_MINT_ID);
        assertEq(_mint(bob, "anotherone"), FIRST_MINT_ID + 1);
        assertEq(names.totalMinted(), 2);
        assertEq(cawToken.balanceOf(DEAD), 2_000_000e18);
    }

    function test_SkipsNamesAlreadyDeliveredSoOverlappingBatchesPass() public {
        names.airdrop(_drops(0, 3));
        names.airdrop(_drops(1, 5)); // 1 and 2 again
        assertEq(names.airdropped(), 5);
        names.airdrop(_drops(0, 5)); // all again: nothing changes
        assertEq(names.airdropped(), 5);
        assertEq(names.ownerOf(2), bob);
        // A skipped entry changes nothing even with a different owner.
        CawNamesV2.Drop[] memory again = _drops(0, 1);
        again[0].owner = bob;
        again[0].proof = new bytes32[](0);
        names.airdrop(again);
        assertEq(names.ownerOf(1), alice);
    }

    function test_DeliveryKeepsWorkingAfterTransfers() public {
        names.airdrop(_drops(0, 1));
        vm.prank(alice);
        names.transferFrom(alice, bob, 1);
        names.airdrop(_drops(0, 5));
        assertEq(names.ownerOf(1), bob);
        assertEq(names.airdropped(), 5);
    }

    function test_RejectsAnythingNotOnTheList() public {
        CawNamesV2.Drop[] memory batch = _drops(0, 2);

        batch[1].owner = carol; // someone else as owner
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.InvalidDrop.selector, 2));
        names.airdrop(batch);

        batch = _drops(0, 2);
        batch[1].name = "donaldtrum"; // a different name
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.InvalidDrop.selector, 2));
        names.airdrop(batch);

        batch = _drops(0, 2);
        batch[1].tokenId = 5; // a different ID
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.InvalidDrop.selector, 5));
        names.airdrop(batch);

        batch = _drops(0, 2);
        batch[1].proof = _drop(0).proof; // someone else's proof
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.InvalidDrop.selector, 2));
        names.airdrop(batch);

        // An entry without its proof is refused.
        batch = _drops(0, 1);
        batch[0].proof = new bytes32[](0);
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.InvalidDrop.selector, 1));
        names.airdrop(batch);

        assertEq(names.airdropped(), 0, "a failed batch delivers nothing");
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, 1));
        names.ownerOf(1);
    }

    function test_ListedIdsMustBeBelowFirstMintId() public {
        // Even a correctly proven entry may not use 0 or an ID from the minting range.
        bytes32[] memory tree = new bytes32[](2);
        tree[0] = TestTree.leaf(0, alice, "zero");
        tree[1] = TestTree.leaf(10, alice, "ten");
        CawNamesV2 bad = new CawNamesV2(
            CawNamesV2.Settings(IERC20(address(cawToken)), "", TestTree.root(tree), 1, 10, NONE, address(0))
        );
        CawNamesV2.Drop[] memory batch = new CawNamesV2.Drop[](1);
        batch[0] = CawNamesV2.Drop(0, alice, "zero", TestTree.proof(tree, 0));
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.InvalidDrop.selector, 0));
        bad.airdrop(batch);
        batch[0] = CawNamesV2.Drop(10, alice, "ten", TestTree.proof(tree, 1));
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.InvalidDrop.selector, 10));
        bad.airdrop(batch);
    }

    function test_BadListEntriesCannotBeDelivered() public {
        // These lists are wrong; the list builder must reject them before deployment,
        // because the contract would refuse these entries and minting would never open.
        bytes32[] memory tree = new bytes32[](4);
        tree[0] = TestTree.leaf(1, alice, "Upper");
        tree[1] = TestTree.leaf(2, alice, "same");
        tree[2] = TestTree.leaf(3, bob, "same");
        tree[3] = TestTree.leaf(4, address(0), "nobody");
        CawNamesV2 bad = new CawNamesV2(
            CawNamesV2.Settings(IERC20(address(cawToken)), "", TestTree.root(tree), 4, 5, NONE, address(0))
        );
        CawNamesV2.Drop[] memory batch = new CawNamesV2.Drop[](1);

        batch[0] = CawNamesV2.Drop(1, alice, "Upper", TestTree.proof(tree, 0));
        vm.expectRevert(CawNamesV2.InvalidName.selector);
        bad.airdrop(batch);

        batch[0] = CawNamesV2.Drop(2, alice, "same", TestTree.proof(tree, 1));
        bad.airdrop(batch);
        batch[0] = CawNamesV2.Drop(3, bob, "same", TestTree.proof(tree, 2));
        vm.expectRevert(abi.encodeWithSelector(CawNamesV2.NameTaken.selector, 2));
        bad.airdrop(batch);

        batch[0] = CawNamesV2.Drop(4, address(0), "nobody", TestTree.proof(tree, 3));
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721InvalidReceiver.selector, address(0)));
        bad.airdrop(batch);
        assertFalse(bad.mintOpen());
    }

    function testFuzz_DeliversABigListInAnyBatchSize(uint8 rawCount, uint8 rawBatch) public {
        uint256 count = bound(rawCount, 1, 120);
        uint256 batchSize = bound(rawBatch, 1, 40);
        bytes32[] memory tree = new bytes32[](count);
        for (uint256 i; i < count; ++i) {
            tree[i] = TestTree.leaf(
                2 * i + 1, address(uint160(0x1000 + i)), string.concat("n", Strings.toString(i))
            );
        }
        CawNamesV2 big = new CawNamesV2(
            CawNamesV2.Settings(
                IERC20(address(cawToken)), "", TestTree.root(tree), count, 2 * count + 1, NONE, address(0)
            )
        );
        for (uint256 from; from < count; from += batchSize) {
            uint256 to = from + batchSize < count ? from + batchSize : count;
            CawNamesV2.Drop[] memory batch = new CawNamesV2.Drop[](to - from);
            for (uint256 i = from; i < to; ++i) {
                batch[i - from] = CawNamesV2.Drop(
                    2 * i + 1,
                    address(uint160(0x1000 + i)),
                    string.concat("n", Strings.toString(i)),
                    TestTree.proof(tree, i)
                );
            }
            assertFalse(big.mintOpen());
            big.airdrop(batch);
        }
        assertEq(big.airdropped(), count);
        assertTrue(big.mintOpen());
        assertEq(big.ownerOf(2 * count - 1), address(uint160(0x1000 + count - 1)));
    }

    // ---------------------------------------------------------------- names and prices

    function test_NamesUpTo255CharactersAsOnCawIs() public {
        _deliverAll();
        string memory longest = _repeat("z", 255);
        assertTrue(names.isValidName(longest));
        assertFalse(names.isValidName(_repeat("z", 256)));
        assertFalse(names.isValidName(""));
        assertEq(names.priceOf(255), 1_000_000e18);
        vm.expectRevert(CawNamesV2.InvalidName.selector);
        names.priceOf(256);
        vm.expectRevert(CawNamesV2.InvalidName.selector);
        names.priceOf(0);
        uint256 id = _mint(alice, longest);
        assertEq(names.nameOf(id), longest);
        vm.prank(alice);
        vm.expectRevert(CawNamesV2.InvalidName.selector);
        names.mint(_repeat("z", 256));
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
        assertEq(names.priceOf(51), 1_000_000e18);
    }

    function test_RejectsInvalidNames() public {
        _deliverAll();
        string[7] memory bad = ["", "Caw", "caw!", "caw name", "caw_name", "caw-name", unicode"ｃａｗ"];
        for (uint256 i; i < bad.length; ++i) {
            assertFalse(names.isValidName(bad[i]));
            vm.prank(alice);
            vm.expectRevert(CawNamesV2.InvalidName.selector);
            names.mint(bad[i]);
        }
    }

    function testFuzz_RejectsAnyOtherByte(uint8 c) public view {
        vm.assume(!((c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39)));
        bytes memory raw = bytes("abcdefgh");
        raw[3] = bytes1(c);
        assertFalse(names.isValidName(string(raw)));
    }

    function testFuzz_ValidNamesRoundTrip(uint256 seed, uint8 rawLength) public {
        _deliverAll();
        uint256 length = bound(rawLength, 8, 255);
        bytes memory raw = new bytes(length);
        bytes memory alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
        for (uint256 i; i < length; ++i) {
            raw[i] = alphabet[uint256(keccak256(abi.encode(seed, i))) % alphabet.length];
        }
        string memory name = string(raw);
        uint256 id = _mint(alice, name);
        assertEq(id, FIRST_MINT_ID);
        assertEq(names.idOf(name), id);
        assertEq(names.nameOf(id), name);
        bytes memory uri = bytes(names.tokenURI(id));
        assertGt(uri.length, 29);
    }

    // ---------------------------------------------------------------- card

    string internal constant FONT = "font-family=\"Menlo,Consolas,'DejaVu Sans Mono',monospace\"";
    string internal constant AT_MARK =
        "<rect x=\"28\" y=\"28\" width=\"120\" height=\"120\" rx=\"30\" fill=\"#151426\"/><text x=\"88\" y=\"115\" fill=\"#fac237\" font-family=\"Menlo,Consolas,'DejaVu Sans Mono',monospace\" font-size=\"82\" font-weight=\"700\" text-anchor=\"middle\">@</text>";

    /// @dev One line of the name: right-aligned at x=360, exactly 0.6em per character wide.
    function _line(uint256 y, uint256 size, string memory chars) internal pure returns (string memory) {
        return string.concat(
            string.concat('<text x="360" y="', Strings.toString(y), '" fill="#ffffff" ', FONT),
            string.concat(' font-weight="700" text-anchor="end" font-size="', Strings.toString(size)),
            string.concat(
                '" textLength="',
                Strings.toString((bytes(chars).length * size * 3) / 5),
                '" lengthAdjust="spacingAndGlyphs">',
                chars,
                "</text>"
            )
        );
    }

    /// @dev Rebuilds the full card so any change to the on-chain artwork is deliberate.
    function _expectedUri(string memory name, uint256 id, string memory nameText)
        internal
        pure
        returns (string memory)
    {
        return _expectedUriWith(name, id, nameText, AT_MARK);
    }

    function _expectedUriWith(string memory name, uint256 id, string memory nameText, string memory corner)
        internal
        pure
        returns (string memory)
    {
        string memory svg = string.concat(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">',
            '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0.27" stop-color="#fac237"/>',
            '<stop offset="0.38" stop-color="#000"/></linearGradient></defs><rect width="400" height="400" fill="url(#bg)"/>',
            corner,
            nameText,
            '<text x="360" y="374" fill="#fac237" ',
            FONT,
            ' font-size="18" font-weight="700" text-anchor="end">CAW NAME #',
            Strings.toString(id),
            "</text></svg>"
        );
        string memory json = string.concat(
            '{"name":"',
            name,
            '","description":"CAW NAMEs are username NFTs for the CAW social network.","image":"data:image/svg+xml;base64,',
            vm.toBase64(svg),
            '","attributes":[{"trait_type":"length","value":',
            Strings.toString(bytes(name).length),
            "}]}"
        );
        return string.concat("data:application/json;base64,", vm.toBase64(json));
    }

    function test_ShortNamesStayOnOneLine() public {
        _deliverAll();
        // The whole line, spelled out once: any font draws it exactly 319px wide.
        assertEq(
            names.tokenURI(190),
            _expectedUri(
                "neptune",
                190,
                string.concat(
                    '<text x="360" y="334" fill="#ffffff" ',
                    FONT,
                    ' font-weight="700" text-anchor="end" font-size="76" textLength="319" lengthAdjust="spacingAndGlyphs">neptune</text>'
                )
            )
        );
        // Three letters fill the width at the largest size, with the baseline raised.
        uint256 joe = _mint(alice, "joe");
        assertEq(names.tokenURI(joe), _expectedUri("joe", joe, _line(322, 128, "joe")));
        string memory twentySix = "abcdefghijklmnopqrstuvwxyz"; // the longest single line
        uint256 id = _mint(alice, twentySix);
        assertEq(names.tokenURI(id), _expectedUri(twentySix, id, _line(336, 20, twentySix)));
    }

    function test_LongNamesWrapOntoLines() public {
        _deliverAll();
        // 51 digits: size 24, 22 per line, 3 lines 27px apart, last baseline 336.
        assertEq(
            names.tokenURI(1983),
            _expectedUri(
                LONG51,
                1983,
                string.concat(
                    _line(282, 24, "1234567890123456789012"),
                    _line(309, 24, "3456789012345678901234"),
                    _line(336, 24, "5678901")
                )
            )
        );
        // 27 characters: 2 lines of 17 at size 30.
        string memory twentySeven = "abcdefghijklmnopqrstuvwxyz0";
        uint256 id = _mint(alice, twentySeven);
        assertEq(
            names.tokenURI(id),
            _expectedUri(
                twentySeven,
                id,
                string.concat(_line(303, 30, "abcdefghijklmnopq"), _line(336, 30, "rstuvwxyz0"))
            )
        );
    }

    function test_LongestNameFitsOnSixLines() public {
        _deliverAll();
        string memory longest = _repeat("w", 255);
        uint256 id = _mint(alice, longest);
        string memory text;
        for (uint256 i; i < 6; ++i) {
            text = string.concat(text, _line(271 + i * 13, 12, _repeat("w", i < 5 ? 44 : 35)));
        }
        assertEq(names.tokenURI(id), _expectedUri(longest, id, text));
    }

    function test_DeployerMarkIsDrawnInTheCorner() public {
        string memory markUri =
            "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=";
        CawNamesV2 marked = new CawNamesV2(
            CawNamesV2.Settings(IERC20(address(cawToken)), markUri, bytes32(0), 0, 1, NONE, address(0))
        );
        assertEq(marked.mark(), markUri);
        vm.startPrank(alice);
        cawToken.approve(address(marked), type(uint256).max);
        uint256 id = marked.mint("poorboy");
        vm.stopPrank();
        assertEq(
            marked.tokenURI(id),
            _expectedUriWith(
                "poorboy",
                id,
                _line(334, 76, "poorboy"),
                string.concat('<image x="28" y="28" width="120" height="120" href="', markUri, '"/>')
            )
        );
    }

    function test_TokenUriNeedsAnExistingName() public {
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, 1));
        names.tokenURI(1);
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, 1));
        names.nameOf(1);
    }

    // ---------------------------------------------------------------- accounts

    function test_NamesAreAccountsForAnchorV2() public {
        _deliverAll();
        address[] memory collections = new address[](1);
        collections[0] = address(names);
        CAWDBPAnchorV2 anchor = new CAWDBPAnchorV2(collections);
        bytes memory envelope = hex"a1617601";
        vm.prank(carol, carol);
        anchor.publishEvent(address(names), 1983, 0, keccak256(envelope), envelope);
        assertEq(anchor.nextCommitIndex(address(names), 1983), 1);
        vm.prank(bob, bob);
        vm.expectRevert(abi.encodeWithSelector(CAWDBPAnchorV2.NotTokenOwner.selector, carol, bob));
        anchor.publishEvent(address(names), 1983, 1, keccak256(envelope), envelope);
    }
}
