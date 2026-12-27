/** Shape of one What's new release entry; text lives in the locale dictionaries. */

import type { WhatsNewItemKey, WhatsNewReleaseNoteKey, WhatsNewReleaseTitleKey } from '../locales.ts'

/** What an item is: a security fix, a behaviour change, a new feature, or another fix. */
export type WhatsNewKind = 'security' | 'changed' | 'feature' | 'fix'

/** One line of a release, addressed by its dictionary key. */
export interface WhatsNewItem {
  /** Group the line is listed under, and counted by in the CLI notice. */
  kind: WhatsNewKind
  /** Dictionary key of the line's text. */
  key: WhatsNewItemKey
}

/** One release in the What's new list. */
export interface WhatsNewRelease {
  /** Stable id; the newest id is what the browser stores as seen. Never reuse one. */
  id: string
  /** Package version the release ships in. */
  version: string
  /** Release date as an ISO calendar date (YYYY-MM-DD). */
  date: string
  /** Optional dictionary key of a release headline. */
  titleKey?: WhatsNewReleaseTitleKey
  /** Optional dictionary key of a scope note shown above the items. */
  noteKey?: WhatsNewReleaseNoteKey
  /** Lines in display order within their kind. */
  items: readonly WhatsNewItem[]
}
