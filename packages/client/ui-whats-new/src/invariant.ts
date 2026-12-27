/**
 * Package-owned invariant companion for `@agentbrain-harness/client-ui-whats-new`.
 * @module @agentbrain-harness/client-ui-whats-new/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@agentbrain-harness/cordis'
import type { InvariantInstaller } from '@agentbrain-harness/invariants'

const PACKAGE_NAME = '@agentbrain-harness/client-ui-whats-new'

/** Cordis companion plugin name. */
export const name = 'client-ui-whats-new-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: the settings seam validates and publishes the durable
 * seen-state section, and the release list is static data whose keys the
 * dictionaries check at compile time. The unread dot is browser state derived
 * from one settings scope and is covered by store and component specs rather
 * than a Cordis runtime relationship.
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
