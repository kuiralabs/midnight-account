# Fixtures

`passport-grants-v3.json` is Midnight Passport's published cross-implementation vector set for the scoped-grants draft's caller revision (`spec_version = 3`, `caller_commit`, the `scope:v2` digest), copied unchanged from [midnightntwrk/passport](https://github.com/midnightntwrk/passport) at commit `cd346383c89b9ac3b328122b0053d66a2ce6215e`, path `contract/src/tests/vectors/grants-v3.json`. It holds 36 vectors. It replaced the e1 set (commit `55aa2876edadc5aa873b6693d563d04342e99a88`, `grants-e1.json`), with which 28 of them are the same.

SHA-256 of the file as copied: `5703d72e3e0937d0d72398251fa23e40c1e66195dc17088d5d66d4a3c9344bc7`.

The recipes in `src/grants/` are written from the text of the draft at that commit and of MIP-0013 and MIP-0030 (k1 device and boot v2), not from Passport's code; these vectors are what they are checked against.

`sealed-forms-v1.json` holds fixed vectors for the library's four sealed forms: the InboxEntry (MIP-0012 section 6.4), the GrantViewSeal (grants draft section 8), the grant mailbox and the owner-device mailbox (this repository's own forms). `scripts/sealedVectors.ts` builds them on node:crypto (OpenSSL) from fixed inputs, independently of `src/`, which runs on noble; `test/sealedVectors.test.ts` checks that the file is what the script generates and that the library opens every vector. They are for any other implementation, a native one on Kuira's Rust or on CryptoKit included, to check its bytes against. Each vector gives the recipient's secret, the ephemeral secret and the nonces, so a sealer can reproduce the bytes exactly and an opener can check what it reads.

What a port has to match, beyond the primitives' own standards (X25519 per RFC 7748, HKDF-SHA256 per RFC 5869 with an empty salt, AES-256-GCM with a 12-byte nonce and a 16-byte tag):

- Every form stores the GCM tag before the ciphertext: header, ephemeral public key, nonce, tag, ciphertext. WebCrypto, RustCrypto's `aes-gcm` and CryptoKit put the tag after the ciphertext, so a port moves it.
- An X25519 secret is any 32 bytes, clamped where it is used; the vectors' secrets are not clamped. A shared secret of all zero bytes is refused.
- A k1 signature verifies in both forms of `s`, as the grants draft requires. RustCrypto's `k256` refuses a high `s` in its verifier, so a port on it normalises `s` first; noble-curves needs `lowS: false`.

`device-v1.json` holds an owner device's attestation of its read key on both arms, which is how a device joins an account through the chain: the device's secret and read secret, its keys, the attestation's preimage and digest, the attestation's bytes, its device code (`mn-device:<arm>:<x>:<y>:<read key>`) and the code it shows to be added (the same, then its signature). `scripts/deviceVectors.ts` made them from fixed keys; the signatures are hedged, so the file is kept rather than regenerated, and `test/deviceVectors.test.ts` checks that every attestation verifies and reads back and that every code reads back to the same device. A port checks it builds the same preimage from the attestation's own announcement and grinding nonce, verifies the signature, and reads both codes. `sealed-forms-v1.json`'s `ownerDevice` seals the JubJub attestation into the owner-device mailbox (its third kind, 0x03, two entries).
