import { Context } from '@agentbrain-harness/cordis'
import { describe, expect, it } from 'vitest'
import { SettingsProvider, settingsNamespace, type SettingsNamespace } from '@agentbrain-harness/settings'
import { apply, WHATS_NEW_SETTINGS_NAMESPACE } from '@agentbrain-harness/client-ui-whats-new'

class MemorySettings extends SettingsProvider {
  readonly writable = true
  protected load(): Promise<Record<string, unknown>> { return Promise.resolve({}) }
  protected persist(_ns: SettingsNamespace, _section: Record<string, unknown>): Promise<void> {
    return Promise.resolve()
  }
}

describe('ui-whats-new host', () => {
  it('registers the seen mark with the Host settings lifecycle', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySettings).await()
    const fiber = ctx.plugin({ apply })
    await fiber.await()
    const ns = settingsNamespace(WHATS_NEW_SETTINGS_NAMESPACE)
    expect(ctx.settings.get(ns)).toEqual({})
    await ctx.settings.update(ns, { seen: '2026-12-security-audit' })
    expect(ctx.settings.get(ns)).toEqual({ seen: '2026-12-security-audit' })
    await expect(ctx.settings.update(ns, { seen: 42 })).rejects.toThrow()
    await fiber.dispose()
    expect(ctx.settings.describe().map(row => row.ns)).not.toContain(ns)
  })
})
