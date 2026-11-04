// The owner's device-gated calls, whatever the device's arm: each signs the
// call's challenge over the current `auth_nonce`, runs the circuit of the
// device's arm (`_with_jubjub` or `_with_k256`), and then re-reads the
// holder's use counter from the `devices` set (MIP-0013 section 4), so a call
// that failed in part can never leave it wrong.

import { type Bytes32, type GrantScope, type HeldCoin, INBOX_BATCH_SIZE, INBOX_ENTRY_BYTES, type Point, issueArguments, issueCall, pointCoordinates } from '@kuiralabs/midnight-account';
import { createUnprovenCallTx } from '@midnight-ntwrk/midnight-js-contracts';
import { type AccountCircuitArguments, compiledAccount } from './account.ts';
import type { UnprovenCall } from './compose.ts';
import type { Connection } from './connect.ts';
import { type OwnerDevice, recoverUseCounter, toJubjubPoint } from './device.ts';
import { classifying } from './errors.ts';
import { PRIVATE_STATE_ID } from './providers.ts';

export type OwnerCalls = ReturnType<typeof ownerCalls>;

export const ownerCalls = (connection: Connection, device: OwnerDevice) => {
  const { account, self, readLedger } = connection;
  const authNonce = async (): Promise<bigint> => (await readLedger()).auth_nonce;
  const resync = async (): Promise<void> => {
    device.useCounter = recoverUseCounter(await readLedger(), self, device);
  };
  // Runs one gated call, its failure classified; the counter is re-read
  // whether or not it landed, since a call can fail after its guaranteed part
  // consumed the entry.
  const gated = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await classifying(run);
    } finally {
      await resync();
    }
  };

  return {
    // Activation is deterministic in the committed key and needs no signature
    // (MIP-0013 section 3); the k1 arm takes the key as its two coordinates
    // and the envelope its boot commitment binds.
    activate: async (bootSalt: Bytes32) =>
      device.arm === 'v1'
        ? classifying(() => account.callTx.activate_initial_device_with_jubjub(toJubjubPoint(device.pk), bootSalt))
        : classifying(() => account.callTx.activate_initial_device_with_k256(...pointCoordinates(device.pk), BigInt(device.envelope), bootSalt)),

    withdrawUnshielded: async (color: Bytes32, amount: bigint, recipient: Bytes32) => {
      const call = { circuit: 'withdraw_unshielded', color, amount, recipient } as const;
      const nonce = await authNonce();
      return gated(async () =>
        device.arm === 'v1'
          ? await account.callTx.withdraw_unshielded_with_jubjub(color, amount, { bytes: recipient }, ...device.authorise(self, call, nonce))
          : await account.callTx.withdraw_unshielded_with_k256(color, amount, { bytes: recipient }, ...device.authorise(self, call, nonce)),
      );
    },

    withdrawShielded: async (recipient: Bytes32, amount: bigint, coin: HeldCoin) => {
      const call = { circuit: 'withdraw_shielded', recipient, color: coin.color, amount, coin } as const;
      const nonce = await authNonce();
      return gated(async () =>
        device.arm === 'v1'
          ? await account.callTx.withdraw_shielded_with_jubjub({ bytes: recipient }, coin.color, amount, ...device.authorise(self, call, nonce))
          : await account.callTx.withdraw_shielded_with_k256({ bytes: recipient }, coin.color, amount, ...device.authorise(self, call, nonce)),
      );
    },

    // A shielded payment to another contract, as one call of a composed
    // transaction: the payee's claim must travel with it (src/compose.ts).
    // `landed` re-reads the use counter once the composed transaction is in.
    unprovenWithdrawShieldedToContract: async (recipient: Bytes32, amount: bigint, coin: HeldCoin): Promise<UnprovenCall & { readonly landed: () => Promise<void> }> => classifying(async () => {
      const call = { circuit: 'withdraw_shielded_to_contract', recipient, color: coin.color, amount, coin } as const;
      const nonce = await authNonce();
      const base = { compiledContract: compiledAccount, contractAddress: connection.address, privateStateId: PRIVATE_STATE_ID };
      if (device.arm === 'v1') {
        const args: AccountCircuitArguments<'withdraw_shielded_to_contract_with_jubjub'> = [{ bytes: recipient }, coin.color, amount, ...device.authorise(self, call, nonce)];
        const unproven = await createUnprovenCallTx(connection.providers, { ...base, circuitId: 'withdraw_shielded_to_contract_with_jubjub', args });
        return { circuitId: 'withdraw_shielded_to_contract_with_jubjub', unprovenTx: unproven.private.unprovenTx, landed: resync };
      }
      const args: AccountCircuitArguments<'withdraw_shielded_to_contract_with_k256'> = [{ bytes: recipient }, coin.color, amount, ...device.authorise(self, call, nonce)];
      const unproven = await createUnprovenCallTx(connection.providers, { ...base, circuitId: 'withdraw_shielded_to_contract_with_k256', args });
      return { circuitId: 'withdraw_shielded_to_contract_with_k256', unprovenTx: unproven.private.unprovenTx, landed: resync };
    }),

    appendInbox: async (entry: Uint8Array) => {
      const call = { circuit: 'append_inbox', entry } as const;
      const nonce = await authNonce();
      return gated(async () =>
        device.arm === 'v1'
          ? await account.callTx.append_inbox_with_jubjub(entry, ...device.authorise(self, call, nonce))
          : await account.callTx.append_inbox_with_k256(entry, ...device.authorise(self, call, nonce)),
      );
    },

    // Up to INBOX_BATCH_SIZE entries under one signature, in one transaction;
    // the contract takes every slot, those not in use zero.
    appendInboxBatch: async (entries: readonly Uint8Array[]) => {
      const call = { circuit: 'append_inbox_batch', entries } as const;
      const slots = Array.from({ length: INBOX_BATCH_SIZE }, (_, index) => entries[index] ?? new Uint8Array(INBOX_ENTRY_BYTES));
      const count = BigInt(entries.length);
      const nonce = await authNonce();
      return gated(async () =>
        device.arm === 'v1'
          ? await account.callTx.append_inbox_batch_with_jubjub(slots, count, ...device.authorise(self, call, nonce))
          : await account.callTx.append_inbox_batch_with_k256(slots, count, ...device.authorise(self, call, nonce)),
      );
    },

    rotateEncKey: async (newKey: Bytes32) => {
      const call = { circuit: 'rotate_enc_key', newKey } as const;
      const nonce = await authNonce();
      return gated(async () =>
        device.arm === 'v1'
          ? await account.callTx.rotate_enc_key_with_jubjub(newKey, ...device.authorise(self, call, nonce))
          : await account.callTx.rotate_enc_key_with_k256(newKey, ...device.authorise(self, call, nonce)),
      );
    },

    addDevice: async (newPk: Point) => {
      const call = { circuit: 'add_device', newPk } as const;
      const nonce = await authNonce();
      return gated(async () =>
        device.arm === 'v1'
          ? await account.callTx.add_device_with_jubjub(toJubjubPoint(newPk), ...device.authorise(self, call, nonce))
          : await account.callTx.add_device_with_k256(toJubjubPoint(newPk), ...device.authorise(self, call, nonce)),
      );
    },

    // MIP-0013: a device's entry removed, by any other device on the account.
    removeDevice: async (entry: Bytes32) => {
      const call = { circuit: 'remove_device', entry } as const;
      const nonce = await authNonce();
      return gated(async () =>
        device.arm === 'v1'
          ? await account.callTx.remove_device_with_jubjub(entry, ...device.authorise(self, call, nonce))
          : await account.callTx.remove_device_with_k256(entry, ...device.authorise(self, call, nonce)),
      );
    },

    issueGrant: async (grantId: Bytes32, scope: GrantScope) => {
      const nonce = await authNonce();
      const args = issueArguments(grantId, scope);
      return gated(async () =>
        device.arm === 'v1'
          ? await account.callTx.issue_grant_with_jubjub(...args, ...device.authorise(self, issueCall(grantId, scope), nonce))
          : await account.callTx.issue_grant_with_k256(...args, ...device.authorise(self, issueCall(grantId, scope), nonce)),
      );
    },

    revokeGrant: async (grantId: Bytes32) => {
      const call = { circuit: 'revoke_grant', grantId } as const;
      const nonce = await authNonce();
      return gated(async () =>
        device.arm === 'v1'
          ? await account.callTx.revoke_grant_with_jubjub(grantId, ...device.authorise(self, call, nonce))
          : await account.callTx.revoke_grant_with_k256(grantId, ...device.authorise(self, call, nonce)),
      );
    },

    revokeAllGrants: async () => {
      const call = { circuit: 'revoke_all_grants' } as const;
      const nonce = await authNonce();
      return gated(async () =>
        device.arm === 'v1'
          ? await account.callTx.revoke_all_grants_with_jubjub(...device.authorise(self, call, nonce))
          : await account.callTx.revoke_all_grants_with_k256(...device.authorise(self, call, nonce)),
      );
    },
  };
};
