// Fixed vectors for the account's four sealed forms (the InboxEntry, the
// GrantViewSeal, the grant mailbox and the owner-device mailbox), for any
// other implementation, a native one included, to check its bytes against.
// They are built here on node:crypto (OpenSSL), from fixed inputs and
// independently of src/, which seals and opens on noble; the layouts are
// written out from the headers of src/account/inbox.ts,
// src/grants/viewSeal.ts, src/grants/mailbox.ts and src/grants/ownerMailbox.ts.
// test/sealedVectors.test.ts fails if the file drifts from this script, and
// checks that the library opens every vector.
//
//   node scripts/sealedVectors.ts           print the vectors
//   node scripts/sealedVectors.ts --write   write test/fixtures/sealed-forms-v1.json

import { createCipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, hkdfSync } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

export const VECTORS_PATH = new URL('../test/fixtures/sealed-forms-v1.json', import.meta.url);
// The kept device vectors (scripts/deviceVectors.ts), whose JubJub attestation the owner-device vector seals.
const DEVICE_VECTORS_PATH = new URL('../test/fixtures/device-v1.json', import.meta.url);

const ENTRY_BYTES = 192;
const KEY_BYTES = 32;
const SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');

// 32 fixed bytes per label: SHA-256 of the label. Secrets are used as drawn,
// unclamped, as X25519 clamps them where they are used.
const fixed = (label: string, length = KEY_BYTES): Buffer => createHash('sha256').update(`sealed-forms-v1:${label}`).digest().subarray(0, length);

const privateKey = (raw: Buffer) => createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, raw]), format: 'der', type: 'pkcs8' });
const publicOf = (raw: Buffer): Buffer => createPublicKey(privateKey(raw)).export({ format: 'der', type: 'spki' }).subarray(-KEY_BYTES);
const shared = (secret: Buffer, peer: Buffer): Buffer =>
  diffieHellman({ privateKey: privateKey(secret), publicKey: createPublicKey({ key: Buffer.concat([SPKI_PREFIX, peer]), format: 'der', type: 'spki' }) });

const littleEndian = (value: bigint, width: number): Buffer => {
  const out = Buffer.alloc(width);
  for (let i = 0; i < width; i++) out[i] = Number((value >> BigInt(8 * i)) & 0xffn);
  return out;
};

// header || ephemeral public key || nonce || tag || ciphertext, zero-padded
// to `width` when one is given.
const seal = (recipientPk: Buffer, ephemeralSecret: Buffer, nonce: Buffer, header: Buffer, info: Buffer, associatedData: (ephemeralPk: Buffer) => Buffer, plaintext: Buffer, width?: number): Buffer => {
  const ephemeralPk = publicOf(ephemeralSecret);
  const key = Buffer.from(hkdfSync('sha256', shared(ephemeralSecret, recipientPk), Buffer.alloc(0), info, KEY_BYTES));
  const cipher = createCipheriv('aes-256-gcm', key, nonce).setAAD(associatedData(ephemeralPk));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const entry = Buffer.concat([header, ephemeralPk, nonce, cipher.getAuthTag(), ciphertext]);
  return width === undefined ? entry : Buffer.concat([entry, Buffer.alloc(width - entry.length)]);
};

const hex = (bytes: Buffer): string => bytes.toString('hex');

const recipientSecret = fixed('recipient secret');
const recipientPk = publicOf(recipientSecret);
const account = fixed('account');
const grantId = fixed('grant id');

const inbox = () => {
  const coin = { nonce: fixed('coin nonce'), color: fixed('coin color'), value: 123_456_789_012_345_678_901n };
  const header = Buffer.from([0x01, 0x01]);
  const plaintext = Buffer.concat([coin.nonce, coin.color, littleEndian(coin.value, 16).reverse()]);
  const entry = seal(recipientPk, fixed('inbox ephemeral'), fixed('inbox nonce', 12), header, Buffer.from('midnight:custody:inbox:v1'), () => header, plaintext, ENTRY_BYTES);
  return { ephemeralSecret: hex(fixed('inbox ephemeral')), nonce: hex(fixed('inbox nonce', 12)), coin: { nonce: hex(coin.nonce), color: hex(coin.color), value: coin.value.toString() }, entry: hex(entry) };
};

const viewSeal = () => {
  const encSecret = fixed('view enc secret');
  const header = Buffer.from([0x01, 0x01]);
  const entry = seal(recipientPk, fixed('view ephemeral'), fixed('view nonce', 12), header, Buffer.concat([Buffer.from('midnight:account:grant:view:v1'), grantId]), (ephemeralPk) => Buffer.concat([header, ephemeralPk, grantId, account]), encSecret);
  return { ephemeralSecret: hex(fixed('view ephemeral')), nonce: hex(fixed('view nonce', 12)), encSecret: hex(encSecret), seal: hex(entry) };
};

