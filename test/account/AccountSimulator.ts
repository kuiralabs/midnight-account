// The compiled account (contract/Account.compact, toolchain 0.34.0) run in
// OpenZeppelin's compact-simulator 0.4.1 on runtime 0.19.0, with a client that
// signs every device call from the TypeScript recipes in src/, never from the
// contract's own pure circuits. A call that succeeds is therefore also
// evidence that the two agree byte for byte.

import { randomBytes } from 'node:crypto';
import type { WitnessContext } from '@midnight-ntwrk/compact-runtime';
import { createSimulator } from '@openzeppelin/compact-simulator';
import {
  type Bytes32,
  type DeviceCall,
  type HeldCoin,
  bootCommitmentPreimage,
  deviceEntryPreimage,
  fromHex,
  hexOf,
  pointCoordinates,
  sha256,
} from '../../src/index.ts';
import { Contract, type Ledger, ledger } from '../../contract/managed/Account/contract/index.js';
import { type Device, JubjubDevice } from './devices.ts';
import { type RuntimeCoin, toRuntimeCoin, toRuntimePoint } from './runtime.ts';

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

const Simulator = createSimulator<AccountPrivateState, Ledger, Witnesses, Contract<AccountPrivateState, Witnesses>, readonly [Bytes32, Bytes32]>({
  contractFactory: (w) => new Contract<AccountPrivateState, Witnesses>(w),
  defaultPrivateState: () => ({ coins: {} }),
  contractArgs: (boot, encKey) => [boot, encKey],
  ledgerExtractor: (state) => ledger(state),
  witnessesFactory: witnesses,
});

type SimulatorInstance = Awaited<ReturnType<typeof Simulator.create>>;
export type Circuits = SimulatorInstance['circuits']['impure'];

// A v1 authorisation that does not match its call recomputes a challenge the
// signer never ground. About 55 per cent of such challenges lie at or above
// the field modulus and fail the `h as Field` cast; the rest reach the
// Schnorr equation. The grants draft section 6.4 says a conformance suite MUST
// admit either refusal on this arm, so every such row matches both.
export const V1_MISMATCH = /invalid signature|exceeds maximum value \d+ of Field type/;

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
  static deploy(encKey?: Bytes32): Promise<Account<JubjubDevice>> {
    return Account.bornOn(new JubjubDevice(), encKey);
  }

  static async bornOn<B extends Device>(bootDevice: B, encKey: Bytes32 = new Uint8Array(randomBytes(32))): Promise<Account<B>> {
    const salt = new Uint8Array(randomBytes(32));
    const boot = sha256(bootCommitmentPreimage(bootDevice.arm, salt, bootDevice.pk));
    // Every account at its own address, as on a chain; the dry simulator's
    // default gives every contract the same one.
    const address = hexOf(new Uint8Array(randomBytes(32)));
    return new Account(await Simulator.create([boot, encKey], { contractAddress: address }), bootDevice, salt);
  }

  // Deployed and activated, the common starting point.
  static async active(): Promise<Account<JubjubDevice>> {
    const account = await Account.deploy();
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
      await this.circuits.activate_initial_device_with_k256(...pointCoordinates(boot.pk), this.bootSalt);
    }
  }

  deviceEntry(device: Device, useCounter = device.useCounter, epoch?: bigint): Promise<Bytes32> {
    return this.state().then((s) => sha256(deviceEntryPreimage(this.self, device.arm, device.pk, epoch ?? s.device_epoch, useCounter)));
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

  async holdCoin(coin: HeldCoin): Promise<void> {
    await this.sim.updatePrivateState((prev) => ({ coins: { ...prev.coins, [hexOf(coin.color)]: toRuntimeCoin(coin) } }));
  }
}
