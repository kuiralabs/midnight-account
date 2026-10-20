// Reads one of Passport's vectors into the recipe's own types and builds its
// preimage. Parsing is strict: a missing or mistyped argument throws, so a
// vector can never pass by being read as zero.

import {
  ARMS,
  CHANGE_ENTRY_BYTES,
  GRANT_OPERATIONS,
  LIFECYCLE_CIRCUITS,
  type Arm,
  assertEnvelope,
  assertRecipientKind,
  type Bytes32,
  type Envelope,
  type GrantCall,
  type GrantKey,
  type GrantObject,
  type GrantOperation,
  type GrantRecord,
  type GrantScope,
  type LifecycleCall,
  type LifecycleCircuit,
  type Point,
  type Signer,
  envelopeMessage,
  fromHex,
  grantAuthTag,
  grantChallengePreimage,
  grantIdPreimage,
  deviceAuthTag,
  deviceChallengePreimage,
  objectCommitPreimage,
  pointFromWire,
  rpCommitPreimage,
  scopeDigestPreimage,
  callerCommitPreimage,
  spentCommitPreimage,
} from '../src/index.ts';
import passport from './fixtures/passport-grants-v3.json' with { type: 'json' };

type VectorArg = string | number | boolean | Readonly<Record<string, string>>;
// Optional members are typed `undefined` where the JSON's shapes differ;
// `arg` refuses a missing one.
// An unpinned grant's vector names its caller as null.
type Args = Readonly<Record<string, VectorArg | null | undefined>>;

export type Vector = {
  readonly name: string;
  readonly circuit: string;
  readonly section: string;
  readonly preimage_len: number;
  readonly preimage: string;
  readonly digest: string;
  readonly args: Args;
};

// The fixtures' key of sk = 1 on each arm, in its wire form.
const FIXTURE_KEYS: Readonly<Record<Arm, { readonly x_le: string; readonly y_le: string }>> = {
  k1: passport.fixtures.pk_k1,
  v1: passport.fixtures.pk_v1,
};

export const fixtureKeyHex = (arm: Arm): string => FIXTURE_KEYS[arm].x_le + FIXTURE_KEYS[arm].y_le;

const arg = (args: Args, key: string): VectorArg => {
  const value = args[key];
  if (value === undefined || value === null) throw new Error(`vector has no argument ${key}`);
  return value;
};

const text = (args: Args, key: string): string => {
  const value = arg(args, key);
  if (typeof value !== 'string') throw new Error(`argument ${key} is not a string`);
  return value;
};

const hex = (args: Args, key: string, length = 32): Uint8Array => fromHex(text(args, key), length);

// Integers arrive as JSON numbers when small and decimal strings otherwise.
const int = (args: Args, key: string): bigint => {
  const value = arg(args, key);
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  throw new Error(`argument ${key} is not an integer`);
};

const smallInt = (args: Args, key: string): number => Number(int(args, key));

const bool = (args: Args, key: string): boolean => {
  const value = arg(args, key);
  if (typeof value !== 'boolean') throw new Error(`argument ${key} is not a Boolean`);
  return value;
};

const record = (args: Args, key: string): Args => {
  const value = arg(args, key);
  if (typeof value !== 'object') throw new Error(`argument ${key} is not an object`);
  return value;
};

const envelopeOf = (args: Args): Envelope => assertEnvelope(smallInt(args, 'envelope'));

// The circuit-name suffix of each arm in Passport's compiled roster.
const ARM_SUFFIX: Readonly<Record<Arm, string>> = { k1: 'k256', v1: 'jubjub' };

const point = (arm: Arm, args: Args, prefix: string): Point => pointFromWire(arm, text(args, `${prefix}_x`) + text(args, `${prefix}_y`));

const grantKeyOf = (arm: Arm, args: Args): GrantKey =>
  arm === 'k1' ? { arm, pk: point(arm, args, 'pk'), envelope: envelopeOf(args) } : { arm, pk: point(arm, args, 'pk') };

type V1Signer = Extract<Signer, { readonly arm: 'v1' }>;

