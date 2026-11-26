// CobraSettle in the worker: finding a settled invoice on Mezo and the invoice key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMezo, invoiceKey, DESTINATIONS } from '../src/mezo.js';

const SETTLED = '0xf9d2e9f8997d56aae9bb8287e5a962e44e2effae03f6e9a3749a370abdce91b9';
const word = (n) => BigInt(n).toString(16).padStart(64, '0');

function fakeRpc(logs) {
  const calls = [];
  const fetchFn = async (_url, init) => {
    const { method, params } = JSON.parse(init.body);
    calls.push({ method, params });
    const result = method === 'eth_blockNumber' ? '0x64' : method === 'eth_getLogs' ? logs : '0x0';
    return { json: async () => ({ jsonrpc: '2.0', id: 1, result }) };
  };
  return { fetchFn, calls };
}

test('invoiceKey is the invoice id as bytes32', () => {
  assert.equal(invoiceKey(42), `0x${'0'.repeat(62)}2a`);
});

test('findSettled reads where the money landed from the Settled event', async () => {
  const data = `0x${word(11n * 10n ** 18n)}${word(1)}${word(1)}${word(5n * 10n ** 17n)}`; // amount, requested savings, delivered savings, shares
  const { fetchFn, calls } = fakeRpc([{ transactionHash: '0xabc', blockNumber: '0x50', data, topics: [SETTLED, invoiceKey(42)] }]);
  const mezo = createMezo('mainnet', fetchFn, '0x1111111111111111111111111111111111111111');
  const r = await mezo.findSettled(invoiceKey(42), 10);
  assert.equal(r.found.hash, '0xabc');
  assert.equal(r.found.delivered, 'savings');
  assert.equal(r.found.amount, (11n * 10n ** 18n).toString());
  assert.equal(r.found.shares, (5n * 10n ** 17n).toString());
  const q = calls.find((c) => c.method === 'eth_getLogs').params[0];
  assert.equal(q.address, '0x1111111111111111111111111111111111111111');
  assert.deepEqual(q.topics, [SETTLED, invoiceKey(42)]);
});

test('without a CobraSettle address nothing is scanned', async () => {
  const { fetchFn, calls } = fakeRpc([]);
  const r = await createMezo('testnet', fetchFn).findSettled(invoiceKey(1), 5);
  assert.equal(r.found, null);
  assert.equal(calls.length, 0);
});

test('destinations are wallet, savings, repay in contract order', () => {
  assert.deepEqual(DESTINATIONS, ['wallet', 'savings', 'repay']);
});
