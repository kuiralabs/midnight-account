// The suite every sealed form of the account shares (the InboxEntry, the
// GrantViewSeal, the grant and owner-device mailboxes): an X25519 shared
// secret, HKDF-SHA256 with an empty salt to a 32-byte key, and AES-256-GCM
// with a 12-byte nonce and a 16-byte tag. Each form keeps the tag before the
// ciphertext, so the tag is handled apart here.

import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

export const AEAD_KEY_BYTES = 32;
export const AEAD_NONCE_BYTES = 12;
export const AEAD_TAG_BYTES = 16;

const EMPTY_SALT = new Uint8Array(0);

export const aeadKey = (shared: Uint8Array, info: Uint8Array): Uint8Array => hkdf(sha256, shared, EMPTY_SALT, info, AEAD_KEY_BYTES);

export type Sealed = { readonly ciphertext: Uint8Array; readonly tag: Uint8Array };

export const aeadSeal = (key: Uint8Array, nonce: Uint8Array, associatedData: Uint8Array, plaintext: Uint8Array): Sealed => {
  const out = gcm(key, nonce, associatedData).encrypt(plaintext);
  return { ciphertext: out.subarray(0, out.length - AEAD_TAG_BYTES), tag: out.subarray(out.length - AEAD_TAG_BYTES) };
};

// The plaintext, or undefined when authentication fails.
export const aeadOpen = (key: Uint8Array, nonce: Uint8Array, associatedData: Uint8Array, ciphertext: Uint8Array, tag: Uint8Array): Uint8Array | undefined => {
  const joined = new Uint8Array(ciphertext.length + tag.length);
  joined.set(ciphertext);
  joined.set(tag, ciphertext.length);
  try {
    return gcm(key, nonce, associatedData).decrypt(joined);
  } catch {
    return undefined;
  }
};
