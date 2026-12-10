42GRAM RC1 (bound-v2) — Independent Security Audit

Scope: the 5 files exactly as attached (CAWDBPAnchorV4Bound, RadixLedger, CawNamesV2, CawNamePrice, CawNamesV2Launcher), production settings only (CAW 0xce8a…49F0, no airdrop, firstMintId = 3, launch names #1/#2, one allowed collection, chain 421018, 10M block gas). I read the code line by line and traced value flow by hand; I did not re-run forge in this session, and I did not audit the token contract, the web/validator/Indexer, or the deployment page (see "Could not check").

Headline: no Critical and no High findings. Because there are none, §3's mandatory PoC does not trigger; I include one test anyway for the Medium finding.

Findings
M-1 — Medium — Just-in-time deposit sniping of fee distributions (economic, design-inherent)
- Location: CAWDBPAnchorV4Bound:deposit / _spendAndDistribute, RadixLedger:distribute
- What is wrong: Distributions are proportional to balances at the instant of the paying event, with no lockup, no time-weighting, and permissionless instant deposit/withdraw. Whoever is funded when a batch lands captures the distribution, however briefly.
- Exploit (numbers): Early after launch, suppose honest depositors total 100,000 CAW. Attacker (one-time sunk cost: mint an 8+ char name, 1,000,000 CAW burned) watches for a validator batch containing, say, 20 FOLLOWs (each sends 6,000 CAW to depositors = 120,000 CAW total). Attacker front-runs the batch with a 10,000,000 CAW deposit into their own name, captures ≈ 10,000,000 / 10,100,000 ≈ 99% ≈ 118,800 CAW of the distributions, then calls withdrawAll next block and recovers the full 10,000,000 principal. Repeatable per batch. Principal of others is never touched — only fee distributions are diverted — which is why this is Medium, not High.
- Conditions: requires a public/front-runnable mempool (or a slow validator pipeline between signing and submission) on 42 Chain. I could not verify 42 Chain's mempool/sequencer properties — if submission is effectively private or instant, this degrades to Low. Note the same proportional-to-current-balance rule is the caw.is baseline, so this may be an accepted design property; it should be an explicit acceptance, not a surprise.
- Fix (if not accepted): time-weighted balances or a minimum holding period before a deposit earns distributions; or snapshot distribution weights at a prior block. All change the economics vs caw.is — a design decision for the owner, not a patch I am prescribing.
L-1 — Low — Signed fields that are never verified on-chain: ownershipBlock, ownershipBlockHash, nonce, bodyDigest
- Location: CAWDBPAnchorV4Bound:_check (absence), Auth struct
- What is wrong: These four fields are inside the EIP-712 signature, but _check never compares ownershipBlock/ownershipBlockHash to any block, nonce to anything, or bodyDigest to the envelope. Any values at all are accepted if the owner signed them. On-chain safety does not depend on them (replay is actually prevented by sequence + previousEventDigest + transferRevision + owner check — see "No issue" list), so this is not directly exploitable against the Anchor.
- Risk path: if the Indexer or web client trusts these fields (e.g. treats ownershipBlockHash as proof of ownership at a block, or dedupes by nonce, or indexes the body by bodyDigest instead of hashing the envelope itself), an owner-signed-but-false value creates an Anchor↔Indexer divergence that no one can fix post-deployment.
- Fix: none needed in the contract if the Indexer independently derives/verifies all four (hash the envelope itself; look up ownership itself). Make this an explicit pre-launch conformance item — it is not currently in the brief's 3 checks.
L-2 — Low — Radix tree leaves are never pruned; emptied names permanently enlarge the tree
- Location: RadixLedger:set (zero-setting a leaf leaves leafIds[key] and the node in place)
- Effect: Every name that ever held a balance occupies tree nodes forever, including after withdrawAll. Depth is bounded by the 256-bit key space and in practice by key randomness (see gas analysis below), so this is slow storage/depth growth, not a freeze vector. Creating leaves requires existing names (≥1,000,000 CAW burn each), so griefing is expensive. No fix required; noted for completeness.
L-3 — Low — withdraw (partial) silently forfeits a sub-wei fractional remainder
- Location: CAWDBPAnchorV4Bound:withdraw → _closeSmallRemainder
- Withdrawing down to the last whole wei closes the stake and redistributes the < 1 wei (i.e. < 10⁻¹⁸ CAW) fraction to others. Value is economically zero and the behaviour is documented in the code comments, but the UI should not present withdraw(balanceOf) and withdrawAll as identical — they differ by that fraction and by the redistribution event. Info-grade in impact; listed as Low only because it is a real, if negligible, value movement the user didn't explicitly sign per-call.
I-1 — Info — A 50-event batch cannot fit in one block; liveness depends entirely on off-chain validator splitting
- Location: CAWDBPAnchorV4Bound:publishEvents, MAX_BATCH = 50
- The brief's own measurements (19.1M gas @128 names, 28.6M @4,096 names for 50 valid posts) exceed the 10M limit. This is disclosed in the code comments and is not a contract bug: an oversized transaction simply reverts, consumes nothing, advances no sequence, and can be retried smaller (10-event batches measured 3.5–5.8M). But it means "the contract works" and "the service works" are different claims — the second rests wholly on the validator estimating with exact arguments and splitting, which is brief check-item 2 and remains the single most important pre-launch verification.
I-2 — Info — Signed events are bearer instruments inside their window; revocation is indirect only
- Location: CAWDBPAnchorV4Bound:_check TTL logic
- Within [issuedAt, expiresAt] (≤7 days), anyone holding a signed event can cause it to be executed by its named validator exactly as signed — payment included. The owner cannot cancel a leaked/stored signature directly; the only revocations are: transfer the name (bumps transferRevision), drop the balance below cost + tip, or publish a different event consuming that sequence first. This is correctly reasoned in the code comments; the web UI should state it where users sign, especially since future-dated windows (issuedAt in the future) are permitted by design.
I-3 — Info — OTHER with tip = 0 still charges the signer 1,000 CAW to the validator
- Location: CAWDBPAnchorV4Bound:priceOf
- Deterministic from the signed fields (action, tip), so the validator cannot invent it — but a signer who reads "tip = 0" as "free" is wrong by 1,000 CAW. UI disclosure item, per caw.is baseline.
I-4 — Info — Token-behaviour assumptions in CawNamesV2
- Location: CawNamesV2:mint / _mintAtLaunch
- Unlike the Anchor's deposit (which measures the received delta), name minting does not verify the amount actually reaching 0x…dEaD. With the production xERC20 CAW (standard transfer, no fee) this is moot. It would only matter if the bridged CAW ever became fee-on-transfer or rebasing — I did not audit the token, so I state this as an assumption, not a verified fact.
Attack attempts required by the brief — results
- Take/freeze another name's deposit: Failed. withdraw/withdrawAll require ownerOf(tokenId) == msg.sender; balances are keyed by (collection, tokenId), and the only way to control another name's deposit is to own its NFT — which is the caw.is ownership model, not a bypass. Dust deposits into a victim name only add value. Pushing totalCaw to the uint128 cap would need ≈3.4×10²⁰ CAW, above any plausible supply.
- Make _assertAccounting revert permanently: Failed. I traced every mutation: deposit (+received on both sides), withdraw/withdrawAll (fraction redistribution nets exactly: −raw + fraction = −amount·2¹²⁸), and _pay for every action (−(cost+tip) + toDepositors + toReceiver + toValidator = 0, including the OTHER 1,000-CAW floor and all aliasing cases where payer = receiver and/or validator — operations are sequential set/increase reading current balances, and _spendAndDistribute zeroes the payer before distribute, so the payer is exactly excluded, then restores the post-spend balance). _split always returns l + r = target, so rounding cannot break the invariant. distribute's NoDistributionRecipients revert is unreachable from _pay/_closeSmallRemainder/withdrawAll: a sub-wei remainder can only exist when the ledger total is a multiple of 2¹²⁸ shared with at least one other funded holder (a sole holder's raw balance is always an exact multiple of 2¹²⁸, so fraction = 0 for the final holder). Residual uncertainty: this rests on the Radix tree's internal invariants (below), which I verified by reading, not by fuzzing in this session.
- Rounding/splitting tricks in RadixLedger: No economic exploit. Each branch split floors left and gives the remainder right; the bias is < 1 raw subunit (2⁻¹²⁸ wei) per node per push — even adversarially accumulated it cannot reach 1 wei. Keys are keccak256(collection, tokenId); token IDs are sequential and each name costs ≥1M CAW to mint, so an attacker cannot grind a "right-heavy" or path-deepening key against a victim. Branch bits are key-derived, not insertion-derived, so insertion-order manipulation does not change allocations for identical final balances.
- Signature replay/mixing: Failed on every axis. Domain separator is recomputed per call with block.chainid and address(this), and auth.chainId is also signed and checked — cross-chain and cross-contract replay both fail. Replay of the same event fails SKIP_SEQUENCE after first execution (sequence and lastCommitment = keccak(envelope) both advance, and updates happen before _pay). After any NFT transfer (including self-transfer) transferRevision increments in CawNamesV2._update and the old signature dies with SKIP_TRANSFER_REVISION; transfer-back does not revive it (revision is monotonic). Mixing validators fails SKIP_VALIDATOR without consuming the event, so a front-runner cannot burn a victim event by submitting it to the wrong validator — and submitting it to the right validator requires owning that validator name (NotValidatorOwner reverts the whole call). Signatures are canonical-only (65 bytes, v ∈ {27,28}, low-s enforced), so malleability duplicates are rejected. The expiresAt < issuedAt case cannot reach the TTL subtraction (the expired / not-yet checks return first for every possible block.timestamp), so no underflow-revert DoS there. Future windows are a deliberate, disclosed design choice (I-2).
- Steal/redirect a tip: Failed. Tip amount, validator contract and validator token ID are all signed; the batch-level validator must equal the signed one and be owned by the caller. The tip is credited to the validator name's ledger balance, not to msg.sender directly, so even the legitimate submitter cannot divert it to a wallet.
- Block another account's sequence: Failed. Skipped events change no state; advancing someone's sequence requires a valid owner signature for exactly that sequence and previousEventDigest. A withheld signed event can only ever be published as-is, by its named validator.
- Make a whole publishEvents batch revert: No attacker-controlled path found. Per-item failures are skips, not reverts. _pay reverts (InsufficientBalance, accounting, tree) are unreachable for an item that just passed _check in the same loop iteration, and state from earlier items in the batch is visible to later _checks (checks are inside the loop, not pre-computed). The batch composer is the validator itself; an attacker cannot inject an item into someone else's batch. Whole-call reverts are limited to the documented preconditions (empty/oversized batch, caller not owning the validator name) and to out-of-gas (I-1).
- Gas growth vs the 10M limit: withdraw/withdrawAll/deposit are O(tree depth); depth is bounded by 256 key bits and realistically ~log₂(names) for hashed keys, consistent with the brief's 272k–384k measurements at up to 4,096 names — no plausible name count pushes a single withdraw over 10M, because deepening a victim's path requires keccak-prefix grinding via sequential, ≥1M-CAW-per-name mints. publishEvents per-event cost plateaus similarly; the exposure is batch count, handled by splitting (I-1). One honest caveat: I verified this by complexity analysis and the brief's measurements, not by my own 100k-name stress test.
- Reentrancy: No path in production configuration. Anchor's state-changing functions are nonReentrant; the token transfer in withdraw happens after all state updates; CawNamesV2 uses _mint (no receiver callback) everywhere including airdrop, and its only external call is to the fixed CAW token. The Anchor's view calls into the NFT (ownerOf, transferRevision via try/catch) run inside the reentrancy guard during publishEvents.
- Permanently stuck states: None found. CawNamesV2Launcher address prediction (nonce-1 CREATE) is safe: a reverted first launch rolls back the launcher's nonce with everything else, so a retry predicts the same address; a successful launch sets names and blocks re-launch. With production settings airdrop() is inert (drops for #1/#2 with their launch names skip; anything else fails Merkle verification against root 0 and reverts harmlessly), and mintOpen() is true from deployment (0 ≥ 0). Launch-name pricing checks out: elonmusk/donaldtrump are 8 chars → 1,000,000 CAW each → 2,000,000 CAW to 0x…dEaD, matching the brief. Duplicate launch IDs revert via _mint; duplicate names via _idOf; a launch name/ID colliding with the (empty) airdrop list is impossible in this configuration.
Foundry test for M-1 (Medium — included voluntarily; no Critical/High exists to demonstrate)

