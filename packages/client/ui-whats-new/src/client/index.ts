/**
 * What's new, browser half: registers the namespace dictionaries, follows the
 * durable seen mark, and seats the entry point plus its dialog in the sidebar
 * foot's action list.
 */
import type { ClientContext } from '@agentbrain-harness/client-runtime/client'
// Type-only: the ctx.locale and ctx.settingsScope Context merges and the
// sidebar slot types. Cross-plugin collaboration goes through services.
import type {} from '@agentbrain-harness/client-locale/client'
import type {} from '@agentbrain-harness/client-ui-settings/client'
import type {} from '@agentbrain-harness/client-ui-sidebar/client'
import { en, nl, WHATS_NEW_NS, type WhatsNewKey } from '../locales.ts'
import { RELEASES } from '../releases/index.ts'
import { WHATS_NEW_SETTINGS_NAMESPACE, type WhatsNewSettings } from '../whats-new-settings.ts'
import type { WhatsNewActionFace } from './contract.ts'
import { WhatsNewSeenController } from './seen-store.ts'
import { WhatsNewAction } from './WhatsNewAction.tsx'

export type { WhatsNewActionFace } from './contract.ts'
export type { WhatsNewActionProps } from './WhatsNewAction.tsx'
export type { WhatsNewSeenState } from './seen-store.ts'
export type { WhatsNewKey } from '../locales.ts'

declare module '@agentbrain-harness/client-ui-slots' {
  interface LocaleNamespaceMap {
    /** What's new entry, dialog chrome, and release lines. */
    'whats-new': WhatsNewKey
  }
}

/** Services the entry needs: slots, dictionaries, and the settings transport. */
export const inject = ['slots', 'locale', 'settingsScope']

/**
 * Register the What's new dictionaries, seen-state follower, and footer entry.
 * @param ctx - client cordis context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(WHATS_NEW_NS, { nl, en }), 'ui-whats-new: dictionaries')

  const seen = new WhatsNewSeenController(
    ctx.settingsScope.bind<WhatsNewSettings>({ namespace: WHATS_NEW_SETTINGS_NAMESPACE }),
    RELEASES[0]?.id,
  )
  ctx.effect(() => {
    seen.follow()
    return () => { seen.dispose() }
  }, 'ui-whats-new: seen state')

  const face = (): WhatsNewActionFace => ({
    hooks: { seen: seen.store },
    releases: RELEASES,
    onOpen: () => {
      seen.markSeen().catch((error: unknown) => {
        console.error('[ui-whats-new] storing the seen release failed:', error)
      })
    },
  })
  // After the Cordis panel, directly above Settings.
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action',
    id: 'whats-new',
    order: 100,
    locale: WHATS_NEW_NS,
    inject: face,
  }, WhatsNewAction))
}
