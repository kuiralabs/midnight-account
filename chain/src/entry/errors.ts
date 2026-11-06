// The errors entry point: the failures an application can tell apart.

export { type AccountAssertion, ACCOUNT_ASSERTIONS, AccountRefusalError, ArtefactFetchError, CallerPinUnsupportedError, NodeRefusalError, accountRefusalOf, nodeRefusalOf } from '../errors.ts';
export { NetworkConflictError } from '../context.ts';
export { AccountOnRecordError, DeployInFlightError, UnknownRecordAgeError } from '../deploy.ts';
export { DeviceAlreadyKeptError } from '../directoryStore.ts';
export { RunningSpendMismatchError } from '../agent.ts';
export { NetworkBuildMismatchError, UnknownNetworkError } from '../networks.ts';
