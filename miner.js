// miner.js
import { restoreWallet, generateWallet } from './wallet.js';
import crypto from 'crypto';

const NODE_URL = process.env.NODE_URL || 'http://localhost:3000';
const MNEMONIC = process.env.MNEMONIC || '';
const RATE_LIMIT_MS = 0;

function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
function hexToBigInt(h) { return BigInt('0x' + h); }

async function http(method, path, body) {
  const res = await fetch(NODE_URL + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path} ${res.status}`);
  return res.json();
}

async function main() {
  const wallet = MNEMONIC ? restoreWallet(MNEMONIC) : generateWallet();
  console.log('⛏️  Miner address:', wallet.address);
  if (!MNEMONIC) console.log('Mnemonic (save it):', wallet.mnemonic);

  setInterval(() => {
    fetch(NODE_URL + '/heartbeat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: wallet.address }),
    }).catch(() => {});
  }, 30000);

  let lastPrev = null;

  for (;;) {
    const round = await http('GET', '/round');
    if (!round.prevHash || !round.nonceSeed || !round.targetHex) { await new Promise(r => setTimeout(r, 1000)); continue; }
    if (round.prevHash !== lastPrev) {
      const status = await http('GET', '/status');
      console.log(`New round: height=${status.height} reward=${status.currentBlockReward} totalMined=${status.totalMined}`);
      lastPrev = round.prevHash;
    }

    const target = hexToBigInt(round.targetHex);

    for (let i = 0; i < 500000; i++) {
      const nonce = Math.floor(Math.random() * 2 ** 31);
      const h = sha256(round.prevHash + round.nonceSeed + String(nonce) + wallet.address);
      const hv = hexToBigInt(h);
      if (hv < target) {
        const payload = { address: wallet.address, nonce, hash: h, when: Math.floor(Date.now() / 1000) };
        try { const r = await http('POST', '/mine/submit', payload); console.log('WIN submitted:', r); } catch (e) { console.log('Submit error', e.message); }
        break;
      }
      if (RATE_LIMIT_MS) await new Promise(r => setTimeout(r, RATE_LIMIT_MS));
    }
    await new Promise(r => setTimeout(r, 200));
  }
}

main().catch(e => console.error(e));
