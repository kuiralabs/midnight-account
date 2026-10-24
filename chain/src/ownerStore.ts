// What the owner must remember between calls, and the port an application
// keeps it through. The SDK decides what is written and in which order: a
// record is written before the step it records is submitted, so an
// interruption leaves nothing the next run cannot finish. A store only has
// to keep what it is given, and replace it atomically.

import type { ScopeJson } from '@kuiralabs/midnight-account';

// A change coin the owner's spend will create, recorded before the spend is
// submitted (INV-4): until an inbox entry describes it, only this record can
// find it again.
export type ChangeJson = { readonly nonce: string; readonly color: string; readonly value: string };

// The owner's records of one account. A rotation's new secret joins
// `pendingEncryptionSecrets` before the rotation is submitted, and no secret
// is ever dropped: a rotation that lands while a run dies, or one still in
// the mempool when a retry signs another, never loses its key. Retired
// secrets are kept, so the owner's walk still opens entries sealed before a
// rotation. The owner's device is not here: the application keeps it, and
// gives it to each session (src/device.ts).
//
// `deviceReadKeys` are the read keys of the account's owner devices (each an
// X25519 public key, hex): every rotation seals the new secret to each other
// device's, in the owner-device mailbox, so a device that did not rotate
// still reads the account. `deviceAttestations` are other devices' read keys
// as their devices signed them (the attestation's bytes, hex), each sealed to
// only while its device is live on chain, so a removed device drops out on
// every device. `deviceResealPending` is set before a rotation and cleared
// once each other device has its message. `devicesJoining` are the
// attestations of devices being added, which are owed the account (its
// secret, the other devices' read keys and the grants' views) once their add
// lands. `bootSalt` is the deploying device's, for activating it; a device
// that joined the account later has none.
export type OwnerRecord = {
  readonly contractAddress: string;
  readonly bootSalt?: string;
  readonly encryptionSecret: string;
  readonly pendingEncryptionSecrets?: readonly string[];
  readonly retiredEncryptionSecrets?: readonly string[];
  readonly pendingChanges?: readonly ChangeJson[];
  readonly deviceReadKeys?: readonly string[];
  readonly deviceResealPending?: boolean;
  readonly deviceAttestations?: readonly string[];
  readonly devicesJoining?: readonly string[];
};

// `issuing` is written before `issue_grant` is submitted and `issued` once it
// lands, or `abandoned` once it can no longer land; `revoking` before a
// revocation is submitted and `revoked` once the rotation after it is done.
// `unlisted` is a live read grant found on chain that the roster held no key
// for, which the owner must reconnect.
export type RosterStatus = 'issuing' | 'issued' | 'abandoned' | 'revoking' | 'revoked' | 'unlisted';

export type RosterEntry = {
  readonly grantId: string;
  readonly status: RosterStatus;
  readonly slot?: number;
  readonly readPk?: string;
  readonly scope?: ScopeJson;
  // Marked before a rotation blinds the grant, cleared by its re-seal.
  readonly resealPending?: boolean;
  // Every re-seal is recorded (section 8 item 5).
  readonly reseals?: number;
  // Set once the grant is issued, and cleared once its view is sealed to
  // every other owner device (the owner-device mailbox).
  readonly deviceSharePending?: boolean;
  // When `issue_grant` was started: in seconds by the wall clock its expiry
  // is set by, and the account's auth_nonce then, which the record it lands
  // as carries as `issued_at` or more.
  readonly issuingSince?: number;
  readonly issuingFromNonce?: string;
};

// The roster of read grants the owner issued. `rotationOwed` is written
// before a revocation is submitted and cleared once the rotation after it is
// done, so a revocation that lands while a run dies still gets its rotation,
// once, however many grants it revoked.
export type Roster = { readonly entries: readonly RosterEntry[]; readonly rotationOwed?: string };

export const EMPTY_ROSTER: Roster = { entries: [] };

export type OwnerStore = {
  // The account's records, or undefined before a deploy has written them.
  readonly readOwner: () => OwnerRecord | undefined;
  readonly writeOwner: (record: OwnerRecord) => void;
  // When the records were last written, or undefined when there are none: a
  // deploy that has not landed is judged by it.
  readonly ownerWrittenAt: () => Date | undefined;
  // Moves the records of a deploy that never landed out of the way, keeping
  // their keys, and says where they are kept. The store then reads as empty.
  readonly setAsideOwner: () => string;
  readonly readRoster: () => Roster;
  readonly writeRoster: (roster: Roster) => void;
};