const PART_PLAINTEXT_BYTES = ENTRY_BYTES - 3 - KEY_BYTES - 12 - 16;

// One message in `parts` entries under one ephemeral key: part byte
// index << 4 | count, a fresh nonce per part.
const parts = (name: string, count: number, info: Buffer, associatedData: (part: number, ephemeralPk: Buffer) => Buffer, fields: Buffer) => {
  const plaintext = Buffer.concat([fields, Buffer.alloc(count * PART_PLAINTEXT_BYTES - fields.length)]);
  const ephemeralSecret = fixed(`${name} ephemeral`);
  const nonces = Array.from({ length: count }, (_, index) => fixed(`${name} nonce ${index}`, 12));
  const entries = nonces.map((nonce, index) => {
    const part = (index << 4) | count;
    const header = Buffer.from([0x02, 0x01, part]);
    return hex(seal(recipientPk, ephemeralSecret, nonce, header, info, (ephemeralPk) => associatedData(part, ephemeralPk), plaintext.subarray(index * PART_PLAINTEXT_BYTES, (index + 1) * PART_PLAINTEXT_BYTES)));
  });
  return { ephemeralSecret: hex(ephemeralSecret), nonces: nonces.map(hex), entries };
};

const grantMailbox = () => {
  const message = {
    salt: fixed('mailbox salt'),
    color: fixed('mailbox color'),
    recipientKind: 2,
    recipient: fixed('mailbox recipient'),
    maxCoinValue: 2n ** 120n + 7n,
    rpIdHash: fixed('mailbox rp_id_hash'),
    encSecret: fixed('mailbox enc secret'),
    caller: fixed('mailbox caller'),
  };
  const fields = Buffer.concat([message.salt, message.color, Buffer.from([message.recipientKind]), message.recipient, littleEndian(message.maxCoinValue, 16), message.rpIdHash, message.encSecret, message.caller]);
  const sealed = parts('mailbox', 2, Buffer.concat([Buffer.from('kuiralabs:grant:mailbox:v1'), grantId]), (part, ephemeralPk) => Buffer.concat([Buffer.from([0x02, 0x01, part]), ephemeralPk, grantId, account]), fields);
  return {
    ...sealed,
    message: {
      salt: hex(message.salt),
      color: hex(message.color),
      recipientKind: message.recipientKind,
      recipient: hex(message.recipient),
      maxCoinValue: message.maxCoinValue.toString(),
      rpIdHash: hex(message.rpIdHash),
      encSecret: hex(message.encSecret),
      caller: hex(message.caller),
    },
  };
};

const ownerMailbox = () => {
  const secret = fixed('owner enc secret');
  const sealed = parts('owner', 1, Buffer.concat([Buffer.from('kuiralabs:owner:mailbox:v1'), recipientPk]), (part, ephemeralPk) => Buffer.concat([Buffer.from([0x02, 0x01, part]), ephemeralPk, recipientPk, account]), Buffer.concat([Buffer.from([0x01]), secret]));
  return { ...sealed, kind: 'secret', secret: hex(secret) };
};

// The owner-device mailbox's third kind: a device's attested read key, kind
// 0x03 then the attestation's bytes, two entries.
const ownerDevice = () => {
  const { devices } = JSON.parse(readFileSync(DEVICE_VECTORS_PATH, 'utf8')) as { readonly devices: readonly { readonly attestation: string }[] };
  const attestation = devices[0]?.attestation;
  if (attestation === undefined) throw new Error('device-v1.json holds no device');
  const sealed = parts('owner device', 2, Buffer.concat([Buffer.from('kuiralabs:owner:mailbox:v1'), recipientPk]), (part, ephemeralPk) => Buffer.concat([Buffer.from([0x02, 0x01, part]), ephemeralPk, recipientPk, account]), Buffer.concat([Buffer.from([0x03]), Buffer.from(attestation, 'hex')]));
  return { ...sealed, kind: 'device', attestation };
};

export const sealedVectors = () => ({
  description: 'The account library sealed forms, built on node:crypto from fixed inputs by scripts/sealedVectors.ts',
  recipient: { secret: hex(recipientSecret), public: hex(recipientPk) },
  account: hex(account),
  grantId: hex(grantId),
  inbox: inbox(),
  viewSeal: viewSeal(),
  grantMailbox: grantMailbox(),
  ownerMailbox: ownerMailbox(),
  ownerDevice: ownerDevice(),
});

export const sealedVectorsJson = (): string => `${JSON.stringify(sealedVectors(), undefined, 2)}\n`;

if (import.meta.main) {
  if (process.argv.includes('--write')) writeFileSync(VECTORS_PATH, sealedVectorsJson());
  else process.stdout.write(sealedVectorsJson());
}
