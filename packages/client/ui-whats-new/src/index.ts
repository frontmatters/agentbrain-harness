/**
 * What's new, Host half: registers the durable seen-state section. The
 * browser dialog ships through `./client`; `scripts/gen-changelog.ts` renders
 * `CHANGELOG.md` and the CLI's update notices from the same release list.
 */

import type { Context } from '@agentbrain-harness/cordis'
import { settingsNamespace } from '@agentbrain-harness/settings'
import { WHATS_NEW_SETTINGS_NAMESPACE, WhatsNewSettingsSchema } from './whats-new-settings.ts'

export type { WhatsNewItem, WhatsNewKind, WhatsNewRelease } from './releases/index.ts'
export {
  WHATS_NEW_SEEN_FIELD, WHATS_NEW_SETTINGS_NAMESPACE, type WhatsNewSettings,
} from './whats-new-settings.ts'

/**
 * Register the durable What's new section when a settings provider exists.
 * @param ctx - Host context whose optional settings service owns the section.
 */
export function apply(ctx: Context): void {
  ctx.inject(['settings'], (settingsCtx) => {
    settingsCtx.settings.register(
      settingsNamespace(WHATS_NEW_SETTINGS_NAMESPACE),
      WhatsNewSettingsSchema,
    )
  })
}
