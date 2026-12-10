// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

/// @title CAW NAME — caw.is usernames paid for by burning CAW
/// @notice Follows the CAW manifesto: burn CAW to mint a unique username NFT
///         (a-z and 0-9 only), shorter names cost more, and whoever holds the
///         NFT controls the account. There is no owner, administrator, fee,
///         royalty, upgrade or pause: once deployed, nobody can change prices,
///         names or the CAW token.
/// @dev "Burn" means a transfer to 0x...dEaD. The bridged CAW on Infinite Drive
///      (an xERC20) only lets registered bridges call burn(), and tokens sent
///      to 0x...dEaD can never move again. Experimental code, not audited.
contract CawNames is ERC721 {
    using SafeERC20 for IERC20;

    address public constant BURN_ADDRESS = 0x000000000000000000000000000000000000dEaD;
    uint256 public constant MAX_NAME_LENGTH = 32;
    /// @notice Longest mark data URI accepted at deployment (bytes).
    uint256 public constant MAX_MARK_LENGTH = 16_384;

    /// @notice The CAW token burned to mint names. Fixed at deployment.
    IERC20 public immutable caw;

    /// @notice Number of names minted so far; token IDs are 1..totalMinted.
    uint256 public totalMinted;

    /// @notice Image drawn large in the centre of the card's upper half: a base64 SVG or PNG
    ///         data URI chosen once by the deployer, or empty for the built-in
    ///         at-sign mark. Like everything else, it can never be changed.
    string public mark;

    mapping(uint256 tokenId => string) private _names;
    mapping(bytes32 nameHash => uint256 tokenId) private _idOf;

    event NameMinted(uint256 indexed tokenId, address indexed owner, string name, uint256 burnedCaw);

    error InvalidCawToken(address token);
    error InvalidMark();
    error InvalidName();
    error NameTaken(uint256 tokenId);

    /// @param cawToken The CAW token (18 decimals) burned to mint names.
    /// @param markDataUri "data:image/svg+xml;base64,..." or "data:image/png;base64,...",
    ///        or "" for the built-in at-sign mark.
    constructor(IERC20 cawToken, string memory markDataUri) ERC721("CAW NAME", "cawNAME") {
        if (address(cawToken).code.length == 0) revert InvalidCawToken(address(cawToken));
        // Prices below are whole CAW with 18 decimals, as on Ethereum and Infinite Drive.
        if (IERC20Metadata(address(cawToken)).decimals() != 18) revert InvalidCawToken(address(cawToken));
        if (!isValidMark(markDataUri)) revert InvalidMark();
        caw = cawToken;
        mark = markDataUri;
    }

    /// @notice True for "" or a base64 SVG/PNG data URI of at most MAX_MARK_LENGTH bytes.
    /// @dev Only base64 characters may follow the prefix, so the value can never
    ///      close the SVG attribute it is placed in.
    function isValidMark(string memory markDataUri) public pure returns (bool) {
        bytes memory raw = bytes(markDataUri);
        if (raw.length == 0) return true;
        if (raw.length > MAX_MARK_LENGTH) return false;
        uint256 start;
        if (_hasPrefix(raw, "data:image/svg+xml;base64,")) start = 26;
        else if (_hasPrefix(raw, "data:image/png;base64,")) start = 22;
        else return false;
        if (raw.length == start) return false;
        for (uint256 i = start; i < raw.length; ++i) {
            bytes1 c = raw[i];
            bool ok = (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39)
                || c == 0x2b || c == 0x2f || c == 0x3d;
            if (!ok) return false;
        }
        return true;
    }

    function _hasPrefix(bytes memory raw, bytes memory prefix) private pure returns (bool) {
        if (raw.length < prefix.length) return false;
        for (uint256 i; i < prefix.length; ++i) {
            if (raw[i] != prefix[i]) return false;
        }
        return true;
    }

    /// @notice CAW (18 decimals) burned to mint a name of `length` characters.
    /// @dev The manifesto's recommended table; it can never be changed.
    function priceOf(uint256 length) public pure returns (uint256) {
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

    /// @notice True when `name` has 1-32 characters, each a-z or 0-9.
    function isValidName(string calldata name) public pure returns (bool) {
        bytes calldata raw = bytes(name);
        if (raw.length == 0 || raw.length > MAX_NAME_LENGTH) return false;
        for (uint256 i; i < raw.length; ++i) {
            bytes1 c = raw[i];
            if (!((c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39))) return false;
        }
        return true;
    }

    /// @notice Token ID of `name`, or 0 when nobody has minted it.
    function idOf(string calldata name) public view returns (uint256) {
        return _idOf[keccak256(bytes(name))];
    }

    /// @notice True when `name` is valid and not yet minted.
    function isAvailable(string calldata name) external view returns (bool) {
        return isValidName(name) && idOf(name) == 0;
    }

    /// @notice The username of `tokenId`. Names never change.
    function nameOf(uint256 tokenId) public view returns (string memory) {
        _requireOwned(tokenId);
        return _names[tokenId];
    }

    /// @notice Burn the price in CAW from the caller and mint `name` to the caller.
    /// @dev The caller must first approve this contract for at least priceOf(length).
    function mint(string calldata name) external returns (uint256 tokenId) {
        if (!isValidName(name)) revert InvalidName();
        bytes32 key = keccak256(bytes(name));
        uint256 existing = _idOf[key];
        if (existing != 0) revert NameTaken(existing);

        uint256 price = priceOf(bytes(name).length);
        tokenId = ++totalMinted;
        _idOf[key] = tokenId;
        _names[tokenId] = name;

        caw.safeTransferFrom(msg.sender, BURN_ADDRESS, price);
        // _mint, not _safeMint: no receiver callback, so no re-entry during minting.
        // The recipient is always the caller, so a contract only receives a name it asked for.
        // forge-lint: disable-next-line(unsafe-oz-erc721-mint)
        _mint(msg.sender, tokenId);
        emit NameMinted(tokenId, msg.sender, name, price);
    }

    /// @notice On-chain JSON metadata with an SVG card; names are a-z0-9, so no escaping is needed.
    /// @dev No chain name or chain ID appears in the metadata: the text cannot be changed
    ///      after deployment, chains can rebrand, and wallets already know the chain.
    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        string memory name = nameOf(tokenId);
        // CAW colours (mustard #fac237, navy #151426). The upper half shows the
        // deployer's mark image, large and centred, or the built-in "@" mark
        // when none was set.
        string memory corner = bytes(mark).length == 0
            ? string.concat(
                '<rect x="112" y="44" width="176" height="176" rx="44" fill="#151426"/>',
                '<text x="200" y="172" fill="#fac237" font-family="monospace" font-size="120" font-weight="700" text-anchor="middle">@</text>'
            )
            : string.concat('<image x="112" y="44" width="176" height="176" href="', mark, '"/>');
        // Monospace glyphs are ~0.6em wide: shrink long names to fit 320px.
        uint256 fontSize = 533 / (bytes(name).length + 1);
        if (fontSize > 36) fontSize = 36;
        string memory svg = string.concat(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">',
            '<rect width="400" height="400" fill="#fac237"/>',
            corner,
            '<rect x="40" y="318" width="320" height="2" fill="#151426" opacity="0.25"/>',
            string.concat(
                '<text x="40" y="290" fill="#151426" font-family="monospace" font-weight="700" font-size="',
                Strings.toString(fontSize),
                '">@',
                name,
                "</text>"
            ),
            '<text x="40" y="352" fill="#151426" opacity="0.7" font-family="monospace" font-size="15">CAW NAME #',
            Strings.toString(tokenId),
            "</text></svg>"
        );
        string memory json = string.concat(
            '{"name":"',
            name,
            '","description":"caw.is username. Minted by burning CAW.","image":"data:image/svg+xml;base64,',
            Base64.encode(bytes(svg)),
            '","attributes":[{"trait_type":"length","value":',
            Strings.toString(bytes(name).length),
            "}]}"
        );
        return string.concat("data:application/json;base64,", Base64.encode(bytes(json)));
    }
}
