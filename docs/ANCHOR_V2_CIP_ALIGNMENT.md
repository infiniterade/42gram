# Anchor V2 — CIP-0001 / CIP-0002 / CIP-0003 alignment

**Status:** experimental reference, unaudited, not deployed. The existing `src/CAWDBPAnchor.sol` and its passing tests remain unchanged on `main`. This branch adds `src/CAWDBPAnchorV2.sol` and a separate test suite.

## Exact proposed ABI (AWP-0001 draft.1)

```solidity
constructor(address[] memory collections);
function publishEvent(address nftContract, uint256 tokenId, uint64 expectedCommitIndex, bytes32 eventCommitment, bytes calldata envelopeBytes) external;
function allowedCollection(address nftContract) external view returns (bool);
function nextCommitIndex(address nftContract, uint256 tokenId) external view returns (uint64);
event EventCommitted(address indexed nftContract, uint256 indexed tokenId, uint64 indexed commitIndex, bytes32 eventCommitment);
```

- Selector: `0xbde5653d`
- Event topic0: `0x326d62b787570198bc1dca337deaa9e2f6dee95f9be61e29b42429be890d6eac`
- Account identity: `(block.chainid, nftContract, tokenId)` as reconstructed by indexers. No chain selector in the method because the executing chain supplies it.
- Constructor allowlist is immutable in practice. Zero, no-code and duplicate collections are rejected.
- `msg.sender == tx.origin` and `ownerOf(tokenId) == msg.sender` are required. This narrow EOA-only model intentionally excludes smart contract wallets and relayers.
- `1 <= envelopeBytes.length <= 8192`; `keccak256(envelopeBytes) == eventCommitment`.
- `expectedCommitIndex == nextCommitIndex[nftContract][tokenId]`; every successful call emits exactly one `EventCommitted` and advances the counter by one; failed calls do not.
- No administrative roles, upgradeability, fee collection, hash-only posting, or state resetting upon NFT transfers. Full envelope bytes appear in the successful transaction *input* (STRICT-DA).

## Protocol boundary: what V2 DOES NOT prove

**CIP-0001:** Transfer history and transferRevision, historical NFT owner at the anchor position and ownership checkpoint, signed message and EIP-712 signature, expiry, nonces, `sequence`, and prevention of old-signature reuse after A→B→A are **indexer-side** validation, not on-chain tests. The transfer A→B→A Solidity test only demonstrates that the *current owner* can submit, and that the append-only commit counter is preserved; it does not prove historical signature replay protection.

**CIP-0002:** A Solidity call may anchor malformed CBOR or invalid signatures as long as the bytes have the requested Keccak commitment. The node must strictly parse/re-encode DAG-CBOR, enforce the `v/body/auth/sig` schema, check `bodyDigest`, verify EIP-712 and CIDv1 SHA-256 hashes, and only then admit the event into the valid sequence. `commitIndex` (all successful anchors) is **not** `sequence` (valid signed events).

**CIP-0003:** A node must retrieve canonical block/tx input/receipts/logs and complete NFT Transfer history, join by block+transaction+log position, check canonical ABI re-encoding, historical owner, finality, reorg rollback and DATA_UNAVAILABLE / PENDING_DEPENDENCY. An Anchor V2 contract does not implement an HTTP relay or indexer.

### Remaining mainnet blockers

1. Independent ABI JSON/binary vector tests and Solidity runtime verification; CI compilation alone does not establish off-chain interoperability.
2. Strict DAG-CBOR, EIP-712, CID and revision-aware relay/indexer implementation, including replay and reorg tests.
3. Confirm actual IIDP ERC-721 behavior, historical Transfer logs, and `ownerOf()` on 42 Chain; mock != deployed NFT.
4. Verify target chain EVM fork compatibility, genesis, RPC archival history, finality and calldata/gas cost.
5. Independent security review and multi-implementation conformance. **Do not deploy to mainnet yet.**

Run `FOUNDRY_PROFILE=ci forge fmt --check && FOUNDRY_PROFILE=ci forge build --sizes && FOUNDRY_PROFILE=ci forge test -vvv`. Existing GitHub Actions workflow triggers for branch pushes and PRs.
