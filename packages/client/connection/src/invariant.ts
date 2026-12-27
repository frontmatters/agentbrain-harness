/**
 * Package-owned invariant companion for `@agentbrain-harness/client-connection`.
 * @module @agentbrain-harness/client-connection/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@agentbrain-harness/cordis'
import type { InvariantInstaller } from '@agentbrain-harness/invariants'

const PACKAGE_NAME = '@agentbrain-harness/client-connection'

/** Cordis companion plugin name. */
export const name = 'client-connection-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: browser-session verification loads the signing
 * secret from the credential record once per Connection activation and then
 * verifies every request synchronously against that in-memory copy, while the
 * credentials companion owns record commit-event lifetime. Stream/reconnect
 * sequencing is exercised directly by behavior specs, rpcId round-trip
 * discipline belongs to apiproxy, and route register/dispose symmetry is
 * audited by the webserver companion.
 */
const install: InvariantInstaller = () => {}

/**
 * Register this package's invariant companion.
 * @param ctx - Cordis context carrying the invariant service.
 * @returns the installed registration's disposer after setup succeeds.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
