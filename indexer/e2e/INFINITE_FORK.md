# 42 Chain / IIDP 8 disposable fork experiment

This experiment uses a **local Anvil fork** to examine the real IIDP contract
code and token #8 while avoiding real wallets, funds, contract deployments and
transactions on 42 Chain. It is not mainnet deployment approval, an audit,
a finality guarantee, or proof that the public IIDAM site can post.

## Preparation

Install Foundry, dependencies for both `indexer/` and `web/`, and run
`forge build` as described in [README.md](./README.md). Use a fresh, isolated
Anvil process and the public 42 Chain RPC. Do not expose this Anvil RPC
to the internet: it permits local impersonation and uses public development
keys. From the repository root:

```sh
anvil --host 127.0.0.1 --port 18545 --chain-id 31337 \
  --fork-url https://evm-rpc.infinitedrive.xyz --no-storage-caching
```

In another terminal, from `indexer/`, run:

```sh
npm run test:infinite-fork
```

The test hardcodes the local Anvil endpoint. Before writing to it, the test
checks Anvil metadata, the local chain ID, the upstream chain ID, and the fork
block hash. Only `eth_chainId` and `eth_getBlockByNumber` are sent directly to
the upstream RPC by the test; Anvil separately reads source chain state. All
deployment, balance changes, impersonation, NFT transfer and posting happen
inside the local fork. The EOA owner on the fork must be impersonable and the
public RPC must be available.

## What is checked

1. Load the supplied actual IIDP contract and token #8 state from the fork;
   verify that the EIP-1967 implementation slot is nonzero.
2. Deploy Anchor V2 on the fork, impersonate the fork's token owner, and
   **simulate** transferring #8 to a public Anvil development wallet. This
   never changes the real NFT owner.
3. Sign an experimental post with the development wallet, submit it on the
   fork, and verify the transaction calldata, commitment and signature.
4. Confirm that the existing persistent Indexer refuses the proxy with
   `UNSUPPORTED_COLLECTION_PROXY` and does not mark its database READY.

The authorization revision used in step 3 is **synthetic**; this test does not
reconstruct IIDP's full historical ownership or verify proxy upgrades. The
Indexer must continue to reject that NFT until those trust assumptions are
resolved. A successful fork test does not establish a usable 42 Chain
Anchor or a Cloudflare-backed indexer; the web SDK remains restricted to chain
31337. Never use this procedure with a real private key or a live-chain RPC as
the local endpoint.
