// cli.js
import readline from 'readline';
import { generateWallet, restoreWallet, signMessage } from './wallet.js';

const NODE_URL = process.env.NODE_URL || 'http://localhost:3000';

function prompt(q) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(res => rl.question(q, ans => { rl.close(); res(ans.trim()); }));
}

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
  console.log('ALK CLI — Node:', NODE_URL);
  let wallet = null;

  while (true) {
    console.log('\n(1) Generate wallet\n(2) Restore wallet\n(3) Check balance\n(4) Send ALK\n(5) Start mining\n(6) Status\n(0) Exit');
    const c = await prompt('> ');
    if (c === '0') process.exit(0);

    if (c === '1') { wallet = generateWallet(); console.log('Address:', wallet.address); console.log('Mnemonic (save):', wallet.mnemonic); continue; }
    if (c === '2') { const m = await prompt('12-word mnemonic: '); try { wallet = restoreWallet(m); console.log('Restored. Address:', wallet.address); } catch { console.log('Invalid mnemonic.'); } continue; }
    if (c === '3') { const addr = wallet ? wallet.address : await prompt('Address: '); const b = await http('GET', '/balance/' + addr); console.log('Balance:', b.balance, 'ALK'); continue; }
    if (c === '4') {
      if (!wallet) { console.log('Create/restore a wallet first.'); continue; }
      const to = await prompt('To address: '); const amount = Number(await prompt('Amount: ')); const fee = Number(await prompt('Fee (0 default): ')) || 0;
      const nonce = Date.now();
      const msg = `${wallet.address}|${to}|${amount}|${fee}|${nonce}`;
      const signature = signMessage(wallet.privateKey, msg);
      const payload = { from: wallet.address, to, amount, fee, nonce, publicKey: wallet.publicKey, signature };
      try { const r = await http('POST', '/tx/send', payload); console.log('TX accepted:', r.ok); } catch (e) { console.log('TX failed:', e.message); }
      continue;
    }
    if (c === '5') {
      if (!wallet) { console.log('Create/restore a wallet first.'); continue; }
      console.log('Starting local mining loop (use miner.js for intensive mining).');
      // call miner endpoint loop by launching miner.js separately preferred
      await http('POST', '/heartbeat', { address: wallet.address });
      continue;
    }
    if (c === '6') { const s = await http('GET', '/status'); console.log(s); continue; }
  }
}

main().catch(e => console.error(e));
