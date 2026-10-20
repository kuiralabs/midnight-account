// The compiled account (contract/Account.compact, toolchain 0.35.0) run in
// process on compact-runtime 0.20.0 (runner.ts), with a client that
// signs every device call from the TypeScript recipes in src/, never from the
// contract's own pure circuits. A call that succeeds is therefore also
// evidence that the two agree byte for byte.

import { randomBytes } from 'node:crypto';
import type { PublicAddress, WitnessContext } from '@midnight-ntwrk/compact-runtime';
import {
  type Bytes32,
  type DeviceCall,
  type GrantCall,
  type GrantRecord,
  type GrantScope,
  type HeldCoin,
  type Issued,
  bootCommitmentPreimage,
  deviceEntryPreimage,
  fromHex,
  hexOf,
  issueArguments,
  issueCall,
  pointCoordinates,
  sha256,
} from '../../src/index.ts';
import { Contract, type Ledger, ledger } from '../../contract/managed/Account/contract/index.js';
import { type Device, JubjubDevice } from './devices.ts';
import { AGENT_CLIENT_ID } from './fixtures.ts';
import { type RuntimeCoin, toRuntimeCoin, toRuntimePoint } from './runtime.ts';
import { type CircuitsOf, ContractRunner } from './runner.ts';

// The wallet-local coin store of MIP-0012 section 6.5, keyed by color.
export type AccountPrivateState = { readonly coins: Readonly<Record<string, RuntimeCoin>> };

const witnesses = () => ({
  held_coin: ({ privateState }: WitnessContext<Ledger, AccountPrivateState>, color: Uint8Array): [AccountPrivateState, RuntimeCoin] => {
    const coin = privateState.coins[hexOf(color)];
    if (coin === undefined) throw new Error(`no held coin of color ${hexOf(color)}`);
    return [privateState, coin];
  },
});

type Witnesses = ReturnType<typeof witnesses>;

type AccountContract = Contract<AccountPrivateState, Witnesses>;
type SimulatorInstance = ContractRunner<AccountPrivateState, Ledger, AccountContract['impureCircuits']>;
export type Circuits = CircuitsOf<AccountContract['impureCircuits']>;

// Deploys the account with `boot` and `encKey` at `contractAddress`, its kernel at `time`.
const runAccount = (boot: Bytes32, encKey: Bytes32, options: { contractAddress: string; time: number }): Promise<SimulatorInstance> =>
  ContractRunner.create(new Contract<AccountPrivateState, Witnesses>(witnesses()), { coins: {} }, [boot, encKey], (state) => ledger(state as never), options);

// A v1 authorisation that does not match its call recomputes a challenge the
// signer never ground. About 55 per cent of such challenges lie at or above
// the field modulus and fail the `h as Field` cast; the rest reach the
// Schnorr equation. The grants draft section 6.4 says a conformance suite MUST
// admit either refusal on this arm, so every such row matches both.
export const V1_MISMATCH = /invalid signature|exceeds maximum value \d+ of Field type/;

export type DeployOptions = {
  readonly encKey?: Bytes32;
  // Block time the kernel observes, in seconds since the UNIX epoch.
  readonly time?: number;
};

// Anything that signs grant calls for its own arm.
type GrantSigning<A> = {
  spent: bigint;
  issued: Issued | undefined;
  grantId(self: Bytes32): Bytes32;
  authorise(self: Bytes32, record: GrantRecord, call: GrantCall): A;
};

// Anything that signs device calls for its own arm.
type Signing<A> = { useCounter: bigint; authorise(self: Bytes32, call: DeviceCall, authNonce: bigint): A };

// An account, typed by the device it was born on.
export class Account<Boot extends Device = JubjubDevice> {
  readonly sim: SimulatorInstance;
  readonly self: Bytes32;
  readonly bootDevice: Boot;
  readonly bootSalt: Bytes32;

  private constructor(sim: SimulatorInstance, bootDevice: Boot, bootSalt: Bytes32) {
    this.sim = sim;
    this.self = fromHex(sim.contractAddress, 32);
    this.bootDevice = bootDevice;
    this.bootSalt = bootSalt;
  }

  // MIP-0013 section 3: deployed dormant under a boot commitment to one key,
  // on the arm the account is born on.
  static deploy(options?: DeployOptions): Promise<Account<JubjubDevice>> {
    return Account.bornOn(new JubjubDevice(), options);
  }

