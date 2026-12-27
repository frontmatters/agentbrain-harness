/** Inject face of the What's new footer entry. */

import type { SnapshotStore } from '@agentbrain-harness/client-runtime/client'
import type { WhatsNewRelease } from '../releases/index.ts'
import type { WhatsNewSeenState } from './seen-store.ts'

/** Registrant-private face: the release list, the unread source, and the open callback. */
export interface WhatsNewActionFace {
  /** Reactive unread state; arrives in the component as `useSeen`. */
  hooks: { seen: SnapshotStore<WhatsNewSeenState> }
  /** Every release, newest first. */
  releases: readonly WhatsNewRelease[]
  /** The dialog opened: mark the newest release seen. */
  onOpen: () => void
}
