// The compiled account (contract/Account.compact, toolchain 0.34.0) run in
// OpenZeppelin's compact-simulator 0.4.1 on runtime 0.19.0, with a client that
// signs every device call from the TypeScript recipes in src/grants, never
// from the contract's own pure circuits. A call that succeeds is therefore
// also evidence that the two agree byte for byte.

import { randomBytes } from 'node:crypto';
import {
  type JubjubPoint,
  type WitnessContext,
  constructJubjubPoint,
  jubjubPointX,
  jubjubPointY,
} from '@midnight-ntwrk/compact-runtime';
import { createSimulator } from '@openzeppelin/compact-simulator';
import {
  type Bytes32,
  type DeviceCall,
  type HeldCoin,
  type Point,
  bootCommitmentPreimage,
  deviceChallengePreimage,
  deviceEntryPreimage,
  fromHex,
  hexOf,
  sha256,
  signV1,
  v1PublicKey,
  v1SecretKey,
} from '../../src/grants/index.ts';
import { Contract, type Ledger, ledger, pureCircuits } from '../../contract/managed/Account/contract/index.js';

type RuntimeCoin = { nonce: Uint8Array; color: Uint8Array; value: bigint; mt_index: bigint };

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

export const toRuntimePoint = (point: Point): JubjubPoint => constructJubjubPoint(point.x, point.y);
export const fromRuntimePoint = (point: JubjubPoint): Point => ({ x: jubjubPointX(point), y: jubjubPointY(point) });
export const toRuntimeCoin = (coin: HeldCoin): RuntimeCoin => ({ nonce: coin.nonce, color: coin.color, value: coin.value, mt_index: coin.mtIndex });

// A v1 authorisation that does not match its call recomputes a challenge the
// signer never ground. About 55 per cent of such challenges lie at or above
// the field modulus and fail the `h as Field` cast; the rest reach the
// Schnorr equation. The grants draft section 6.4 says a conformance suite MUST
// admit either refusal on this arm, so every such row matches both.
export const V1_MISMATCH = /invalid signature|exceeds maximum value \d+ of Field type/;

// A JubJub device key and the use counter its holder tracks (MIP-0013 section
// 6: the counter is not readable state).
export class JubjubDevice {
  readonly sk: bigint;
  readonly pk: Point;
  useCounter = 0n;

  constructor(sk: bigint = v1SecretKey()) {
    this.sk = sk;
    this.pk = v1PublicKey(sk);
  }
}

// The device-gated call as the circuit takes it: its own arguments, then the
// authorising material of MIP-0013 section 4.
export type V1Authorisation = readonly [pk: JubjubPoint, useCounter: bigint, sigR: JubjubPoint, sigS: bigint, grindNonce: bigint];

export class Account {
  readonly sim: SimulatorInstance;
  readonly self: Bytes32;
  readonly bootDevice: JubjubDevice;
  readonly bootSalt: Bytes32;

  private constructor(sim: SimulatorInstance, bootDevice: JubjubDevice, bootSalt: Bytes32) {
    this.sim = sim;
    this.self = fromHex(sim.contractAddress, 32);
    this.bootDevice = bootDevice;
    this.bootSalt = bootSalt;
  }

  // MIP-0013 section 3: deployed dormant under a boot commitment to one key.
  static async deploy(encKey: Bytes32 = new Uint8Array(randomBytes(32)), bootDevice = new JubjubDevice()): Promise<Account> {
    const salt = new Uint8Array(randomBytes(32));
    const boot = sha256(bootCommitmentPreimage('v1', salt, bootDevice.pk));
    return new Account(await Simulator.create([boot, encKey]), bootDevice, salt);
  }

  get circuits(): Circuits {
    return this.sim.circuits.impure;
  }

  get pure(): typeof pureCircuits {
    return pureCircuits;
  }

  state(): Promise<Ledger> {
    return this.sim.getPublicState();
  }

  async activate(): Promise<void> {
    await this.circuits.activate_initial_device_with_jubjub(toRuntimePoint(this.bootDevice.pk), this.bootSalt);
  }

  deviceEntry(device: JubjubDevice, useCounter = device.useCounter, epoch?: bigint): Promise<Bytes32> {
    return this.state().then((s) => sha256(deviceEntryPreimage(this.self, 'v1', device.pk, epoch ?? s.device_epoch, useCounter)));
  }

  // Signs `call` for `device` at the account's current `auth_nonce`, as a
  // device would (MIP-0013 section 5.3), without advancing its counter.
  async authorise(device: JubjubDevice, call: DeviceCall): Promise<V1Authorisation> {
    const { auth_nonce } = await this.state();
    const signature = signV1(device.sk, (sigR, grindNonce) =>
      deviceChallengePreimage(this.self, { arm: 'v1', pk: device.pk, sigR, grindNonce }, call, auth_nonce),
    );
    return [toRuntimePoint(device.pk), device.useCounter, toRuntimePoint(signature.sigR), signature.s, signature.grindNonce];
  }

  // Runs a gated circuit under `device` and advances the device's counter
  // only when the call succeeds.
  async asDevice<T>(device: JubjubDevice, call: DeviceCall, run: (auth: V1Authorisation) => Promise<T>): Promise<T> {
    const result = await run(await this.authorise(device, call));
    device.useCounter += 1n;
    return result;
  }

  async holdCoin(coin: HeldCoin): Promise<void> {
    await this.sim.updatePrivateState((prev) => ({ coins: { ...prev.coins, [hexOf(coin.color)]: toRuntimeCoin(coin) } }));
  }
}
