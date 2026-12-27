/**
 * Trusted image hosts: the owner's list of hosts whose chat images load
 * without a click (security audit 2026-12, finding ABH-05). The chat view
 * reads it through the markdown image policy; the General Settings row edits
 * it. Same live-then-durable shape as {@link ComposerSubmissionPolicy}.
 */
import {
  createSnapshotStore, type SettingsScope, type SnapshotStore,
} from '@agentbrain-harness/client-runtime/client'
import { normalizeTrustedImageHost } from '@agentbrain-harness/client-ui-primitives'
import { TRUSTED_IMAGE_HOSTS_FIELD } from '../../submission-settings.ts'
import type { ConversationSettings } from '../../submission-settings.ts'

const NO_HOSTS: readonly string[] = []

/** Live trusted-host list over the durable conversation section. */
export class TrustedImageHostsPreference {
  /** Reactive list for the chat view and the Settings row. */
  readonly hosts: SnapshotStore<readonly string[]> = createSnapshotStore(NO_HOSTS)
  private readonly host: SettingsScope<ConversationSettings> | undefined

  /**
   * @param host - durable preference scope owned by the providing plugin;
   * absent compositions stay process-local (and start with no trusted host).
   */
  constructor(host?: SettingsScope<ConversationSettings>) {
    this.host = host
    if (host !== undefined) {
      host.subscribe(() => { this.adopt(host) })
      this.adopt(host)
    }
  }

  /**
   * Add one host after normalizing it.
   * @param input - what the owner typed.
   * @returns `invalid` when the entry is not a bare host name, `exists` when
   * the list already has it, `added` otherwise.
   */
  add(input: string): 'added' | 'exists' | 'invalid' {
    const host = normalizeTrustedImageHost(input)
    if (host === undefined) return 'invalid'
    const current = this.hosts.getSnapshot()
    if (current.includes(host)) return 'exists'
    this.write([...current, host])
    return 'added'
  }

  /**
   * Remove one host; unknown hosts are a no-op.
   * @param host - an entry as listed.
   */
  remove(host: string): void {
    const current = this.hosts.getSnapshot()
    if (!current.includes(host)) return
    this.write(current.filter(entry => entry !== host))
  }

  /** Publish live first, then queue the durable write. */
  private write(next: readonly string[]): void {
    this.hosts.set(next)
    void this.host?.set(TRUSTED_IMAGE_HOSTS_FIELD, [...next])
  }

  /**
   * Adopt the scope's accepted list without writing it back. Entries a
   * hand-edited settings file holds are kept as listed (the renderer ignores
   * invalid ones), so the row can still show and remove them.
   * @param host - the constructor-narrowed scope driving this adoption.
   */
  private adopt(host: SettingsScope<ConversationSettings>): void {
    const accepted = host.getSnapshot().value?.trustedImageHosts
    if (accepted === undefined) return
    const current = this.hosts.getSnapshot()
    if (accepted.length === current.length && accepted.every((entry, index) => entry === current[index])) return
    this.hosts.set([...accepted])
  }
}
