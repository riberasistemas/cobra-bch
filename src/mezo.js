// Direct MUSD payments on Mezo (Bitcoin-backed stablecoin, ERC-20, 18 decimals). NEAR Intents does not route MUSD,
// so the client sends MUSD straight to the freelancer's address and Cobra watches the chain for that exact amount.
// Docs: https://mezo.org/docs/developers/ · token addresses: github.com/mezo-org/musd (solidity/artifacts/deployments)

export const MEZO_NETWORKS = {
  testnet: {
    chainId: 31611, name: 'Mezo Testnet', rpc: 'https://rpc.test.mezo.org', explorer: 'https://explorer.test.mezo.org',
    musd: '0x118917a40FAF1CD7a13dB0Ef56C86De7973Ac503',
    borrowerSignatures: '0xD757e3646AF370b15f32EB557F0F8380Df7D639e', // MUSD loans: repay on behalf with an EIP-712 signature
    savings: null, // the MUSD Savings Rate is on mainnet only; on testnet a Savings choice lands in the wallet
  },
  mainnet: {
    chainId: 31612, name: 'Mezo', rpc: 'https://mezo-mainnet.boar.network', explorer: 'https://explorer.mezo.org',
    musd: '0xdD468A1DDc392dcdbEf6db6e34E89AA338F9F186',
    borrowerSignatures: '0xB57ab578BF20b3e318f3EFAA587C51DBccE5df7a',
    savings: '0xb4D498029af77680cD1eF828b967f010d06C51CC', // MUSD Savings Rate (sMUSD)
  },
};

export const MUSD_ASSET = 'mezo:musd'; // our own id for "pay MUSD directly", next to the 1Click asset ids
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'; // keccak("Transfer(address,address,uint256)")
// CobraSettle (settle/contracts/CobraSettle.sol): Settled(bytes32 invoice, address payee, address payer, uint256 amount,
// uint8 requested, uint8 delivered, uint256 shares). Destinations: 0 wallet, 1 MUSD Savings Rate, 2 repay the payee's loan.
const SETTLED = '0xf9d2e9f8997d56aae9bb8287e5a962e44e2effae03f6e9a3749a370abdce91b9';
export const DESTINATIONS = ['wallet', 'savings', 'repay'];
export const SETTLE_SELECTORS = { pay: '0xffb4c7ef', payWithPermit: '0x554c1164' };
const GET_NONCE = '0x2d0335ab'; // BorrowerOperationsSignatures.getNonce(address)
/** The invoice id as the bytes32 Cobra passes to CobraSettle (and finds again in the Settled event). */
export const invoiceKey = (id) => `0x${BigInt(id).toString(16).padStart(64, '0')}`;
const MAX_RANGE = 5_000; // blocks per eth_getLogs call; public RPCs cap the range

const pad32 = (hex) => `0x${hex.replace(/^0x/, '').toLowerCase().padStart(64, '0')}`;

/** 11200000000000000002 wei → "11.200000000000000002" (trailing zeros trimmed, never scientific notation). */
export function formatUnits(wei, decimals = 18) {
  const s = BigInt(wei).toString().padStart(decimals + 1, '0');
  const frac = s.slice(-decimals).replace(/0+$/, '');
  return `${s.slice(0, -decimals)}${frac ? `.${frac}` : ''}`;
}

/**
 * The exact amount a client must send for an invoice: the USD value in MUSD plus the invoice id in wei.
 * The tag (a few wei, worth nothing) tells two invoices of the same amount to the same freelancer apart.
 */
export const taggedAmount = (usdc6, invoiceId) => (BigInt(usdc6) * 10n ** 12n + BigInt(invoiceId)).toString();

/** ERC-20 transfer(to, amount) calldata, for the "pay with wallet" button. */
export const transferData = (to, wei) => `0xa9059cbb${pad32(to).slice(2)}${BigInt(wei).toString(16).padStart(64, '0')}`;

export function createMezo(network = 'testnet', fetchFn = (...a) => fetch(...a), settle = null) {
  const net = { ...(MEZO_NETWORKS[network] || MEZO_NETWORKS.testnet), settle: settle || null };
  let id = 0;

  async function rpc(method, params) {
    const res = await fetchFn(net.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
    const body = await res.json().catch(() => ({}));
    if (body.error || body.result === undefined) throw new Error(`Mezo ${method}: ${body.error?.message || res.status}`);
    return body.result;
  }

  return {
    net,
    blockNumber: async () => Number(BigInt(await rpc('eth_blockNumber', []))),

    /**
     * Looks for a MUSD Transfer of exactly `wei` to `to` from `fromBlock` on. Scans at most a few ranges per call
     * and returns where it stopped, so the next call continues from there: { found: { hash, block } | null, scanned }.
     */
    async findTransfer(to, wei, fromBlock, maxRanges = 4) {
      const head = Number(BigInt(await rpc('eth_blockNumber', [])));
      let from = fromBlock;
      for (let i = 0; i < maxRanges && from <= head; i++) {
        const until = Math.min(head, from + MAX_RANGE - 1);
        const logs = await rpc('eth_getLogs', [{
          address: net.musd, fromBlock: `0x${from.toString(16)}`, toBlock: `0x${until.toString(16)}`, topics: [TRANSFER, null, pad32(to)],
        }]);
        const hit = logs.find((l) => BigInt(l.data) === BigInt(wei));
        if (hit) return { found: { hash: hit.transactionHash, block: Number(BigInt(hit.blockNumber)) }, scanned: until };
        from = until + 1;
      }
      return { found: null, scanned: from - 1 };
    },

    /**
     * Looks for a CobraSettle payment of this invoice from `fromBlock` on (same paging as findTransfer).
     * Returns { found: { hash, block, amount, delivered, shares } | null, scanned }.
     */
    async findSettled(key, fromBlock, maxRanges = 4) {
      if (!net.settle) return { found: null, scanned: fromBlock - 1 };
      const head = Number(BigInt(await rpc('eth_blockNumber', [])));
      let from = fromBlock;
      for (let i = 0; i < maxRanges && from <= head; i++) {
        const until = Math.min(head, from + MAX_RANGE - 1);
        const logs = await rpc('eth_getLogs', [{ address: net.settle, fromBlock: `0x${from.toString(16)}`, toBlock: `0x${until.toString(16)}`, topics: [SETTLED, key] }]);
        if (logs.length) {
          const l = logs[0], w = (k) => BigInt(`0x${l.data.slice(2 + k * 64, 2 + (k + 1) * 64)}`);
          return { found: { hash: l.transactionHash, block: Number(BigInt(l.blockNumber)), amount: w(0).toString(), delivered: DESTINATIONS[Number(w(2))] || 'wallet', shares: w(3).toString() }, scanned: until };
        }
        from = until + 1;
      }
      return { found: null, scanned: from - 1 };
    },

    /** Current nonce the borrower must sign for a repayment (BorrowerOperationsSignatures.getNonce). */
    repayNonce: async (borrower) => BigInt(await rpc('eth_call', [{ to: net.borrowerSignatures, data: `${GET_NONCE}${pad32(borrower).slice(2)}` }, 'latest'])).toString(),

    txUrl: (hash) => `${net.explorer}/tx/${hash}`,
  };
}
