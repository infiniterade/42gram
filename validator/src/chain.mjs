// SPDX-License-Identifier: AGPL-3.0-or-later
import { isBoundFormat } from '../../shared/bound-envelope.mjs';
// Chain access for the validator: CAWDBPAnchorV3 / V4 over JSON-RPC with ethers.
// The private key stays inside this module and is never logged or returned.
import { Contract, Interface, JsonRpcProvider, Wallet, getAddress, zeroPadValue, toBeHex } from 'ethers';
import { ANCHOR_V3_ABI, ANCHOR_V4_ABI, ANCHOR_V4_BOUND_ABI, ANCHOR_TOPIC, AUTH_TUPLE, SKIP_TOPIC } from '../../indexer/src/core.mjs';

const ABI = [
  ...ANCHOR_V3_ABI,
  'function checkEvent((' + AUTH_TUPLE + ' auth,bytes signature,bytes envelope) item) view returns (uint8)'
];
export const anchorV3 = new Interface(ABI);
export const anchorV4 = new Interface(ANCHOR_V4_ABI);

/**
 * rpcUrl, chainId, anchorAddress, privateKey (the validator wallet; it pays the gas).
 * gasMultiplierPercent: margin on top of eth_estimateGas (default 125 %).
 * V4: anchorVersion 4 and validatorName { contract, tokenId }, a name this wallet holds.
 */
export function ethersChain({
  rpcUrl, chainId, anchorAddress, privateKey, gasMultiplierPercent = 125, anchorVersion = 3, validatorName = null, anchorFormat = null, signer = null
}) {
  const provider = signer?.provider ?? new JsonRpcProvider(rpcUrl, Number(chainId), { staticNetwork: true, batchMaxCount: 1 });
  const wallet = signer ?? new Wallet(privateKey, provider);
  const v4 = anchorVersion === 4;
  const iface = isBoundFormat(anchorVersion, anchorFormat) ? new Interface(ANCHOR_V4_BOUND_ABI) : v4 ? anchorV4 : anchorV3;
  const anchor = new Contract(getAddress(anchorAddress), iface, wallet);
  const address = wallet.address;
  // V4 calls name the validator's name first.
  const args = (items) => (v4 ? [getAddress(validatorName.contract), BigInt(validatorName.tokenId), items] : [items]);
  return {
    address,
    blockNumber: () => provider.getBlockNumber(),
    checkEvent: (item) => anchor.checkEvent(item),
    balance: () => provider.getBalance(address),
    confirmedNonce: () => provider.getTransactionCount(address, 'latest'),
    /** V4: what the contract would do with these items now, one reason per item (0 = anchored). */
    async simulate(items) {
      if (!v4) throw new Error('simulate needs Anchor V4');
      return (await anchor.publishEvents.staticCall(...args(items), { from: address })).map(Number);
    },
    /** V4: CAW deposited in a name, in wei. */
    cawBalance: (contract, tokenId) => anchor.balanceOf(getAddress(contract), BigInt(tokenId)),
    /**
     * Estimate a publishEvents batch with its exact arguments from this
     * validator's own account: ethers' estimateGas issues eth_estimateGas
     * for the encoded publishEvents(validatorContract, validatorTokenId,
     * items) call with `from` = the validator wallet. `gas` is the raw
     * estimate; `gasLimit` adds the configured margin and is what the
     * transaction is sent with (and what batch splitting compares against
     * the safety target, so the margin is inside the target too).
     */
    async estimateBatch(items) {
      const [gas, price] = await Promise.all([
        anchor.publishEvents.estimateGas(...args(items), { from: address }), provider.send('eth_gasPrice', [])
      ]);
      const gasLimit = gas * BigInt(gasMultiplierPercent) / 100n;
      const gasPrice = BigInt(price);
      if (gasPrice <= 0n) throw new Error('No gas price from RPC');
      return { gas, gasLimit, gasPrice, costWei: gasLimit * gasPrice };
    },
    /** The latest block's gas limit (0 when the provider has no block), for the 90%-of-limit safety target. */
    async blockGasLimit() {
      const block = await provider.getBlock('latest');
      return block ? BigInt(block.gasLimit) : 0n;
    },
    async sendBatch(items, { nonce, gasLimit, gasPrice }) {
      const tx = await anchor.publishEvents(...args(items), { nonce, gasLimit, gasPrice, type: 0, chainId: Number(chainId) });
      return { txHash: tx.hash };
    },
    async receipt(hash) {
      const r = await provider.getTransactionReceipt(hash);
      if (!r) return null;
      const outcomes = r.logs.filter((log) => log.address.toLowerCase() === anchor.target.toLowerCase())
        .sort((a, b) => a.index - b.index)
        .map((log) => (log.topics[0] === ANCHOR_TOPIC
          ? { kind: 'committed', commitIndex: BigInt(log.topics[3]), commitment: log.data }
          : log.topics[0] === SKIP_TOPIC
            ? { kind: 'skipped', reason: Number(iface.parseLog(log).args.reason) }
            : null)).filter(Boolean);
      return {
        hash: r.hash, status: r.status, blockNumber: r.blockNumber, outcomes,
        gasUsed: r.gasUsed, effectiveGasPrice: r.gasPrice ?? r.effectiveGasPrice ?? 0n
      };
    },
    /** Which of these waiting events are already anchored (by anyone)? Map commitment → { txHash, commitIndex }. */
    async findCommitted(rows) {
      const found = new Map();
      if (!rows.length) return found;
      const wanted = new Set(rows.map((row) => row.commitment.toLowerCase()));
      const accounts = rows.map((row) => row.account.split(':'));
      const logs = await provider.getLogs({
        address: anchor.target, toBlock: 'latest',
        fromBlock: Math.max(0, Math.min(...rows.map((row) => Number(row.received_block))) - 1),
        topics: [ANCHOR_TOPIC, [...new Set(accounts.map(([nft]) => zeroPadValue(getAddress(nft), 32)))],
          [...new Set(accounts.map(([, tokenId]) => toBeHex(BigInt(tokenId), 32)))]]
      });
      for (const log of logs) {
        const commitment = log.data.toLowerCase();
        if (wanted.has(commitment)) found.set(commitment, { txHash: log.transactionHash, commitIndex: BigInt(log.topics[3]) });
      }
      return found;
    }
  };
}
