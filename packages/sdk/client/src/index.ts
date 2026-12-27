/**
 * TypeScript client SDK for the agentBrain Harness runtime: spawn the
 * `abh-jsonrpc-agent` runtime as a subprocess and drive agent turns over
 * stdio JSON-RPC. `AgentBrainHarness` is the high-level run API;
 * `HarnessClient` is the lower-level protocol client. A pure library — it
 * registers nothing on a Cordis context; the runtime process it spawns is a
 * complete harness configured by its own `cordis.yml`.
 *
 * @module @agentbrain-harness/sdk-client
 */

export { AgentBrainHarness, HarnessSession } from './api.ts'
// oxlint-disable-next-line typescript/no-deprecated -- the deprecated alias itself is the subject
export { DeepSeekHarness } from './api.ts' // rebrand:keep — deprecated alias
export type { RunOptions } from './api.ts'
export {
  HarnessClient,
  RequestTimeoutError,
  SdkProtocolError,
  TransportClosedError,
} from './client.ts'
export type { NotificationSubscription } from './client.ts'
export { JsonRpcResponseError } from '@agentbrain-harness/sdk-protocol'
export type {
  ContentBlock,
  AgentBrainHarnessOptions,
  HarnessClientOptions,
  HarnessNotification,
  NotificationFilter,
  RunResult,
} from './types.ts'
// oxlint-disable-next-line typescript/no-deprecated -- the deprecated alias itself is the subject
export type { DeepSeekHarnessOptions } from './types.ts' // rebrand:keep — deprecated alias
