/** The newest What's new entry the user has opened, stored in the Host user-settings document. */

import z from '@agentbrain-harness/schemastery'

/** Settings namespace owned by this package. */
export const WHATS_NEW_SETTINGS_NAMESPACE = 'whats-new'

/** Field carrying the id of the newest release the user has seen. */
export const WHATS_NEW_SEEN_FIELD = 'seen'

/** Durable What's new section shared by the Host schema and the browser scope. */
export interface WhatsNewSettings {
  /** Id of the newest release the user has opened the dialog on; absent until the first open. */
  seen?: string
}

/** Durable What's new schema; also the wire envelope the browser scope validates against. */
export const WhatsNewSettingsSchema: z<WhatsNewSettings> = z.object({
  [WHATS_NEW_SEEN_FIELD]: z.string(),
})
