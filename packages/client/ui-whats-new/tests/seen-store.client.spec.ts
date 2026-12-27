import { describe, expect, it, vi } from 'vitest'
import { stubSettingsScope } from '@agentbrain-harness/client-test-runtime'
import { WhatsNewSeenController } from '../src/client/seen-store.ts'
import type { WhatsNewSettings } from '../src/whats-new-settings.ts'

function controller(newest: string | undefined) {
  const settings = stubSettingsScope<WhatsNewSettings>()
  const seen = new WhatsNewSeenController(settings.scope, newest)
  seen.follow()
  return { settings, seen, unread: () => seen.store.getSnapshot().unread }
}

describe('WhatsNewSeenController', () => {
  it('never shows a dot for an empty release list, and opening writes nothing', async () => {
    const c = controller(undefined)
    c.settings.publish({ status: 'ready', value: {}, writable: true })
    expect(c.unread()).toBe(false)
    await c.seen.markSeen()
    expect(c.settings.set).not.toHaveBeenCalled()
  })

  it('follows the scope once however often follow is called', () => {
    const c = controller('r2')
    c.seen.follow()
    expect(c.settings.listenerCount()).toBe(1)
    c.seen.dispose()
    c.seen.dispose()
    expect(c.settings.listenerCount()).toBe(0)
  })

  it('treats an unavailable Host section as unread and keeps the mark local', async () => {
    const c = controller('r2')
    c.settings.publish({ status: 'unavailable', mode: 'host' })
    expect(c.unread()).toBe(true)
    await c.seen.markSeen()
    expect(c.unread()).toBe(false)
    expect(c.settings.set).not.toHaveBeenCalled()
  })

  it('does not write to a read-only document but still clears the dot for this page', async () => {
    const c = controller('r2')
    c.settings.publish({ status: 'ready', value: {}, writable: false })
    await c.seen.markSeen()
    expect(c.unread()).toBe(false)
    expect(c.settings.set).not.toHaveBeenCalled()
  })

  it('writes the newest id once, and only while it is unread', async () => {
    const c = controller('r2')
    c.settings.publish({ status: 'ready', value: { seen: 'r1' }, writable: true })
    expect(c.unread()).toBe(true)
    await c.seen.markSeen()
    await c.seen.markSeen()
    expect(c.settings.set).toHaveBeenCalledExactlyOnceWith('seen', 'r2')
  })
  it('keeps a mark made while the Host is still loading and writes it once the scope is ready', async () => {
    const c = controller('r2')
    expect(c.unread()).toBe(false)
    await c.seen.markSeen()
    expect(c.settings.set).not.toHaveBeenCalled()

    c.settings.publish({ status: 'ready', value: {}, writable: true })
    expect(c.unread()).toBe(false)
    expect(c.settings.set).toHaveBeenCalledExactlyOnceWith('seen', 'r2')

    c.settings.publish({ value: { seen: 'r2' }, revision: 1 })
    c.settings.publish({ revision: 2 })
    expect(c.settings.set).toHaveBeenCalledOnce()
  })

  it('does not write a mark the Host already holds', async () => {
    const c = controller('r2')
    await c.seen.markSeen()
    c.settings.publish({ status: 'ready', value: { seen: 'r2' }, writable: true })
    expect(c.settings.set).not.toHaveBeenCalled()
  })
  it('reports a deferred write that fails, keeping the dot cleared for this page', async () => {
    const c = controller('r2')
    await c.seen.markSeen()
    const failure = new Error('stale revision')
    c.settings.set.mockReturnValueOnce(Promise.reject(failure))
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      c.settings.publish({ status: 'ready', value: {}, writable: true })
      await vi.waitFor(() => {
        expect(report).toHaveBeenCalledWith('[ui-whats-new] storing the seen release failed:', failure)
      })
      expect(c.unread()).toBe(false)
    } finally {
      report.mockRestore()
    }
  })
})
