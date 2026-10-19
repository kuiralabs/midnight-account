// The owner's command line for the account recorded in the profile
// (app/profile.ts): what the account holds, its grants, and issuing and
// revoking them. It follows midnight-wallet-cli's conventions: arguments
// parsed by hand, `--json` for machine output, and stable exit codes.
//
//   node cli/owner.ts status
//   node cli/owner.ts grants
//   node cli/owner.ts issue <grant request link> [--cap N] [--per-call N] [--max-coin N] [--expires-in SECONDS] [--yes]
//   node cli/owner.ts revoke <grant id | slot>
//   node cli/owner.ts revoke-all
//   node cli/owner.ts revoke-exhausted [<grant id>...] [--yes]
//
// Add `--json` to any command. A request link is untrusted input: `issue`
// shows what it asks for, and signs only with `--yes`.
//
// runOwner is the same command line for a caller with its own session (one
// paid by another wallet) and its own place for the result.

import { randomBytes } from 'node:crypto';
import { type GrantRequest, grantRequestFromLink, hexOf, sealedResponseLink } from '@kuiralabs/midnight-account';
import { DEFAULT_LIMITS } from '../app/limits.ts';
import { type GrantLimits, exhaustedGrants, issueReadGrant, revokeEveryGrant, revokeReadGrant, revokeReadGrants, termsFor } from '../src/issuance.ts';
import { artefactFailureIn } from '../src/artefacts.ts';
import type { Session } from '../src/session.ts';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

const USAGE = `usage: node cli/owner.ts <command> [--json]
  status                                  the account, its device and what it holds
  grants                                  every grant on the account, with the roster's view of it
  issue <grant request link> [--cap N] [--per-call N] [--max-coin N] [--expires-in SECONDS] [--yes]
  revoke <grant id | slot>
  revoke-all
  revoke-exhausted [<grant id>...] [--yes]  revoke the live read grants spent to their cap (those named, or all), with one rotation`;

class UsageError extends Error {}

type Flags = { readonly positional: readonly string[]; readonly options: ReadonlyMap<string, string>; readonly isJson: boolean; readonly isConfirmed: boolean };

const parse = (argv: readonly string[]): Flags => {
  const positional: string[] = [];
  const options = new Map<string, string>();
  let isJson = false;
  let isConfirmed = false;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index] ?? '';
    if (argument === '--json') isJson = true;
    else if (argument === '--yes') isConfirmed = true;
    else if (argument.startsWith('--')) {
      const value = argv[++index];
      if (value === undefined) throw new UsageError(`${argument} needs a value`);
      options.set(argument.slice(2), value);
    } else positional.push(argument);
  }
  return { positional, options, isJson, isConfirmed };
};

const ISSUE_OPTIONS = new Set(['cap', 'per-call', 'max-coin', 'expires-in']);

const amountOption = (flags: Flags, name: string, fallback: bigint): bigint => {
  const value = flags.options.get(name);
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value)) throw new UsageError(`--${name} must be a whole number`);
  return BigInt(value);
};

const limitsFrom = (flags: Flags): GrantLimits => {
  const expiresInSeconds = Number(amountOption(flags, 'expires-in', BigInt(DEFAULT_LIMITS.expiresInSeconds)));
  if (expiresInSeconds <= 0) throw new UsageError('--expires-in must be at least 1 second');
  return {
    color: DEFAULT_LIMITS.color,
    cap: amountOption(flags, 'cap', DEFAULT_LIMITS.cap),
    perCallCap: amountOption(flags, 'per-call', DEFAULT_LIMITS.perCallCap),
    maxCoinValue: amountOption(flags, 'max-coin', DEFAULT_LIMITS.maxCoinValue),
    expiresInSeconds,
  };
};

// Where a command's result goes. Progress (timings, the roster's steps) goes
// apart from it, to the context's progress listener, which the profile prints.
export type Out = (text: string) => void;

// Writes a result: JSON with `--json`, else one line per entry.
const report = (out: Out, flags: Flags, result: Readonly<Record<string, unknown>>, lines: readonly string[]): void => {
  out(flags.isJson ? JSON.stringify(result, (_, value) => (typeof value === 'bigint' ? value.toString() : value), 2) : lines.join('\n'));
};

