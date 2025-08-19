// blockchain.js
import crypto from 'crypto';
import fs from 'fs';

const STATE_FILE = './alk_chain.json';

export const sha256 = (str) => crypto.createHash('sha256').update(str).digest('hex');
export const now = () => Math.floor(Date.now() / 1000);

function hexToBigInt(hex) { return BigInt('0x' + hex); }
function bigIntToHex(b) {
  let h = b.toString(16);
  if (h.length % 2) h = '0' + h;
  return h;
}

export function merkleRoot(items) {
  if (!items || items.length === 0) return sha256('');
  let level = items.map(x => sha256(JSON.stringify(x)));
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = level[i + 1] || left;
      next.push(sha256(left + right));
    }
    level = next;
  }
  return level[0];
}

// Difficulty / retarget
const INITIAL_TARGET = BigInt('0x00000fffffffffffffffffffffffffffffffffffffffffffffffffffffffffff');
const RETARGET_INTERVAL = 20;
const TARGET_BLOCK_TIME = 340; // seconds

// Monetary
const INITIAL_REWARD = 540;
const HALVING_INTERVAL_TOTAL = 5_400_000; // total ALK minted between halvings

export class Transaction {
  constructor({ from, to, amount, fee = 0, nonce = 0, signature = null, pubKey = null }) {
    this.from = from;
    this.to = to;
    this.amount = Number(amount);
    this.fee = Number(fee);
    this.nonce = Number(nonce);
    this.signature = signature;
    this.pubKey = pubKey;
  }
  hash() { return sha256(this.from + this.to + this.amount + this.fee + this.nonce); }
}

export class Block {
  constructor({ index, prevHash, timestamp, targetHex, nonce, submissions, txs, stateRoot, totalMinedAfter }) {
    this.index = index;
    this.prevHash = prevHash;
    this.timestamp = timestamp;
    this.targetHex = targetHex;
    this.nonce = nonce;
    this.submissions = submissions || [];
    this.txs = txs || [];
    this.stateRoot = stateRoot;
    this.merkle = merkleRoot(this.txs.map(t => t));
    this.hash = this.computeHash();
    this.totalMinedAfter = totalMinedAfter || 0;
  }
  headerString() { return this.index + this.prevHash + this.timestamp + this.targetHex + this.nonce + this.merkle + this.stateRoot; }
  computeHash() { return sha256(this.headerString()); }
}

export class Blockchain {
  constructor() {
    this.chain = [];
    this.mempool = [];
    this.balances = {};
    this.activeNodes = {};
    this.currentTarget = INITIAL_TARGET;
    this.currentRound = null;
    this.totalMined = 0;
    this.load();
    if (this.chain.length === 0) this.createGenesis();
  }

  createGenesis() {
    this.balances = {};
    const genesis = new Block({
      index: 0,
      prevHash: '0'.repeat(64),
      timestamp: now(),
      targetHex: bigIntToHex(this.currentTarget),
      nonce: 0,
      submissions: [],
      txs: [],
      stateRoot: this.computeStateRoot(),
      totalMinedAfter: 0
    });
    this.chain.push(genesis);
    this.save();
  }

  computeStateRoot() {
    const entries = Object.entries(this.balances).sort((a, b) => a[0].localeCompare(b[0]));
    return sha256(JSON.stringify(entries));
  }

  getHead() { return this.chain[this.chain.length - 1]; }

  currentBlockReward() {
    const epoch = Math.floor(this.totalMined / HALVING_INTERVAL_TOTAL);
    const reward = INITIAL_REWARD / Math.pow(2, epoch);
    return reward > 0 ? reward : 0;
  }

  addTx(tx) {
    if (!(tx instanceof Transaction)) tx = new Transaction(tx);
    if (tx.amount <= 0) return false;
    if (tx.from !== 'COINBASE') {
      const bal = this.balances[tx.from] || 0;
      if (bal < tx.amount + tx.fee) return false;
    }
    this.mempool.push(tx);
    return true;
  }

  applyTx(tx) {
    if (tx.from !== 'COINBASE') {
      this.balances[tx.from] = (this.balances[tx.from] || 0) - (tx.amount + tx.fee);
    }
    this.balances[tx.to] = (this.balances[tx.to] || 0) + tx.amount;
  }

  startRound() {
    const head = this.getHead();
    this.currentRound = {
      prevHash: head.hash,
      target: this.currentTarget,
      startedAt: now(),
      bestSolutions: [],
      sealed: false,
      graceEndsAt: null,
      nonceSeed: crypto.randomBytes(16).toString('hex')
    };
  }

  activeRound() {
    if (!this.currentRound || this.currentRound.prevHash !== this.getHead().hash || this.currentRound.sealed) {
      this.startRound();
    }
    return this.currentRound;
  }

  validateSubmission({ address, nonce, hash, when }) {
    const rnd = this.activeRound();
    if (this.getHead().hash !== rnd.prevHash) return { ok: false, reason: 'Stale round' };
    const expected = sha256(rnd.prevHash + rnd.nonceSeed + String(nonce) + address);
    if (expected !== hash) return { ok: false, reason: 'Hash mismatch' };
    const hVal = hexToBigInt(hash);
    const isUnderTarget = hVal < rnd.target;
    return { ok: true, isUnderTarget, hVal };
  }