Self-contained except for OpenZeppelin ERC20 and the two audited contracts; StubNames is an ABI-level stand-in (the Anchor only calls ownerOf and transferRevision).

solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {CAWDBPAnchorV4Bound} from "../src/CAWDBPAnchorV4Bound.sol";

contract MockCAW is ERC20 {
    constructor() ERC20("CAW", "CAW") {}
    function mint(address to, uint256 a) external { _mint(to, a); }
}
contract StubNames {
    mapping(uint256 => address) public owners;
    function setOwner(uint256 id, address o) external { owners[id] = o; }
    function ownerOf(uint256 id) external view returns (address) {
        address o = owners[id]; require(o != address(0)); return o;
    }
    function transferRevision(uint256) external pure returns (uint64) { return 0; }
}

contract JitDepositSnipingTest is Test {
    uint256 constant ALICE_KEY = 0xA11CE;
    MockCAW caw; StubNames names; CAWDBPAnchorV4Bound anchor;
    address alice; address bob = address(0xB0B); address attacker = address(0xA77AC);
    address relayer = address(0xRE1A); // owns validator name #2

    function setUp() public {
        alice = vm.addr(ALICE_KEY);
        caw = new MockCAW(); names = new StubNames();
        names.setOwner(1, alice);   // payer name
        names.setOwner(2, relayer); // validator name
        names.setOwner(3, bob);     // honest depositor
        names.setOwner(4, attacker);
        address[] memory cols = new address[](1); cols[0] = address(names);
        anchor = new CAWDBPAnchorV4Bound(caw, cols);
        caw.mint(alice, 100_000 ether); caw.mint(bob, 100_000 ether);
        caw.mint(attacker, 20_000_000 ether);
        vm.prank(alice);   caw.approve(address(anchor), type(uint256).max);
        vm.prank(bob);     caw.approve(address(anchor), type(uint256).max);
        vm.prank(attacker);caw.approve(address(anchor), type(uint256).max);
        vm.prank(alice); anchor.deposit(address(names), 1, 10_000 ether);
        vm.prank(bob);   anchor.deposit(address(names), 3, 100_000 ether);
    }

    function _signedPost() internal view returns (CAWDBPAnchorV4Bound.SignedEvent memory ev) {
        CAWDBPAnchorV4Bound.Auth memory a;
        a.chainId = block.chainid; a.nftContract = address(names); a.tokenId = 1;
        a.owner = alice; a.sequence = 0; a.expiresAt = uint64(block.timestamp + 1 days);
        a.issuedAt = uint64(block.timestamp); a.action = 0; // ACTION_CAW: 5,000 CAW, all to depositors
        a.validatorContract = address(names); a.validatorTokenId = 2;
        ev.auth = a; ev.envelope = bytes("post");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ALICE_KEY, anchor.eventDigest(a));
        ev.signature = abi.encodePacked(r, s, v);
        (v, r, s) = vm.sign(ALICE_KEY, anchor.envelopeSealDigest(a, ev.envelope));
        ev.envelopeSeal = abi.encodePacked(r, s, v);
    }

    function test_jitDepositCapturesDistribution() public {
        // Attacker deposits 10,000,000 CAW in the same block, just before the batch.
        vm.prank(attacker); anchor.deposit(address(names), 4, 10_000_000 ether);
        CAWDBPAnchorV4Bound.SignedEvent[] memory items =
            new CAWDBPAnchorV4Bound.SignedEvent[](1);
        items[0] = _signedPost();
        vm.prank(relayer); anchor.publishEvents(address(names), 2, items);
        // 5,000 CAW distributed over 10,100,000 CAW of others: attacker ~99%, bob ~1%.
        assertGt(anchor.balanceOf(address(names), 4), 10_000_000 ether + 4_900 ether);
        assertLt(anchor.balanceOf(address(names), 3), 100_000 ether + 60 ether);
        // Attacker exits whole, principal intact, distribution captured.
        vm.prank(attacker); anchor.withdrawAll(address(names), 4);
        assertGt(caw.balanceOf(attacker), 20_000_000 ether + 4_900 ether);
    }
}

