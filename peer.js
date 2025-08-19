// peer.js
import WebSocket, { WebSocketServer } from 'ws';
import { chain as CHAIN } from './server.js';

const WS_PORT = Number(process.env.WS_PORT || 6001);
const BOOTSTRAP = (process.env.PEERS || '').split(',').map(s => s.trim()).filter(Boolean);

const peers = [];

function send(ws, msg) { try { ws.send(JSON.stringify(msg)); } catch {} }
function broadcast(msg) { for (const p of peers) if (p.socket.readyState === WebSocket.OPEN) send(p.socket, msg); }

export function getPeers() { return peers; }
export function broadcastNewBlock(block) { broadcast({ type: 'NEW_BLOCK', block }); }

function handleMessage(ws, data) {
  let msg; try { msg = JSON.parse(data); } catch { return; }
  if (msg.type === 'HELLO') { send(ws, { type: 'PEER_STATE', height: CHAIN.chain.length - 1, head: CHAIN.getHead().hash }); }
  if (msg.type === 'REQ_CHAIN') { send(ws, { type: 'CHAIN', chain: CHAIN.chain }); }
  if (msg.type === 'CHAIN') {
    const incoming = msg.chain || [];
    if (incoming.length > CHAIN.chain.length) {
      try {
        for (let i = 1; i < incoming.length; i++) if (incoming[i].prevHash !== incoming[i - 1].hash) throw new Error('Broken linkage');
        CHAIN.chain = incoming;
        CHAIN.balances = {};
        CHAIN.totalMined = 0;
        for (const blk of CHAIN.chain) {
          for (const tx of (blk.txs || [])) {
            if (tx.from && tx.from !== 'COINBASE') CHAIN.balances[tx.from] = (CHAIN.balances[tx.from] || 0) - (Number(tx.amount) + Number(tx.fee || 0));
            if (tx.to) CHAIN.balances[tx.to] = (CHAIN.balances[tx.to] || 0) + Number(tx.amount);
          }
          CHAIN.totalMined = blk.totalMinedAfter ?? CHAIN.totalMined;
        }
        CHAIN.save();
        console.log('✅ Chain synced. Height:', CHAIN.chain.length - 1);
      } catch (e) { console.warn('Rejected incoming chain:', e.message); }
    }
  }

  if (msg.type === 'NEW_BLOCK') {
    const blk = msg.block;
    const head = CHAIN.getHead();
    if (blk.prevHash === head.hash && blk.index === head.index + 1) {
      CHAIN.chain.push(blk);
      for (const tx of blk.txs || []) {
        if (tx.from && tx.from !== 'COINBASE') CHAIN.balances[tx.from] = (CHAIN.balances[tx.from] || 0) - (Number(tx.amount) + Number(tx.fee || 0));
        if (tx.to) CHAIN.balances[tx.to] = (CHAIN.balances[tx.to] || 0) + Number(tx.amount);
      }
      CHAIN.totalMined = blk.totalMinedAfter ?? CHAIN.totalMined;
      CHAIN.save();
      console.log('🔗 Appended block from peer:', blk.index);
    } else {
      broadcast({ type: 'REQ_CHAIN' });
    }
  }
}

function connect(url) {
  if (!url) return;
  const ws = new WebSocket(url);
  ws.on('open', () => {
    peers.push({ socket: ws, url });
    send(ws, { type: 'HELLO' });
    console.log('🔌 Connected to peer', url);
  });
  ws.on('message', data => handleMessage(ws, data));
  ws.on('close', () => {
    const idx = peers.findIndex(p => p.socket === ws);
    if (idx >= 0) peers.splice(idx, 1);
    setTimeout(() => connect(url), 5000);
  });
  ws.on('error', () => ws.close());
}

export function startP2P() {
  const wss = new WebSocketServer({ port: WS_PORT });
  wss.on('connection', ws => {
    peers.push({ socket: ws, url: `ws://localhost:${WS_PORT}` });
    send(ws, { type: 'HELLO' });
    ws.on('message', data => handleMessage(ws, data));
    ws.on('close', () => {
      const idx = peers.findIndex(p => p.socket === ws);
      if (idx >= 0) peers.splice(idx, 1);
    });
  });
  console.log(`🕸️  P2P WebSocket listening on :${WS_PORT}`);
  for (const url of BOOTSTRAP) connect(url);
  setInterval(() => broadcast({ type: 'REQ_CHAIN' }), 15000);
}
