// server.js
import express from 'express';
import cors from 'cors';
import http from 'http';
import { Blockchain, Transaction } from './blockchain.js';
import { generateWallet, restoreWallet, signMessage, verifySignature, pubKeyToAddress } from './wallet.js';
import { startP2P, broadcastNewBlock, getPeers } from './peer.js';

const PORT = process.env.PORT || 3000;
const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));

export const chain = new Blockchain();

setInterval(() => {
  const sealed = chain.maybeSealRound();
  if (sealed) {
    console.log('⛏️  New block', sealed.index, 'hash', sealed.hash.slice(0, 12), 'totalMined', chain.totalMined);
    broadcastNewBlock(sealed);
  }
}, 1000);

app.get('/', (_req, res) => res.send('ALK Seed Node running.'));
app.get('/status', (req, res) => {
  const head = chain.getHead();
  const rnd = chain.activeRound();
  res.json({
    height: chain.chain.length - 1,
    headHash: head.hash,
    currentTargetHex: rnd.target.toString(16),
    roundNonceSeed: rnd.nonceSeed,
    mempoolSize: chain.mempool.length,
    peers: getPeers().length,
    totalMined: chain.totalMined,
    currentBlockReward: chain.currentBlockReward()
  });
});

app.get('/round', (_req, res) => {
  const head = chain.getHead();
  const rnd = chain.activeRound();
  res.json({
    prevHash: head.hash,
    nonceSeed: rnd.nonceSeed,
    targetHex: rnd.target.toString(16),
    graceEndsAt: rnd.graceEndsAt,
    startedAt: rnd.startedAt
  });
});

app.get('/blocks', (_req, res) => res.json(chain.chain));
app.get('/mempool', (_req, res) => res.json(chain.mempool));
app.get('/balance/:addr', (req, res) => res.json({ address: req.params.addr, balance: chain.getBalance(req.params.addr) }));

app.post('/tx/send', (req, res) => {
  try {
    const { from, to, amount, fee = 0, nonce = 0, publicKey, signature } = req.body;
    if (!from || !to || amount == null || !publicKey || !signature) return res.status(400).json({ error: 'Missing fields' });
    const msg = `${from}|${to}|${amount}|${fee}|${nonce}`;
    if (!verifySignature(publicKey, msg, signature)) return res.status(400).json({ error: 'Invalid signature' });
    if (pubKeyToAddress(publicKey) !== from) return res.status(400).json({ error: 'Public key mismatch' });

    const ok = chain.addTx(new Transaction({ from, to, amount, fee, nonce, pubKey: publicKey, signature }));
    if (!ok) return res.status(400).json({ error: 'Insufficient balance or invalid tx' });
    chain.save();
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to add transaction' });
  }
});

app.post('/heartbeat', (req, res) => {
  const { address } = req.body || {};
  if (!address) return res.status(400).json({ error: 'Missing address' });
  chain.heartbeat(address);
  chain.save();
  res.json({ ok: true, at: Math.floor(Date.now() / 1000) });
});

app.post('/mine/submit', (req, res) => {
  try {
    const { address, nonce, hash, when } = req.body || {};
    if (!address || nonce == null || !hash || !when) return res.status(400).json({ accepted: false, reason: 'Missing fields' });
    const out = chain.submitSolution({ address, nonce, hash, when: Number(when) });
    chain.save();
    res.json(out);
  } catch (e) {
    console.error(e);
    res.status(500).json({ accepted: false, reason: 'Error' });
  }
});

app.post('/wallet/generate', (_req, res) => res.json(generateWallet()));
app.post('/wallet/restore', (req, res) => {
  try { res.json(restoreWallet(req.body?.mnemonic || '')); }
  catch { res.status(400).json({ error: 'Invalid mnemonic' }); }
});

const server = http.createServer(app);
server.listen(PORT, () => console.log(`HTTP listening on :${PORT}`));
startP2P();