  static async bornOn<B extends Device>(bootDevice: B, { encKey = new Uint8Array(randomBytes(32)), time = 0 }: DeployOptions = {}): Promise<Account<B>> {
    const salt = new Uint8Array(randomBytes(32));
    const boot = sha256(bootCommitmentPreimage(bootDevice, salt));
    // Every account at its own address, as on a chain; the dry simulator's
    // default gives every contract the same one.
    const address = hexOf(new Uint8Array(randomBytes(32)));
    return new Account(await runAccount(boot, encKey, { contractAddress: address, time }), bootDevice, salt);
  }

  // Deployed and activated, the common starting point.
  static async active(options?: DeployOptions): Promise<Account<JubjubDevice>> {
    const account = await Account.deploy(options);
    await account.activate();
    return account;
  }

  get circuits(): Circuits {
    return this.sim.circuits.impure;
  }

  state(): Promise<Ledger> {
    return this.sim.getPublicState();
  }

  async activate(): Promise<void> {
    const boot = this.bootDevice;
    if (boot.arm === 'v1') {
      await this.circuits.activate_initial_device_with_jubjub(toRuntimePoint(boot.pk), this.bootSalt);
    } else {
      await this.circuits.activate_initial_device_with_k256(...pointCoordinates(boot.pk), BigInt(boot.envelope), this.bootSalt);
    }
  }

  deviceEntry(device: Device, useCounter = device.useCounter, epoch?: bigint): Promise<Bytes32> {
    return this.state().then((s) => sha256(deviceEntryPreimage(this.self, device, epoch ?? s.device_epoch, useCounter)));
  }

  // Signs `call` for `device` at the account's current `auth_nonce`, without
  // advancing the device's counter.
  async authorise<A>(device: Signing<A>, call: DeviceCall): Promise<A> {
    const { auth_nonce } = await this.state();
    return device.authorise(this.self, call, auth_nonce);
  }

  // Runs a gated circuit under `device` and advances the device's counter
  // only when the call succeeds.
  async asDevice<A, T>(device: Signing<A>, call: DeviceCall, run: (auth: A) => Promise<T>): Promise<T> {
    const result = await run(await this.authorise(device, call));
    device.useCounter += 1n;
    return result;
  }

  // The owner's boot device issues `scope` to `grantee` at `clientId` and
  // `slot`; the grantee is handed the scope and salt (section 9.6).
  async issueTo<A>(grantee: GrantSigning<A>, scope: GrantScope, clientId: string = AGENT_CLIENT_ID, slot = 0): Promise<Bytes32> {
    grantee.issued = { clientId, slot, scope };
    grantee.spent = 0n;
    const id = grantee.grantId(this.self);
    const boot: Device = this.bootDevice;
    if (boot.arm === 'v1') {
      await this.asDevice(boot, issueCall(id, scope), (auth) => this.circuits.issue_grant_with_jubjub(...issueArguments(id, scope), ...auth));
    } else {
      await this.asDevice(boot, issueCall(id, scope), (auth) => this.circuits.issue_grant_with_k256(...issueArguments(id, scope), ...auth));
    }
    return id;
  }

  // The record fields a grantee reads before signing (section 6.4, step 1);
  // an absent record reads as a fresh one, so a call over it can be built
  // and refused.
  async grantRecord(grantId: Bytes32): Promise<GrantRecord> {
    const { grants } = await this.state();
    if (!grants.member(grantId)) return { grantId, issuedAt: 0n, nonce: 0n };
    const record = grants.lookup(grantId);
    return { grantId, issuedAt: record.issued_at, nonce: record.nonce };
  }

  async authoriseGrant<A>(grantee: GrantSigning<A>, call: GrantCall): Promise<A> {
    return grantee.authorise(this.self, await this.grantRecord(grantee.grantId(this.self)), call);
  }

  // Runs a grant twin as `grantee`; the grantee's running spend advances only
  // when the call succeeds.
  async asGrantee<A, T>(grantee: GrantSigning<A>, call: GrantCall, run: (auth: A) => Promise<T>): Promise<T> {
    const result = await run(await this.authoriseGrant(grantee, call));
    grantee.spent += call.amount;
    return result;
  }

  // Runs `call` as the ledger runs a call from `caller`, which
  // `kernel.caller()` names (grants draft section 6.2.1).
  calledBy<T>(caller: PublicAddress, call: () => Promise<T>): Promise<T> {
    return this.sim.calledBy(caller, call);
  }

  async holdCoin(coin: HeldCoin): Promise<void> {
    await this.sim.updatePrivateState((prev) => ({ coins: { ...prev.coins, [hexOf(coin.color)]: toRuntimeCoin(coin) } }));
  }
}