Areas checked and found clean

EIP-712 domain separation (chain + contract, double-bound via signed chainId); seal binding of the exact envelope bytes; sequence/commitment chaining; transfer-revision invalidation; validator binding of tips; accounting invariant across all actions, aliases, and the final-holder case; Radix split exactness (l + r = target) and order-independence of branch bits; deposit received-delta measurement (fee-on-transfer safe at the Anchor); totalCaw cap arithmetic (no overflow: (2¹²⁸−1)·2¹²⁸ < 2²⁵⁶); TTL check ordering (no underflow path); canonical signature enforcement; launcher CREATE-address prediction under revert/retry; launch pricing (2 × 1M CAW); airdrop code under the zero-root configuration (inert); name validation (a-z0-9, 1–255) making tokenURI injection-safe; price table in CawNamePrice (pure, immutable, matches the brief).

What I could not check

The CAW token contract itself (xERC20 bridge behaviour, fee/rebase, bridge admin) — several conclusions assume a standard ERC20. 42 Chain's mempool/sequencer (decides M-1's real severity). The web signer, validator splitting implementation, and Indexer (L-1 and I-1/I-2 live there). The deployment page's constructor-argument generation. I did not fuzz RadixLedger or run the repo's 193 tests in this session; the tree-invariant conclusions are from code reading and invariant tracing.

