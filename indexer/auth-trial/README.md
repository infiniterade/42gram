# Local mock-NFT ownership proof

This is an isolated development experiment, not a login endpoint or an IIDAM
registration service. It accepts only HTTP loopback `127.0.0.1`, checks Anvil
chain ID 31337, and refuses EIP-1967 implementation proxies and contract
wallets. It never sends a transaction or requests a private key. The local E2E
uses only the public Anvil development mnemonic and a disposable mock NFT.

An in-memory, two-minute, single-use challenge binds the signing address,
mock collection and token ID to a Sign-In with Ethereum-style message. The
verifier consumes it before any asynchronous RPC call, recovers the signer,
checks the mock NFT owner at a pinned local block and checks that the block
hash did not change during the read. Tests reject reused, altered, expired and
concurrent challenges, non-owners, wrong networks, proxies, contract wallets
and a changed block. A successful result is labelled `LOCAL_ONLY`,
`UNVERIFIED_RPC` and `FINALITY_UNKNOWN`.

The Anvil integration also transfers mock token #8 between two development
accounts. A new proof by the former owner fails; one by the new owner succeeds.

## Simulated session lifecycle

`local-sessions.mjs` uses a separate test-only D1 table from
`../cloudflare/trial-auth-schema.sql`. A successful local proof creates a
five-minute random bearer token; only its SHA-256 digest is stored. A new
service instance can read a session from the same simulated D1. Every
authorization rechecks mock NFT ownership, the original block hash and
Transfer logs since the session began, and reads the session again after the
RPC checks so an overlapping logout takes effect. It revokes on observed
ownership change, including an A→B→A transfer. The scan refuses ranges over
1,000 blocks. Tests use only local Miniflare, Anvil and mock RPC responses;
they do not touch the user's Cloudflare database or wallet.

This is an authorization check, not a protected action. Transfers can happen
after a check; there is no atomic transaction spanning a chain and a database.
There is no background transfer watcher: a change is detected on the next
check. Complete and canonical transfer logs are assumed from the local RPC;
an incomplete or malicious RPC could conceal an A→B→A transfer. Outstanding
challenges remain in the memory of one process and do not survive a restart.

Do not deploy or use this code to protect actual accounts or 42 Chain.
The in-memory challenge table is neither persistent nor shared between server
instances; simulated D1 sessions do not have a cookie, HTTP endpoint or CSRF
protection; the RPC is not independently verified; merely checking a proxy slot
does not rule out all proxy designs; the transfer history and finality are not
proven. Contract wallets (ERC-1271), origin/CSRF enforcement, rate limiting,
safe persistent single-use challenges, production session lifecycle/revocation,
complete ownership-history validation, recovery and security review remain unresolved. The
existing production Indexer proxy guard is unchanged.

Reference: [ERC-4361: Sign-In with Ethereum](https://eips.ethereum.org/EIPS/eip-4361/).

