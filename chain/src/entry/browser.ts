// The browser entry point, for an owner app in a page (or anywhere without
// Node): the context over keys the page supplies, the owner's session and
// device, joining an account through the chain, issuing and revoking grants,
// the owner's view, a fee wallet over a DApp connector, and the reader. It
// reaches no Node module (test/browser.test.ts holds it to that); the records
// and keys a page keeps go through the OwnerStore port, and the proving keys
// through a KeySource the page builds. The deploy, the directory store and
// the artefact cache are Node's, in the other entry points.

export { type AccountContext, type Clock, type CoreContextOptions, type DatabaseCheck, type KeySource, type Network, type NetworkEndpoints, NetworkConflictError, contextOf, namedDatabase, networkOf, systemClock } from '../context.ts';
export { type KnownNetwork, type KnownNetworkName, KNOWN_NETWORKS, NetworkBuildMismatchError, UnknownNetworkError, knownNetwork } from '../networks.ts';
export { type ProgressEvent, type ProgressListener, type Step, describeProgress } from '../progress.ts';
export { type FetchedKeysOptions, type KeyCache, fetchedKeys } from '../fetchKeys.ts';
export { type Connection, connectOver } from '../connect.ts';
export { type AccountProviders, type FeeWallet, type PrivateStateLocation, accountProviders } from '../providers.ts';
export { type ResponseCourier, type Session, type SessionOptions, openSessionOver, ownerRecordOf } from '../session.ts';
export { type OwnerView, readOwnerView } from '../ownerView.ts';
export {
  type GrantLimits,
  type IssuedGrant,
  type Revocation,
  type ScopeTerms,
  NotYetJoinedError,
  addOwnerDevice,
  exhaustedGrants,
  finishInterrupted,
  issueReadGrant,
  joinAccountOver,
  revokeEveryGrant,
  revokeReadGrant,
  revokeReadGrants,
  termsFor,
} from '../issuance.ts';
export { type LocalOwnerDevice, type OwnerDevice, DeviceNotOnAccountError, JubjubDevice, K256Device, deviceKeyOf, freshOwnerDevice, isLiveDevice, ownerDeviceFromSecret } from '../device.ts';
export { type ChangeJson, type OwnerRecord, type OwnerStore, type Roster, type RosterEntry, type RosterStatus, EMPTY_ROSTER } from '../ownerStore.ts';
export { type ConnectorFeeApi, feeWalletOver } from '../feeWallet.ts';
export { type AccountReader, type GrantStanding, type SlotStanding, accountReader, findGrant, grantStanding, opensSpentCommit } from '../reader.ts';
export { type AccountAssertion, ACCOUNT_ASSERTIONS, AccountRefusalError, ArtefactFetchError, CallerPinUnsupportedError, NodeRefusalError, accountRefusalOf, nodeRefusalOf } from '../errors.ts';
export { type AccountCircuitId, ACCOUNT_CIRCUITS, NIGHT } from '../account.ts';
export { type AccountBuildName, ACCOUNT_BUILD_NAME, supportsCallerPin } from '../build.ts';
// The grant request an agent sends, the owner's response, and a device's
// code (the library's forms).
export { type DeviceCode, type GrantRequest, deviceCodeOf, grantRequestFromLink, identityCodeOf, joinCodeOf, parseDeviceCode, sealedResponseLink } from '@kuiralabs/midnight-account';
