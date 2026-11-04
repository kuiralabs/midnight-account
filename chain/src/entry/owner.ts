// The owner entry point: deploying the account, the owner's view of it
// without a wallet, the owner's session over a fee wallet and the owner's
// device, issuing and revoking grants, and the ports the owner's records and
// device are kept through.

export { type Connection, connectOver } from '../connect.ts';
export { type AccountProviders, type FeeWallet, type PrivateStateLocation, type PrivateStatePasswordChange, accountProviders } from '../providers.ts';
export { changePrivateStatePassword } from '../nodeContext.ts';
export {
  type DeployOutcome,
  type UnlandedDeploy,
  DEPLOY_TTL_MS,
  completeDeploy,
  deployAccount,
  deployOwnerAccount,
  unlandedDeploy,
} from '../deploy.ts';
export { type ResponseCourier, type Session, type SessionOptions, openSessionOver, ownerRecordOf } from '../session.ts';
export { supportsCallerPin } from '../build.ts';
export { type OwnerView, readOwnerView } from '../ownerView.ts';
export {
  type DeviceRemoval,
  type GrantLimits,
  type IssuedGrant,
  NotYetJoinedError,
  OwnDeviceRemovalError,
  addOwnerDevice,
  joinAccountOver,
  type Revocation,
  type RevocationTarget,
  type ScopeTerms,
  exhaustedGrants,
  finishInterrupted,
  issueReadGrant,
  revocationTarget,
  revokeEveryGrant,
  revokeReadGrant,
  removeOwnerDevice,
  revokeReadGrants,
  termsFor,
} from '../issuance.ts';
export { type LocalOwnerDevice, type OwnerDevice, DeviceNotOnAccountError, JubjubDevice, K256Device, deviceKeyOf, freshOwnerDevice, isLiveDevice, ownerDeviceFromSecret } from '../device.ts';
export { type ChangeJson, type OwnerRecord, type OwnerStore, type Roster, type RosterEntry, type RosterStatus, EMPTY_ROSTER } from '../ownerStore.ts';
export { type DirectoryDeviceKeys, type DirectoryStoreOptions, directoryDeviceKeys, directoryOwnerStore } from '../directoryStore.ts';
export { type IssuedResponse } from '../mailbox.ts';
export { type DiscoveredCoin, changeCoinOf, sentCoinOf, transactionOutputs } from '../coins.ts';
export { type UnprovenCall, payeeProviders, submitComposed, withClaim } from '../compose.ts';
// The grant request an agent sends, read from its link, and the owner's
// response as the link a QR code carries (the library's messages).
export { type GrantRequest, grantRequestFromLink, sealedResponseLink } from '@kuiralabs/midnight-account';
// A device's code, which a device shows to be added (the library's form).
export { type DeviceCode, deviceCodeOf, identityCodeOf, joinCodeOf, parseDeviceCode } from '@kuiralabs/midnight-account';
