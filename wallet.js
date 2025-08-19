// wallet.js
import pkg from 'elliptic';
const { ec: EC } = pkg;
import bip39 from 'bip39';
import crypto from 'crypto';

const ec = new EC('secp256k1');

function sha256(str) {
  return crypto.createHash('sha256').update(str).digest('hex');
}

export function mnemonicToPrivKey(mnemonic) {
  if (!bip39.validateMnemonic(mnemonic)) throw new Error('Invalid mnemonic');
  const seed = bip39.mnemonicToSeedSync(mnemonic);
  const hash = crypto.createHash('sha256').update(seed).digest();
  const key = ec.keyFromPrivate(hash);
  return key.getPrivate('hex');
}

export function generateWallet() {
  const mnemonic = bip39.generateMnemonic(128); // 12 words
  const priv = mnemonicToPrivKey(mnemonic);
  const key = ec.keyFromPrivate(priv);
  const pub = key.getPublic('hex');
  const address = pubKeyToAddress(pub);
  return { mnemonic, privateKey: priv, publicKey: pub, address };
}

export function restoreWallet(mnemonic) {
  const priv = mnemonicToPrivKey(mnemonic);
  const key = ec.keyFromPrivate(priv);
  const pub = key.getPublic('hex');
  const address = pubKeyToAddress(pub);
  return { mnemonic, privateKey: priv, publicKey: pub, address };
}

export function signMessage(privateKeyHex, message) {
  const key = ec.keyFromPrivate(privateKeyHex);
  const sig = key.sign(sha256(message));
  return sig.toDER('hex');
}

export function verifySignature(publicKeyHex, message, signatureHex) {
  const key = ec.keyFromPublic(publicKeyHex, 'hex');
  return key.verify(sha256(message), signatureHex);
}

export function pubKeyToAddress(pubKeyHex) {
  const h = sha256(pubKeyHex);
  return 'ALK' + h.slice(0, 10).toUpperCase();
}