const status = async (session: Session, flags: Flags, out: Out): Promise<void> => {
  const state = await session.readLedger();
  const coins = (await session.refreshCoins()).filter((coin) => !coin.isSpent);
  const held = new Map<string, bigint>();
  for (const coin of coins) held.set(hexOf(coin.color), (held.get(hexOf(coin.color)) ?? 0n) + coin.value);
  const result = {
    account: session.address,
    device: { arm: session.device.arm, useCounter: session.device.useCounter },
    devices: state.device_count,
    authNonce: state.auth_nonce,
    encKey: hexOf(state.enc_key),
    grants: state.grants.size(),
    held: Object.fromEntries(held),
  };
  report(out, flags, result, [
    `account ${session.address}`,
    `device ${session.device.arm}, use counter ${session.device.useCounter}; ${state.device_count} device(s); auth_nonce ${state.auth_nonce}`,
    `enc_key ${hexOf(state.enc_key)}`,
    ...[...held].map(([color, value]) => `holds ${value} of color ${color} in ${coins.filter((coin) => hexOf(coin.color) === color).length} coin(s)`),
    `${state.grants.size()} grant record(s)`,
  ]);
};

const grants = async (session: Session, flags: Flags, out: Out): Promise<void> => {
  const state = await session.readLedger();
  const listed = session.store.readRoster();
  const exhausted = new Set(exhaustedGrants(state, listed, session.context.clock()).map((entry) => entry.grantId));
  const roster = new Map(listed.entries.map((entry) => [entry.grantId, entry] as const));
  const now = BigInt(Math.floor(session.context.clock().getTime() / 1000));
  const rows = [...state.grants].map(([id, record]) => {
    const entry = roster.get(hexOf(id));
    const isExpired = record.scope.expires_at !== 0n && now >= record.scope.expires_at;
    return {
      grantId: hexOf(id),
      slot: entry?.slot,
      roster: entry?.status ?? 'not in the roster',
      active: record.active,
      expired: isExpired,
      nonce: record.nonce,
      perCallCap: record.scope.per_call_cap,
      cap: record.scope.cap,
      expiresAt: record.scope.expires_at,
      read: record.scope.read,
      exhausted: exhausted.has(hexOf(id)),
    };
  });
  report(
    out,
    flags,
    { grants: rows },
    rows.map(
      (row) =>
        `${row.grantId} slot ${row.slot ?? '?'}: ${row.active ? (row.expired ? 'expired' : 'live') : 'revoked'} (${row.roster}), ` +
        `${row.nonce} spend(s), per-call ${row.perCallCap}, cap ${row.cap}${row.read ? ', read' : ''}${row.exhausted ? ', spent to its cap' : ''}`,
    ),
  );
  if (!flags.isJson && exhausted.size > 0) {
    out(`${exhausted.size} live grant(s) are spent to their cap: they can never pay again, yet every rotation re-seals to them. \`revoke-exhausted\` revokes them with one rotation.`);
  }
};