Verdict

Deploy — conditional, with no contract changes required by this audit. No Critical or High issues exist in the code under the production settings. The conditions are all off-chain and should be evidenced before deployment, because nothing can be fixed afterwards: (1) the brief's three conformance checks, with validator batch-splitting demonstrated against the real 10M limit at realistic name counts; (2) an added check that the Indexer/web never trust the unverified signed fields in L-1; (3) an explicit, recorded decision on M-1 — accept the caw.is proportional-distribution economics as-is, or change them before deployment, since they cannot be changed after.

日本語のまとめ

本番設定（エアドロップなし、初期名2件、一般ミント開始ID=3）のもとで5ファイルを精査しましたが、Critical / High の脆弱性は見つかりませんでした。他人の預入を引き出す・凍結する、チップを横取りする、署名を別チェーン・別コントラクト・譲渡後・別バリデーターへ使い回す、他人のシーケンスを塞ぐ、会計チェック（_assertAccounting）を恒常的に revert させる、といった攻撃はすべて成立しませんでした。RadixLedger の按分も、丸め誤差が 1 wei 未満に収まり、合計の保存が厳密に保たれることを確認しています。

残る指摘は3点です。(1) Medium：手数料分配が「その瞬間の残高比例」でロック期間がないため、大きな分配の直前に大口預入して直後に引き出す JIT 狙撃が理論上可能（元本には触れず、分配金のみ。42 Chain のメモリプールが公開型かどうか未確認で、caw.is 本来の設計でもあります）。(2) Low：ownershipBlock 等の一部署名項目はオンチェーンで検証されないため、Indexer 側で鵜呑みにしないこと。(3) 運用条件：50件バッチはガス上限を超えるため、バリデーターの分割送信が正しく動くことが本番の前提です。

結論は「コントラクトの修正は不要。ただし上記のオフチェーン確認（特にバリデーターの分割と Indexer の照合）が済んでから配置可」です。