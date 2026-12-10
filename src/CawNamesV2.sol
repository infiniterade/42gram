// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {CawNamePrice} from "./CawNamePrice.sol";

/// @title CAW NAME (V2) — caw.is usernames, with the QL1 names delivered at launch
/// @notice Follows the CAW manifesto: burn CAW to mint a unique username NFT
///         (a-z and 0-9, 1-255 characters, as on caw.is), shorter names cost more,
///         and whoever holds the NFT controls the account.
///
///         At launch the names that already exist on QL1 are delivered free to
///         their QL1 owners, with the same token IDs. The list is fixed at
///         deployment by its Merkle root; anyone may send the delivery batches,
///         and nothing outside the list can be delivered. Minting by burning CAW
///         stays closed until every listed name has been delivered, so nobody can
///         take a listed name first. New names get IDs from `firstMintId` on.
///
///         The deployer may also mint a few QL1 names that are not on the list
///         (`launchNames`, for `launchOwner`) at deployment, with their QL1 token
///         IDs, at the normal price in CAW, paid by the deployer. They are minted
///         before any delivery, so nobody can take them first, and they are fixed
///         in the deployment for everyone to see. Their names and IDs must not be
///         on the delivery list (the list builder checks this): a listed name or
///         ID taken here could never be delivered, and minting would stay closed.
///
///         There is no owner, administrator, fee, royalty, upgrade or pause: once
///         deployed, nobody can change prices, names, the list or the CAW token.
/// @dev "Burn" means a transfer to 0x...dEaD. The bridged CAW on Infinite Drive
///      (an xERC20) only lets registered bridges call burn(), and tokens sent
///      to 0x...dEaD can never move again. Experimental code, not audited.
///      src/CawNames.sol (1-32 characters, no delivery list) is kept unchanged
///      because the CAW NAME TEST trial contract is built from it.
contract CawNamesV2 is ERC721 {
    using SafeERC20 for IERC20;
    /// @notice Mint revision is zero; every later transfer, including self-transfer, increments it.
    mapping(uint256 => uint64) public transferRevision;
    function _update(address to, uint256 tokenId, address auth) internal override returns (address oldOwner) {
        oldOwner = super._update(to, tokenId, auth);
        if (oldOwner != address(0)) transferRevision[tokenId] += 1;
    }


    address public constant BURN_ADDRESS = 0x000000000000000000000000000000000000dEaD;
    /// @notice Longest name, in characters; the same limit as caw.is.
    uint256 public constant MAX_NAME_LENGTH = CawNamePrice.MAX_NAME_LENGTH;
    /// @notice Longest mark data URI accepted at deployment (bytes).
    uint256 public constant MAX_MARK_LENGTH = 16_384;

    /// @notice The CAW token burned to mint names. Fixed at deployment.
    IERC20 public immutable caw;

    /// @notice Merkle root of the delivery list (bytes32(0) when there is none).
    ///         Each leaf is keccak256(bytes.concat(keccak256(abi.encode(tokenId, owner, name)))),
    ///         the OpenZeppelin StandardMerkleTree format for ["uint256", "address", "string"].
    bytes32 public immutable airdropRoot;

    /// @notice Number of names on the delivery list.
    uint256 public immutable airdropTotal;

    /// @notice Every listed token ID is below this; minted names get IDs from here on.
    uint256 public immutable firstMintId;

    /// @notice Names minted at deployment (`launchNames`), with IDs below firstMintId.
    uint256 public immutable launchCount;

    /// @notice Listed names delivered so far.
    uint256 public airdropped;

    /// @notice Names minted by burning CAW after delivery; their IDs are
    ///         firstMintId .. firstMintId + totalMinted - 1 (launch names not counted).
    uint256 public totalMinted;

    /// @notice Image drawn in the card's top-left corner (120 x 120): a base64 SVG or PNG
    ///         data URI chosen once by the deployer, or empty for the built-in
    ///         at-sign mark. Like everything else, it can never be changed.
    string public mark;

    mapping(uint256 tokenId => string) private _names;
    mapping(bytes32 nameHash => uint256 tokenId) private _idOf;

    /// @notice One listed name to deliver, with its Merkle proof.
    struct Drop {
        uint256 tokenId;
        address owner;
        string name;
        bytes32[] proof;
    }

    event NameMinted(uint256 indexed tokenId, address indexed owner, string name, uint256 burnedCaw);
    event NameAirdropped(uint256 indexed tokenId, address indexed owner, string name);

    error InvalidCawToken(address token);
    error InvalidMark();
    error InvalidName();
    error NameTaken(uint256 tokenId);
    error InvalidAirdropList();
    error InvalidDrop(uint256 tokenId);
    error AirdropNotFinished(uint256 delivered, uint256 total);
    error InvalidLaunchOwner();
    error InvalidLaunchId(uint256 tokenId);

    /// @notice A name minted at deployment, with its QL1 token ID.
    struct LaunchName {
        uint256 tokenId;
        string name;
    }

    /// @notice Everything fixed at deployment.
    /// @param caw The CAW token (18 decimals) burned to mint names.
    /// @param mark "data:image/svg+xml;base64,..." or "data:image/png;base64,...",
    ///        or "" for the built-in at-sign mark.
    /// @param airdropRoot Merkle root of the delivery list, or bytes32(0) for no list.
    /// @param airdropTotal Number of names on the delivery list (0 with no list).
    /// @param firstMintId First token ID for minted names; every listed ID must be below it.
    /// @param launchNames Names minted at deployment for `launchOwner`, each with its
    ///        token ID (1 .. firstMintId - 1, not on the list), at the normal price,
    ///        which the deployer (msg.sender) must have approved this contract to take
    ///        (CawNamesV2Launcher does that in one transaction). Usually empty.
    /// @param launchOwner Who receives `launchNames` (ignored when there are none).
    struct Settings {
        IERC20 caw;
        string mark;
        bytes32 airdropRoot;
        uint256 airdropTotal;
        uint256 firstMintId;
        LaunchName[] launchNames;
        address launchOwner;
    }

    constructor(Settings memory settings) ERC721("CAW NAME", "cawNAME") {
        IERC20 cawToken = settings.caw;
        if (address(cawToken).code.length == 0) revert InvalidCawToken(address(cawToken));
        // Prices below are whole CAW with 18 decimals, as on Ethereum and Infinite Drive.
        if (IERC20Metadata(address(cawToken)).decimals() != 18) revert InvalidCawToken(address(cawToken));
        if (!isValidMark(settings.mark)) revert InvalidMark();
        // Listed IDs are distinct and lie in 1 .. firstId - 1, so there can be at most firstId - 1 of them.
        uint256 firstId = settings.firstMintId;
        uint256 total = settings.airdropTotal;
        if (firstId == 0 || total > firstId - 1 || (total == 0) != (settings.airdropRoot == bytes32(0))) {
            revert InvalidAirdropList();
        }
        caw = cawToken;
        mark = settings.mark;
        airdropRoot = settings.airdropRoot;
        airdropTotal = total;
        firstMintId = firstId;
        launchCount = settings.launchNames.length;

        _mintAtLaunch(cawToken, firstId, settings.launchNames, settings.launchOwner);
    }

    /// @dev The constructor's launch names: minted for `launchOwner` with their own
    ///      IDs below `firstId`, each paid for by the deployer at the normal price.
    function _mintAtLaunch(
        IERC20 cawToken,
        uint256 firstId,
        LaunchName[] memory launchNames,
        address launchOwner
    ) private {
        if (launchNames.length != 0 && launchOwner == address(0)) {
            revert InvalidLaunchOwner();
        }
        for (uint256 i; i < launchNames.length; ++i) {
            string memory name = launchNames[i].name;
            uint256 tokenId = launchNames[i].tokenId;
            if (tokenId == 0 || tokenId >= firstId) revert InvalidLaunchId(tokenId);
            if (!isValidName(name)) revert InvalidName();
            bytes32 key = keccak256(bytes(name));
            uint256 existing = _idOf[key];
            if (existing != 0) revert NameTaken(existing);
            uint256 price = priceOf(bytes(name).length);
            _idOf[key] = tokenId;
            _names[tokenId] = name;
            cawToken.safeTransferFrom(msg.sender, BURN_ADDRESS, price);
            // _mint reverts if two launch names share an ID.
            // forge-lint: disable-next-line(unsafe-oz-erc721-mint)
            _mint(launchOwner, tokenId);
            emit NameMinted(tokenId, launchOwner, name, price);
        }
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
    /// @dev The manifesto's recommended table (CawNamePrice); it can never be changed.
    function priceOf(uint256 length) public pure returns (uint256) {
        return CawNamePrice.forLength(length);
    }

    /// @notice True when `name` has 1-255 characters, each a-z or 0-9.
    function isValidName(string memory name) public pure returns (bool) {
        bytes memory raw = bytes(name);
        if (raw.length == 0 || raw.length > MAX_NAME_LENGTH) return false;
        for (uint256 i; i < raw.length; ++i) {
            bytes1 c = raw[i];
            if (!((c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39))) return false;
        }
        return true;
    }

    /// @notice Token ID of `name`, or 0 when nobody has it yet.
    function idOf(string calldata name) public view returns (uint256) {
        return _idOf[keccak256(bytes(name))];
    }

    /// @notice True when `name` is valid and nobody has it yet. A listed name
    ///         counts as available until it is delivered, but minting is closed
    ///         until every listed name is delivered (see mintOpen).
    function isAvailable(string calldata name) external view returns (bool) {
        return isValidName(name) && idOf(name) == 0;
    }

    /// @notice True once every listed name has been delivered, so names can be minted.
    function mintOpen() public view returns (bool) {
        return airdropped >= airdropTotal;
    }

    /// @notice The username of `tokenId`. Names never change.
    function nameOf(uint256 tokenId) public view returns (string memory) {
        _requireOwned(tokenId);
        return _names[tokenId];
    }

    /// @notice Deliver listed names to their listed owners, free. Anyone may call this.
    /// @dev A name that is already delivered with its listed ID is skipped, so
    ///      overlapping batches from different senders do not fail. Every other
    ///      entry must match the list exactly, or the whole batch reverts.
    function airdrop(Drop[] calldata drops) external {
        uint256 delivered;
        for (uint256 i; i < drops.length; ++i) {
            Drop calldata drop = drops[i];
            uint256 tokenId = drop.tokenId;
            if (tokenId == 0 || tokenId >= firstMintId) revert InvalidDrop(tokenId);
            bytes32 key = keccak256(bytes(drop.name));
            uint256 existing = _idOf[key];
            if (existing != 0) {
                if (existing == tokenId) continue;
                revert NameTaken(existing);
            }
            bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(tokenId, drop.owner, drop.name))));
            if (!MerkleProof.verifyCalldata(drop.proof, airdropRoot, leaf)) revert InvalidDrop(tokenId);
            if (!isValidName(drop.name)) revert InvalidName();

            _idOf[key] = tokenId;
            _names[tokenId] = drop.name;
            // _mint, not _safeMint: no receiver callback, so no re-entry during delivery.
            // The recipient and ID come from the fixed list. _mint reverts if the ID exists.
            // forge-lint: disable-next-line(unsafe-oz-erc721-mint)
            _mint(drop.owner, tokenId);
            emit NameAirdropped(tokenId, drop.owner, drop.name);
            ++delivered;
        }
        airdropped += delivered;
    }

    /// @notice Burn the price in CAW from the caller and mint `name` to the caller.
    /// @dev The caller must first approve this contract for at least priceOf(length).
    ///      Closed until every listed name has been delivered.
    function mint(string calldata name) external returns (uint256 tokenId) {
        if (!mintOpen()) revert AirdropNotFinished(airdropped, airdropTotal);
        if (!isValidName(name)) revert InvalidName();
        bytes32 key = keccak256(bytes(name));
        uint256 existing = _idOf[key];
        if (existing != 0) revert NameTaken(existing);

        uint256 price = priceOf(bytes(name).length);
        tokenId = firstMintId + totalMinted;
        ++totalMinted;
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
        // CAW colours (mustard #fac237 as in the official logo, navy #151426) on black:
        // mustard in the top-left corner, fading diagonally into black. The corner shows
        // the deployer's mark image (the round CAW logo), or the built-in "@" mark when
        // none was set. The name is white, bottom right, without an at sign.
        string memory corner = bytes(mark).length == 0
            ? string.concat(
                '<rect x="28" y="28" width="120" height="120" rx="30" fill="#151426"/>',
                string.concat(
                    '<text x="88" y="115" fill="#fac237" ',
                    FONT,
                    ' font-size="82" font-weight="700" text-anchor="middle">@</text>'
                )
            )
            : string.concat('<image x="28" y="28" width="120" height="120" href="', mark, '"/>');
        string memory svg = string.concat(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">',
            '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">',
            '<stop offset="0.27" stop-color="#fac237"/><stop offset="0.38" stop-color="#000"/></linearGradient></defs>',
            '<rect width="400" height="400" fill="url(#bg)"/>',
            corner,
            _nameText(name),
            '<text x="360" y="374" fill="#fac237" ',
            FONT,
            ' font-size="18" font-weight="700" text-anchor="end">CAW NAME #',
            Strings.toString(tokenId),
            "</text></svg>"
        );
        string memory json = string.concat(
            '{"name":"',
            name,
            '","description":"CAW NAMEs are username NFTs for the CAW social network.","image":"data:image/svg+xml;base64,',
            Base64.encode(bytes(svg)),
            '","attributes":[{"trait_type":"length","value":',
            Strings.toString(bytes(name).length),
            "}]}"
        );
        return string.concat("data:application/json;base64,", Base64.encode(bytes(json)));
    }

    /// @dev Monospace fonts with glyphs about 0.6em wide, in order; "monospace" alone can
    ///      mean a narrower font (on Japanese Windows it is about 0.5em wide).
    string private constant FONT = "font-family=\"Menlo,Consolas,'DejaVu Sans Mono',monospace\"";

    /// @dev The name in white, right-aligned at x=360, 320px wide, in the black part
    ///      below the corner. Every line is drawn exactly 0.6em per character wide
    ///      (textLength), whichever monospace font the viewer has.
    ///      Up to 26 characters fit on one line, as large as the width allows (at most
    ///      128px), with the baseline raised for large sizes so that descenders (j, p, y)
    ///      stay clear of the number line: y = min(336, 350 - 0.22 em);
    ///      longer names wrap onto lines of equal length, at the largest size (at most 30)
    ///      whose lines fit between y=262 and the last baseline, y=336.
    function _nameText(string memory name) private pure returns (string memory) {
        bytes memory text = bytes(name);
        uint256 n = text.length;
        if (n <= 26) {
            uint256 single = 533 / n;
            if (single > 128) single = 128;
            uint256 baseline = 350 - (single * 22) / 100;
            if (baseline > 336) baseline = 336;
            return _line(baseline, single, text);
        }
        uint256 size = 30;
        uint256 perLine;
        uint256 lines;
        uint256 step;
        while (true) {
            perLine = 530 / size;
            lines = (n + perLine - 1) / perLine;
            step = size + size / 8;
            // Top of the first line (baseline minus ~0.75em) stays at or below y=262.
            if ((lines - 1) * step * 4 + 3 * size <= 296) break;
            --size;
        }
        uint256 y = 336 - (lines - 1) * step;
        string memory out;
        for (uint256 i; i < lines; ++i) {
            uint256 start = i * perLine;
            uint256 end = start + perLine < n ? start + perLine : n;
            bytes memory part = new bytes(end - start);
            for (uint256 j; j < part.length; ++j) {
                part[j] = text[start + j];
            }
            out = string.concat(out, _line(y + i * step, size, part));
        }
        return out;
    }

    /// @dev One line of the name: white, bold, right-aligned at x=360, 0.6em per character.
    function _line(uint256 y, uint256 size, bytes memory chars) private pure returns (string memory) {
        return string.concat(
            string.concat('<text x="360" y="', Strings.toString(y), '" fill="#ffffff" ', FONT),
            string.concat(' font-weight="700" text-anchor="end" font-size="', Strings.toString(size)),
            string.concat(
                '" textLength="',
                Strings.toString((chars.length * size * 3) / 5),
                '" lengthAdjust="spacingAndGlyphs">'
            ),
            string(chars),
            "</text>"
        );
    }
}
