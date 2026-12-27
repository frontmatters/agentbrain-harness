/**
 * Unread state of the What's new entry point, derived from the `whats-new`
 * settings scope. A loopback browser follows the durable Host section, so
 * opening the dialog in one browser clears the dot in every browser sharing
 * the ABH home. A remote browser's memory-mode scope never answers, and an
 * unavailable section cannot be written; there the seen mark stays
 * process-local and the dot returns after a reload.
 */

import type { SettingsScope, SnapshotStore } from '@agentbrain-harness/client-runtime/client'
import { createSnapshotStore } from '@agentbrain-harness/client-runtime/client'
import { WHATS_NEW_SEEN_FIELD, type WhatsNewSettings } from '../whats-new-settings.ts'

/** State the entry point renders. */
export interface WhatsNewSeenState {
  /** Whether the newest release has not been opened yet (the dot). */
  unread: boolean
}

/** Coordinates the durable seen mark with a process-local fallback. */
export class WhatsNewSeenController {
  /** uSES-safe state source handed to the entry point's hooks compartment. */
  readonly store: SnapshotStore<WhatsNewSeenState> = createSnapshotStore<WhatsNewSeenState>({ unread: false })

  /** Seen mark of this page: the fallback store, and the pending value until the Host holds it. */
  private localSeen: string | undefined
  /** Last mark handed to the scope; the scope's own revision fence and recovery own it from there. */
  private requested: string | undefined
  private following: (() => void) | undefined

  /**
   * @param scope - the What's new settings scope.
   * @param newestId - id of the newest release; undefined when the list is empty.
   */
  constructor(
    private readonly scope: SettingsScope<WhatsNewSettings>,
    private readonly newestId: string | undefined,
  ) {}

  /** Begin following the scope (idempotent) and publish its current answer. */
  follow(): void {
    this.following ??= this.scope.subscribe(() => { this.onScope() })
    this.onScope()
  }

  /**
   * Record that the user opened the newest release. The dot clears at once
   * and the mark sticks for this page. The durable write happens now when the
   * scope can take it, otherwise as soon as a later Host answer makes it
   * writable, so opening the dialog before settings load is not lost.
   * @returns settlement of the durable write, if one was issued now.
   */
  markSeen(): Promise<void> {
    if (this.newestId === undefined) return Promise.resolve()
    this.localSeen = this.newestId
    this.derive()
    return this.flush()
  }

  private onScope(): void {
    this.derive()
    // A failed pending write reloads Host state through the scope itself;
    // its rejection has no other observer here.
    this.flush().catch((error: unknown) => {
      console.error('[ui-whats-new] storing the seen release failed:', error)
    })
  }

  /**
   * Write the pending mark once: only from a ready, writable Host scope whose
   * stored value differs, and never the same mark twice.
   */
  private flush(): Promise<void> {
    const pending = this.localSeen
    const scope = this.scope.getSnapshot()
    if (pending === undefined || this.requested === pending) return Promise.resolve()
    if (scope.mode !== 'host' || scope.status !== 'ready' || !scope.writable) return Promise.resolve()
    if (scope.value?.seen === pending) return Promise.resolve()
    this.requested = pending
    return this.scope.set(WHATS_NEW_SEEN_FIELD, pending)
  }

  /** Stop following the scope. */
  dispose(): void {
    this.following?.()
    this.following = undefined
  }

  private derive(): void {
    const scope = this.scope.getSnapshot()
    const newest = this.newestId
    // Until the Host answers, the stored mark is unknown: no dot rather
    // than a dot that flashes away a moment later.
    const known = scope.mode === 'memory' || scope.status !== 'loading'
    const durableSeen = scope.mode === 'host' && scope.status === 'ready' ? scope.value?.seen : undefined
    const unread = known && newest !== undefined && durableSeen !== newest && this.localSeen !== newest
    if (this.store.getSnapshot().unread === unread) return
    this.store.update((state) => { state.unread = unread })
  }
}
