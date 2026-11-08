// The account's ledger read from a contract state as the chain serves it: a
// ledger-v9 ContractState, which is what contractStateAt gives under either
// midnight-js line. The compiled contract reads compact-runtime's own state
// classes, a separate copy from ledger-v9's, so handing it ledger-v9's state
// as it is fails with "expected instance of ChargedState".

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createConstructorContext } from '@midnight-ntwrk/compact-runtime';
import { ContractState } from '@midnightntwrk/ledger-v9';
import { accountEncryptionKeyPair, randomBytes } from '@kuiralabs/midnight-account';
import { EMPTY_PRIVATE_STATE } from '../src/account.ts';
import { accountLedgerOf, compiledContract } from '../src/build.ts';

// A coin public key for the constructor: the account's constructor reads none.
const COIN_PUBLIC_KEY = '00'.repeat(32);

describe("the account's ledger in a state the chain serves", () => {
  it('reads the fields the constructor wrote', async () => {
    const boot = randomBytes(32);
    const encryption = accountEncryptionKeyPair();
    const contract = new compiledContract.Contract({ held_coin: () => { throw new Error('the constructor holds no coin'); } });
    const constructed = await contract.initialState(createConstructorContext(EMPTY_PRIVATE_STATE, COIN_PUBLIC_KEY), boot, encryption.public);
    const served = ContractState.deserialize(constructed.currentContractState.serialize());

    assert.deepEqual(accountLedgerOf(served).enc_key, encryption.public);
  });
});
