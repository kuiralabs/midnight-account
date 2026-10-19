// The repository's own agent: its vault, the request it sends the owner and
// the responses the owner's courier leaves it, as files in the profile's
// state directory. It is the bench's identity and agent store for the SDK's
// agent session, as a connector keeps its own.

import { existsSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type Arm,
  type Bytes32,
  type GrantRequest,
  type PayeeKind,
  assertNormalisedClientId,
  fromHex,
  grantRequestFromJson,
  grantRequestToJson,
  hexOf,
  sealedResponseFromLink,
  sealedResponseLink,
  x25519KeyPair,
} from '@kuiralabs/midnight-account';
import { type AgentIdentity, type AgentStore, grantRequestFor } from '../src/agent.ts';
import { freshGrantee, granteeFromSecret } from '../src/grantee.ts';
import { replaceFile } from '../src/directoryStore.ts';
import type { IssuedResponse } from '../src/mailbox.ts';
import { ensureStateDir, stateFile } from './profile.ts';

export const AGENT_VAULT = stateFile('agent.json');
export const GRANT_REQUEST = stateFile('grant-request.json');
// One response per grant, by id: re-seals after a rotation replace it. One
// slot can hold several grants (another key or origin), so a slot names none.
export const grantResponseFile = (grantId: Bytes32): URL => stateFile(`grant-response-${hexOf(grantId)}.json`);

// ── The off-chain messages, as files ────────────────────────────────────────
//
// The messages' forms are the library's (src/grants/messages.ts).

// Each file is replaced durably and is readable by its owner alone (src/directoryStore.ts).
const write = (file: URL, value: unknown): void => replaceFile(dirname(fileURLToPath(file)), fileURLToPath(file), value);

export const writeGrantRequest = (request: GrantRequest): void => write(GRANT_REQUEST, grantRequestToJson(request));

export const readGrantRequest = (): GrantRequest => grantRequestFromJson(JSON.parse(readFileSync(GRANT_REQUEST, 'utf8')));

// The owner's response off chain: the sealed mailbox message, as the link a
// QR code would carry (src/grants/messages.ts).
type ResponseFileJson = { readonly slot: number; readonly link: string };

// The owner's courier: each sealed response, and each re-seal, as a file the agent reads.
export const writeGrantResponse = (response: IssuedResponse): void =>
  write(grantResponseFile(response.grantId), { slot: response.slot, link: sealedResponseLink(response) } satisfies ResponseFileJson);

// The response file for `grantId`, if there is one in the sealed form. A file
// in an earlier form is ignored: the mailbox has the response.
export const readGrantResponse = (grantId: Bytes32): IssuedResponse | undefined => {
  if (!existsSync(grantResponseFile(grantId))) return undefined;
  const json: Partial<ResponseFileJson> = JSON.parse(readFileSync(grantResponseFile(grantId), 'utf8'));
  if (json.link === undefined || json.slot === undefined) return undefined;
  return { ...sealedResponseFromLink(json.link), slot: json.slot };
};

// ── The vault ───────────────────────────────────────────────────────────────

// The agent's secrets, and per grant incarnation its running spend
// (src/agent.ts). `granteeArm` is the grantee key's arm, v1 when absent. Its
// `granteeSk` is a decimal JubJub scalar on v1 and 32 bytes of hex on k1.
type AgentVault = {
  readonly account: string;
  readonly clientId: string;
  readonly granteeArm?: Arm;
  readonly granteeSk: string;
  readonly readSecret: string;
  readonly spent: Readonly<Record<string, string>>;
  readonly pending?: Readonly<Record<string, readonly string[]>>;
};

const readVault = (): AgentVault => JSON.parse(readFileSync(AGENT_VAULT, 'utf8'));
const writeVault = (vault: AgentVault): void => write(AGENT_VAULT, vault);

const identityOf = (vault: AgentVault): AgentIdentity => ({
  account: vault.account,
  clientId: vault.clientId,
  grantee: granteeFromSecret(vault.granteeArm ?? 'v1', vault.granteeSk),
  readSecret: fromHex(vault.readSecret, 32),
});

// The agent the vault holds.
export const vaultIdentity = (): AgentIdentity => identityOf(readVault());

// The request for a grant at `slot`, from the vault, which is created on
// first use with a grantee key on `arm`.
export const requestGrant = (account: string, clientId: string, slot: number, payTo: Bytes32, payToKind: PayeeKind, arm: Arm): GrantRequest => {
  if (!existsSync(AGENT_VAULT)) {
    ensureStateDir();
    const grantee = freshGrantee(arm);
    writeVault({
      account,
      clientId: assertNormalisedClientId(clientId),
      granteeArm: arm,
      granteeSk: grantee.secretText(),
      readSecret: hexOf(x25519KeyPair().secret),
      spent: {},
    });
  }
  const vault = readVault();
  if (vault.account !== account || vault.clientId !== clientId) throw new Error('the agent vault belongs to another account or origin');
  if ((vault.granteeArm ?? 'v1') !== arm) throw new Error(`the agent vault holds a ${vault.granteeArm ?? 'v1'} grantee key, not ${arm}`);
  return grantRequestFor(identityOf(vault), slot, payTo, payToKind);
};

// The vault as the agent store for the grant at `slot`. A vault written
// before incarnations kept the figure by slot; it is adopted on first read,
// and the record's spent_commit then confirms or refuses it.
export const vaultStore = (slot: number): AgentStore => {
  const legacy = String(slot);
  return {
    response: readGrantResponse,
    runningSpend: (incarnation) => {
      let current = readVault();
      if (current.spent[incarnation] === undefined && current.spent[legacy] !== undefined) {
        const { [legacy]: legacySpent, ...spentRest } = current.spent;
        const { [legacy]: legacyPending, ...pendingRest } = current.pending ?? {};
        current = { ...current, spent: { ...spentRest, [incarnation]: legacySpent }, pending: legacyPending === undefined ? pendingRest : { ...pendingRest, [incarnation]: legacyPending } };
        writeVault(current);
      }
      return { spent: BigInt(current.spent[incarnation] ?? '0'), pending: (current.pending?.[incarnation] ?? []).map(BigInt) };
    },
    keepRunningSpend: (incarnation, { spent, pending }) => {
      const current = readVault();
      writeVault({ ...current, spent: { ...current.spent, [incarnation]: spent.toString() }, pending: { ...current.pending, [incarnation]: pending.map(String) } });
    },
  };
};