const issue = async (session: Session, flags: Flags, out: Out): Promise<void> => {
  const link = flags.positional[1];
  if (link === undefined) throw new UsageError('issue needs a grant request link');
  let request: GrantRequest;
  try {
    request = grantRequestFromLink(link);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  // What the request asks for is shown before any session is used: its expiry counts from now.
  const terms = termsFor(request, limitsFrom(flags), new Date());
  const asked = {
    account: request.account,
    clientId: request.clientId,
    slot: request.slot,
    grantee: request.granteeKey.arm,
    payee: request.payToKind === 0 ? 'any shielded coin key' : `${request.payToKind === 3 ? 'contract' : 'coin key'} ${hexOf(request.payTo)}`,
    perCallCap: terms.perCallCap,
    cap: terms.cap,
    maxCoinValue: terms.object.maxCoinValue,
    expires: new Date(Number(terms.expiresAt) * 1000).toISOString(),
  };
  const askedLines = Object.entries(asked).map(([name, value]) => `  ${name}: ${value}`);
  if (!flags.isConfirmed) {
    report(out, flags, { confirmed: false, request: asked }, ['the request asks for:', ...askedLines, 're-run with --yes to issue it']);
    return;
  }
  const response = await issueReadGrant(session, request, terms, new Uint8Array(randomBytes(32)));
  const fallback = sealedResponseLink(response);
  report(out, flags, { confirmed: true, grantId: hexOf(response.grantId), request: asked, fallbackLink: fallback }, [
    `issued ${hexOf(response.grantId)}:`,
    ...askedLines,
    "the response is in the grant mailbox; if the agent cannot read the chain, give it this link (midnight-mandate's receive_grant takes it):",
    fallback,
  ]);
};

const revoke = async (session: Session, flags: Flags, out: Out): Promise<void> => {
  const target = flags.positional[1];
  if (target === undefined) throw new UsageError('revoke needs a grant id or a slot');
  const { revoked, alreadyRevoked } = await revokeReadGrant(session, target);
  const [grantId] = revoked;
  if (grantId !== undefined) {
    report(out, flags, { revoked: hexOf(grantId) }, [`revoked ${hexOf(grantId)}`]);
    return;
  }
  // Already revoked, by an earlier run (one interrupted after its revocation
  // landed is finished above, rotation included): nothing is left to do.
  report(out, flags, { alreadyRevoked }, alreadyRevoked.map((id) => `already revoked: ${id}`));
};

const revokeAll = async (session: Session, flags: Flags, out: Out): Promise<void> => {
  await revokeEveryGrant(session);
  report(out, flags, { revokedAll: true, generation: (await session.readLedger()).grant_generation }, ['revoked every grant']);
};

// The live read grants spent to their cap, revoked together so the rotation
// that revocation owes happens once. Shown first, revoked only with --yes:
// the grants named, each of which must still be spent to its cap, or with
// none named, every one spent to its cap at that moment (a set that only
// grows, since spending is never undone).
const revokeExhausted = async (session: Session, flags: Flags, out: Out): Promise<void> => {
  const all = exhaustedGrants(await session.readLedger(), session.store.readRoster(), session.context.clock());
  const named = flags.positional.slice(1);
  const notExhausted = named.find((id) => !all.some((entry) => entry.grantId === id));
  if (notExhausted !== undefined) throw new UsageError(`${notExhausted} is not a live read grant spent to its cap`);
  const exhausted = named.length === 0 ? all : all.filter((entry) => named.includes(entry.grantId));
  const ids = exhausted.map((entry) => entry.grantId);
  const lines = exhausted.map((entry) => `  ${entry.grantId} slot ${entry.slot ?? '?'}`);
  if (ids.length === 0) {
    report(out, flags, { confirmed: flags.isConfirmed, exhausted: [], revoked: [] }, ['no live grant is spent to its cap']);
    return;
  }
  if (!flags.isConfirmed) {
    report(out, flags, { confirmed: false, exhausted: ids, revoked: [] }, [
      `${ids.length} live grant(s) are spent to their cap:`,
      ...lines,
      `to revoke exactly these, with one rotation: node cli/owner.ts revoke-exhausted ${ids.join(' ')} --yes`,
    ]);
    return;
  }
  const { revoked } = await revokeReadGrants(session, ids);
  report(out, flags, { confirmed: true, exhausted: ids, revoked: revoked.map((id) => hexOf(id)) }, [`revoked ${revoked.length} grant(s) spent to their cap, with one rotation:`, ...lines]);
};

type Command = { readonly run: (session: Session, flags: Flags, out: Out) => Promise<void>; readonly maxArguments: number };

const COMMANDS: Readonly<Record<string, Command>> = {
  status: { run: status, maxArguments: 0 },
  grants: { run: grants, maxArguments: 0 },
  issue: { run: issue, maxArguments: 1 },
  revoke: { run: revoke, maxArguments: 1 },
  'revoke-all': { run: revokeAll, maxArguments: 0 },
  'revoke-exhausted': { run: revokeExhausted, maxArguments: Number.POSITIVE_INFINITY },
};

// Runs one command and returns its exit code. The session is opened only
// once the command line is known to be well formed, and always closed.
export const runOwner = async (argv: readonly string[], open: () => Promise<Session>, out: Out = console.log): Promise<number> => {
  let flags: Flags;
  try {
    flags = parse(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return EXIT_USAGE;
  }
  const name = flags.positional[0] ?? '';
  const command = COMMANDS[name];
  if (command === undefined) {
    console.error(USAGE);
    return EXIT_USAGE;
  }
  const allowed = name === 'issue' ? ISSUE_OPTIONS : new Set<string>();
  const unknown = [...flags.options.keys()].find((option) => !allowed.has(option));
  if (unknown !== undefined || (flags.isConfirmed && name !== 'issue' && name !== 'revoke-exhausted')) {
    console.error(`${name} takes no option ${unknown === undefined ? '--yes' : `--${unknown}`}\n${USAGE}`);
    return EXIT_USAGE;
  }
  if (flags.positional.length - 1 > command.maxArguments) {
    console.error(`${name} takes ${command.maxArguments === 0 ? 'no argument' : `at most ${command.maxArguments} argument(s)`}: ${flags.positional.slice(1 + command.maxArguments).join(' ')}\n${USAGE}`);
    return EXIT_USAGE;
  }
  let session: Session | undefined;
  try {
    session = await open();
    await command.run(session, flags, out);
    return EXIT_OK;
  } catch (error) {
    const reported = artefactFailureIn(error);
    console.error(reported instanceof Error ? reported.message : String(reported));
    return error instanceof UsageError ? EXIT_USAGE : EXIT_FAILED;
  } finally {
    await session?.close();
  }
};

// Run as a command, the genesis wallet pays: its module is loaded only then, so
// the driver, which brings its own wallet, never loads testkit-js.
if (import.meta.main) process.exitCode = await runOwner(process.argv.slice(2), (await import('../app/seedWallets.ts')).openSession);
