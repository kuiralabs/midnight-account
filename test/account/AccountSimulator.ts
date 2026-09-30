// The compiled account (contract/Account.compact, toolchain 0.34.0) run in
// OpenZeppelin's compact-simulator 0.4.1 on runtime 0.19.0, with a client that
// signs every device call from the TypeScript recipes in src/grants, never
// from the contract's own pure circuits. A call that succeeds is therefore
// also evidence that the two agree byte for byte.

import { randomBytes } from 'node:crypto';
import {
  type JubjubPoint,
  type Secp256k1Point,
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
  type K1Signature,
  type Point,
  bootCommitmentPreimage,
  deviceChallengePreimage,
  deviceEntryPreimage,
  fromHex,
  hexOf,
  k1PublicKey,
  k1SecretKey,
  pointElement,
  sha256,
  signK1Digest,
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

// A device key and the use counter its holder tracks (MIP-0013 section 6:
// the counter is not readable state).
export class JubjubDevice {
  readonly arm = 'v1';
  readonly sk: bigint;
  readonly pk: Point;
  useCounter = 0n;

  constructor(sk: bigint = v1SecretKey()) {
    this.sk = sk;
    this.pk = v1PublicKey(sk);
  }
}

export class K256Device {
  readonly arm = 'k1';
  readonly sk: Uint8Array;
  readonly pk: Point;
  useCounter = 0n;

  constructor(sk: Uint8Array = k1SecretKey()) {
    this.sk = sk;
    this.pk = k1PublicKey(sk);
  }
}

export type Device = JubjubDevice | K256Device;

export const toRuntimeSecp256k1 = (point: Point): Secp256k1Point => ({ x: point.x, y: point.y, identity: false });

// The device-gated call as the circuit takes it: its own arguments, then the
// authorising material, MIP-0013 section 4 for v1 and the schemes draft 4.2
// for k1.
export type V1Authorisation = readonly [pk: JubjubPoint, useCounter: bigint, sigR: JubjubPoint, sigS: bigint, grindNonce: bigint];
export type K1Authorisation = readonly [pk: Secp256k1Point, useCounter: bigint, sig: K1Signature];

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
    const boot = this.bootDevice;
    if (boot.arm === 'v1') {
      await this.circuits.activate_initial_device_with_jubjub(toRuntimePoint(boot.pk), this.bootSalt);
    } else {
      const [x, y] = [pointElement(boot.pk).subarray(0, 32), pointElement(boot.pk).subarray(32)];
      await this.circuits.activate_initial_device_with_k256(x, y, this.bootSalt);
    }
  }

  deviceEntry(device: Device, useCounter = device.useCounter, epoch?: bigint): Promise<Bytes32> {
    return this.state().then((s) => sha256(deviceEntryPreimage(this.self, device.arm, device.pk, epoch ?? s.device_epoch, useCounter)));
  }

  // Signs `call` for `device` at the account's current `auth_nonce`, as a
  // device would, without advancing its counter: Schnorr over the ground
  // challenge on v1 (MIP-0013 section 5.3), ECDSA with the challenge as the
  // digest on k1 (schemes draft 2.2).
  async authorise(device: JubjubDevice, call: DeviceCall): Promise<V1Authorisation> {
    const { auth_nonce } = await this.state();
    const signature = signV1(device.sk, (sigR, grindNonce) =>
      deviceChallengePreimage(this.self, { arm: 'v1', pk: device.pk, sigR, grindNonce }, call, auth_nonce),
    );
    return [toRuntimePoint(device.pk), device.useCounter, toRuntimePoint(signature.sigR), signature.s, signature.grindNonce];
  }

  async authoriseK1(device: K256Device, call: DeviceCall): Promise<K1Authorisation> {
    const { auth_nonce } = await this.state();
    const h = sha256(deviceChallengePreimage(this.self, { arm: 'k1', pk: device.pk }, call, auth_nonce));
    return [toRuntimeSecp256k1(device.pk), device.useCounter, signK1Digest(device.sk, h)];
  }

  // Runs a gated circuit under `device` and advances the device's counter
  // only when the call succeeds.
  async asDevice<T>(device: JubjubDevice, call: DeviceCall, run: (auth: V1Authorisation) => Promise<T>): Promise<T> {
    return this.counted(device, await run(await this.authorise(device, call)));
  }

  async asK1Device<T>(device: K256Device, call: DeviceCall, run: (auth: K1Authorisation) => Promise<T>): Promise<T> {
    return this.counted(device, await run(await this.authoriseK1(device, call)));
  }

  private counted<T>(device: Device, result: T): T {
    device.useCounter += 1n;
    return result;
  }

  async holdCoin(coin: HeldCoin): Promise<void> {
    await this.sim.updatePrivateState((prev) => ({ coins: { ...prev.coins, [hexOf(coin.color)]: toRuntimeCoin(coin) } }));
  }
}