const v1SignerOf = (args: Args): V1Signer => ({
  arm: 'v1',
  pk: point('v1', args, 'pk'),
  sigR: point('v1', args, 'sig_r'),
  grindNonce: int(args, 'grind_nonce'),
});

const signerOf = (arm: Arm, args: Args): Signer => (arm === 'k1' ? { arm, pk: point(arm, args, 'pk') } : v1SignerOf(args));

const objectOf = (args: Args): GrantObject => ({
  color: hex(args, 'color'),
  recipientKind: assertRecipientKind(smallInt(args, 'recipient_kind')),
  recipient: hex(args, 'recipient'),
  maxCoinValue: int(args, 'max_coin_value'),
});

const grantCallOf = (operation: GrantOperation, args: Args): GrantCall => {
  if (operation === 'withdraw_unshielded') {
    return { operation, color: hex(args, 'color'), amount: int(args, 'amount'), recipient: hex(args, 'recipient') };
  }
  const coin = record(args, 'coin');
  return {
    operation,
    recipient: hex(args, 'recipient'),
    color: hex(args, 'color'),
    amount: int(args, 'amount'),
    changeEntry: hex(args, 'change_entry', CHANGE_ENTRY_BYTES),
    encPk: hex(args, 'enc_pk'),
    coin: { nonce: hex(coin, 'nonce'), color: hex(coin, 'color'), value: int(coin, 'value'), mtIndex: int(coin, 'mt_index') },
  };
};

const lifecycleCallOf = (circuit: LifecycleCircuit, args: Args): LifecycleCall => {
  switch (circuit) {
    case 'issue_grant':
      return { circuit, grantId: hex(args, 'grant_id'), scopeDigest: hex(args, 'scope_digest') };
    case 'revoke_grant':
      return { circuit, grantId: hex(args, 'grant_id') };
    case 'revoke_all_grants':
      return { circuit };
  }
};

// Every per-arm circuit of the roster, found by its compiled name. Matching
// names against this list, rather than parsing them, maps a string onto the
// recipe's unions without a cast.
type ArmCircuit =
  | { readonly kind: 'grant_id'; readonly arm: Arm }
  | { readonly kind: 'grant'; readonly arm: Arm; readonly operation: GrantOperation }
  | { readonly kind: 'lifecycle'; readonly arm: Arm; readonly circuit: LifecycleCircuit };

type ChallengeCircuit = Exclude<ArmCircuit, { readonly kind: 'grant_id' }>;

const ARM_CIRCUITS: readonly ArmCircuit[] = ARMS.flatMap((arm): ArmCircuit[] => [
  { kind: 'grant_id', arm },
  ...GRANT_OPERATIONS.map((operation): ArmCircuit => ({ kind: 'grant', arm, operation })),
  ...LIFECYCLE_CIRCUITS.map((circuit): ArmCircuit => ({ kind: 'lifecycle', arm, circuit })),
]);

const circuitName = (armCircuit: ArmCircuit): string => {
  const suffix = ARM_SUFFIX[armCircuit.arm];
  switch (armCircuit.kind) {
    case 'grant_id':
      return `derive_grant_id_with_${suffix}`;
    case 'grant':
      return `challenge_${armCircuit.operation}_with_grant_${suffix}`;
    case 'lifecycle':
      return `challenge_${armCircuit.circuit}_with_${suffix}`;
  }
};

const armCircuitOf = (circuit: string): ArmCircuit | undefined => ARM_CIRCUITS.find((armCircuit) => circuitName(armCircuit) === circuit);

const challengeCircuitOf = (circuit: string): ChallengeCircuit => {
  const armCircuit = armCircuitOf(circuit);
  if (armCircuit === undefined || armCircuit.kind === 'grant_id') throw new Error(`circuit ${circuit} is not a challenge`);
  return armCircuit;
};