  submitSolution({ address, nonce, hash, when }) {
    const rnd = this.activeRound();
    if (rnd.bestSolutions.find(s => s.address === address && s.nonce === nonce)) return { accepted: false, reason: 'Duplicate' };
    const val = this.validateSubmission({ address, nonce, hash, when });
    if (!val.ok) return { accepted: false, reason: val.reason };
    const rec = { address, nonce, hash, when, hVal: val.hVal, under: val.isUnderTarget };
    rnd.bestSolutions.push(rec);
    rnd.bestSolutions.sort((a, b) => a.when - b.when || (a.hVal < b.hVal ? -1 : 1));
    if (rnd.bestSolutions.length > 5000) rnd.bestSolutions.length = 5000;
    if (val.isUnderTarget && !rnd.graceEndsAt) rnd.graceEndsAt = now() + 10;
    return { accepted: true, underTarget: val.isUnderTarget, graceEndsAt: rnd.graceEndsAt };
  }

  maybeSealRound() {
    const rnd = this.activeRound();
    if (rnd.sealed) return null;
    if (!rnd.graceEndsAt || now() < rnd.graceEndsAt) return null;

    const winners = rnd.bestSolutions.filter(s => s.under).slice(0, 3);

    const R_TOTAL = this.currentBlockReward();
    const R1 = 0.54 * R_TOTAL;
    const R2 = 0.27 * R_TOTAL;
    const R3 = 0.135 * R_TOTAL;
    const R_ONLINE = 0.055 * R_TOTAL;

    const coinbaseTxs = [];
    if (winners[0]) coinbaseTxs.push(new Transaction({ from: 'COINBASE', to: winners[0].address, amount: R1 }));
    if (winners[1]) coinbaseTxs.push(new Transaction({ from: 'COINBASE', to: winners[1].address, amount: R2 }));
    if (winners[2]) coinbaseTxs.push(new Transaction({ from: 'COINBASE', to: winners[2].address, amount: R3 }));

    const cutoff = now() - 300;
    const active = Object.entries(this.activeNodes).filter(([, t]) => t >= cutoff).map(([addr]) => addr);
    if (active.length > 0) {
      const share = R_ONLINE / active.length;
      for (const addr of active) coinbaseTxs.push(new Transaction({ from: 'COINBASE', to: addr, amount: share }));
    }

    const paid = this.mempool.sort((a, b) => b.fee - a.fee).slice(0, 100);
    const txs = [...coinbaseTxs, ...paid];

    const snapshot = JSON.parse(JSON.stringify(this.balances));
    try { for (const tx of txs) this.applyTx(tx); } catch (e) { this.balances = snapshot; throw e; }

    const minted = coinbaseTxs.reduce((sum, t) => sum + t.amount, 0);
    this.totalMined += minted;

    const blk = new Block({
      index: this.chain.length,
      prevHash: this.getHead().hash,
      timestamp: now(),
      targetHex: bigIntToHex(this.currentTarget),
      nonce: winners[0] ? winners[0].nonce : 0,
      submissions: winners.map(w => ({ address: w.address, nonce: w.nonce, hash: w.hash, when: w.when })),
      txs,
      stateRoot: this.computeStateRoot(),
      totalMinedAfter: this.totalMined
    });

    const included = new Set(txs.map(t => t.hash()));
    this.mempool = this.mempool.filter(t => !included.has(t.hash()));

    this.chain.push(blk);

    if (this.chain.length > 1 && (this.chain.length - 1) % RETARGET_INTERVAL === 0) {
      const spanStart = this.chain[this.chain.length - 1 - RETARGET_INTERVAL];
      const spanEnd = this.getHead();
      const actualTime = spanEnd.timestamp - spanStart.timestamp;
      const expected = TARGET_BLOCK_TIME * RETARGET_INTERVAL;
      let factor = actualTime / expected;
      if (factor < 0.25) factor = 0.25;
      if (factor > 4.0) factor = 4.0;
      const headTarget = hexToBigInt(this.getHead().targetHex);
      const newTarget = headTarget * BigInt(Math.floor(factor * 1000)) / BigInt(1000);
      const floor = BigInt('0x000001ffffffffffffffffffffffffffffffffffffffffffffffffffffffffff');
      this.currentTarget = newTarget > floor ? newTarget : floor;
    }

    this.save();
    rnd.sealed = true;
    return blk;
  }

  heartbeat(address) { this.activeNodes[address] = now(); }
  getBalance(addr) { return this.balances[addr] || 0; }

  save() {
    const data = {
      chain: this.chain,
      mempool: this.mempool,
      balances: this.balances,
      targetHex: bigIntToHex(this.currentTarget),
      activeNodes: this.activeNodes,
      totalMined: this.totalMined
    };
    fs.writeFileSync(STATE_FILE, JSON.stringify(data, null, 2));
  }

  load() {
    if (!fs.existsSync(STATE_FILE)) return;
    try {
      const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      this.chain = (data.chain || []).map(b => new Block(b));
      this.mempool = (data.mempool || []).map(t => new Transaction(t));
      this.balances = data.balances || {};
      this.currentTarget = data.targetHex ? BigInt('0x' + data.targetHex) : INITIAL_TARGET;
      this.activeNodes = data.activeNodes || {};
      this.totalMined = data.totalMined || 0;
    } catch (e) {
      console.error('Failed to load state, starting fresh:', e);
      this.chain = []; this.mempool = []; this.balances = {}; this.currentTarget = INITIAL_TARGET; this.activeNodes = {}; this.totalMined = 0;
    }
  }
}
