// The agent entry point, for a grantee: its grant request, its session on
// its grant, and the identity and store it is kept through.

export { type Connection, connectOver } from '../connect.ts';
export { type FeeWallet, type PrivateStateLocation } from '../providers.ts';
export {
  type AgentIdentity,
  type AgentOptions,
  type AgentSession,
  type AgentStore,
  type ProvedSpend,
  type RunningSpend,
  grantRequestFor,
  openAgentSession,
} from '../agent.ts';
export { type Grantee, JubjubGrantee, K256Grantee, freshGrantee, granteeFromSecret } from '../grantee.ts';
export { type IssuedResponse } from '../mailbox.ts';
export { type DiscoveredCoin } from '../coins.ts';
// The grant request as the link the owner is given (the library's messages).
export { type GrantRequest, grantRequestLink } from '@kuiralabs/midnight-account';