// One vector, read into the recipe's own types. Both the recipes and the
// compiled contract are evaluated from this, so they are fed the same values.
export type ParsedVector =
  | { readonly kind: 'grant_id'; readonly self: Bytes32; readonly key: GrantKey; readonly originHash: Bytes32; readonly slot: number }
  | { readonly kind: 'object_commit'; readonly salt: Bytes32; readonly object: GrantObject }
  | { readonly kind: 'spent_commit'; readonly salt: Bytes32; readonly spent: bigint }
  | { readonly kind: 'rp_commit'; readonly salt: Bytes32; readonly rpIdHash: Bytes32 }
  | { readonly kind: 'scope_digest'; readonly scope: GrantScope }
  | { readonly kind: 'caller_commit'; readonly salt: Bytes32; readonly caller: Bytes32 }
  | { readonly kind: 'envelope_digest'; readonly envelope: Envelope; readonly h: Bytes32 }
  | { readonly kind: 'grant_challenge'; readonly self: Bytes32; readonly signer: Signer; readonly grant: GrantRecord; readonly call: GrantCall }
  | { readonly kind: 'device_challenge'; readonly self: Bytes32; readonly signer: Signer; readonly call: LifecycleCall; readonly authNonce: bigint };

type Challenge = Extract<ParsedVector, { readonly kind: 'grant_challenge' | 'device_challenge' }>;

const parseChallenge = (challenge: ChallengeCircuit, args: Args): Challenge => {
  const self = hex(args, 'self');
  const signer = signerOf(challenge.arm, args);
  if (challenge.kind === 'grant') {
    const grant = { grantId: hex(args, 'grant_id'), issuedAt: int(args, 'issued_at'), nonce: int(args, 'nonce') };
    return { kind: 'grant_challenge', self, signer, grant, call: grantCallOf(challenge.operation, args) };
  }
  return { kind: 'device_challenge', self, signer, call: lifecycleCallOf(challenge.circuit, args), authNonce: int(args, 'auth_nonce') };
};

export const parseVector = ({ circuit, args }: Pick<Vector, 'circuit' | 'args'>): ParsedVector => {
  switch (circuit) {
    case 'derive_grant_object_commit':
      return { kind: 'object_commit', salt: hex(args, 'scope_salt'), object: objectOf(args) };
    case 'derive_grant_spent_commit':
      return { kind: 'spent_commit', salt: hex(args, 'scope_salt'), spent: int(args, 'spent') };
    case 'derive_grant_rp_commit':
      return { kind: 'rp_commit', salt: hex(args, 'scope_salt'), rpIdHash: hex(args, 'rp_id_hash') };
    case 'derive_grant_scope_digest':
      return {
        kind: 'scope_digest',
        scope: {
          salt: hex(args, 'scope_salt'),
          withdrawUnshielded: bool(args, 'op_withdraw_unshielded'),
          withdrawShielded: bool(args, 'op_withdraw_shielded'),
          withdrawShieldedToContract: bool(args, 'op_withdraw_shielded_to_contract'),
          read: bool(args, 'read'),
          object: objectOf(args),
          perCallCap: int(args, 'per_call_cap'),
          cap: int(args, 'cap'),
          expiresAt: int(args, 'expires_at'),
          rpIdHash: hex(args, 'rp_id_hash'),
          readPkHash: hex(args, 'read_pk_hash'),
          windowLen: int(args, 'window_len'),
          windowCap: int(args, 'window_cap'),
          // An unpinned grant's vector names its caller as null.
          ...(args.caller === null || args.caller === undefined ? {} : { caller: hex(args, 'caller') }),
        },
      };
    case 'derive_grant_caller_commit':
      return { kind: 'caller_commit', salt: hex(args, 'scope_salt'), caller: hex(args, 'caller') };
    case 'envelope_digest':
      return { kind: 'envelope_digest', envelope: envelopeOf(args), h: hex(args, 'challenge') };
  }
  const armCircuit = armCircuitOf(circuit);
  if (armCircuit === undefined) throw new Error(`no recipe for circuit ${circuit}`);
  if (armCircuit.kind === 'grant_id') {
    return { kind: 'grant_id', self: hex(args, 'self'), key: grantKeyOf(armCircuit.arm, args), originHash: hex(args, 'origin_hash'), slot: smallInt(args, 'slot') };
  }
  return parseChallenge(armCircuit, args);
};

// The preimage the text's recipe gives for a parsed vector.
export const recipePreimage = (parsed: ParsedVector): Uint8Array => {
  switch (parsed.kind) {
    case 'grant_id':
      return grantIdPreimage(parsed.self, parsed.key, parsed.originHash, parsed.slot);
    case 'object_commit':
      return objectCommitPreimage(parsed.salt, parsed.object);
    case 'spent_commit':
      return spentCommitPreimage(parsed.salt, parsed.spent);
    case 'rp_commit':
      return rpCommitPreimage(parsed.salt, parsed.rpIdHash);
    case 'scope_digest':
      return scopeDigestPreimage(parsed.scope);
    case 'caller_commit':
      return callerCommitPreimage(parsed.salt, parsed.caller);
    case 'envelope_digest':
      return envelopeMessage(parsed.envelope, parsed.h);
    case 'grant_challenge':
      return grantChallengePreimage(parsed.self, parsed.signer, parsed.grant, parsed.call);
    case 'device_challenge':
      return deviceChallengePreimage(parsed.self, parsed.signer, parsed.call, parsed.authNonce);
  }
};

export const preimageFor = (vector: Vector): Uint8Array => recipePreimage(parseVector(vector));

// The domain tag the text's naming rule gives for a challenge circuit.
export const dstTagFor = ({ circuit }: Vector): string => {
  const challenge = challengeCircuitOf(circuit);
  return challenge.kind === 'grant' ? grantAuthTag(challenge.arm, challenge.operation) : deviceAuthTag(challenge.arm, challenge.circuit);
};

// Passport's pinned signatures. The JSON holds both shapes in one array, so
// each is read by the fields its arm must have.

const armed = (signature: Args, arm: Arm): Args => {
  if (arg(signature, 'arm') !== arm) throw new Error(`signature ${String(signature.name)} is not on the ${arm} arm`);
  return signature;
};

export type K1SignatureCase = {
  readonly envelope: Envelope;
  readonly challenge: Uint8Array;
  readonly signedDigest: string;
  readonly sigLe: string;
  readonly sHigh: bigint;
};

export const k1SignatureCase = (signature: Args): K1SignatureCase => {
  const k1 = armed(signature, 'k1');
  return {
    envelope: envelopeOf(k1),
    challenge: hex(k1, 'challenge'),
    signedDigest: text(k1, 'signed_digest'),
    sigLe: text(k1, 'sig_le'),
    sHigh: int(k1, 's_high'),
  };
};

export type JubjubSignatureCase = {
  readonly challenge: Uint8Array;
  readonly sk: bigint;
  readonly nonceScalar: bigint;
  readonly sigLe: string;
  readonly signer: V1Signer;
  // The signed challenge's preimage, rebuilt from its own arguments with the
  // signer's grinding nonce replaced.
  readonly challengeAt: (grindNonce: bigint) => Uint8Array;
};

export const jubjubSignatureCase = (signature: Args): JubjubSignatureCase => {
  const v1 = armed(signature, 'v1');
  const signs = parseVector({ circuit: text(v1, 'circuit'), args: record(v1, 'args') });
  if (signs.kind !== 'grant_challenge' && signs.kind !== 'device_challenge') throw new Error('the signature does not sign a challenge');
  const { signer } = signs;
  if (signer.arm !== 'v1') throw new Error('signature circuit is not on the v1 arm');
  if (signer.grindNonce !== int(v1, 'grind_nonce')) throw new Error('signature and its arguments disagree on grind_nonce');
  return {
    challenge: hex(v1, 'challenge'),
    sk: int(v1, 'sk'),
    nonceScalar: int(v1, 'nonce_scalar'),
    sigLe: text(v1, 'sig_le'),
    signer,
    challengeAt: (grindNonce) => recipePreimage({ ...signs, signer: { ...signer, grindNonce } }),
  };
};
