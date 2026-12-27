// @vitest-environment jsdom
// The What's new plugin end to end through the production slot renderer: the
// sidebar footer entry, its unread dot, the dialog, the durable seen mark,
// and locale switches.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { SlotTestRuntime, stubSettingsScope, type StubSettingsScope } from '@agentbrain-harness/client-test-runtime'
import { LocaleRuntime } from '@agentbrain-harness/client-locale/client'
import { en as commonEn, nl as commonNl } from '@agentbrain-harness/client-locale/src/locales/index.ts'
import { apply, inject } from '@agentbrain-harness/client-ui-whats-new/client'
import { RELEASES } from '../src/releases/index.ts'
import { en, nl } from '../src/locales.ts'
import { WHATS_NEW_SETTINGS_NAMESPACE, type WhatsNewSettings } from '../src/whats-new-settings.ts'

const SLOT = 'sidebar.footer.action'
const NEWEST = RELEASES[0]!.id

let runtime: SlotTestRuntime | undefined

afterEach(async () => {
  await runtime?.dispose()
  runtime = undefined
})

async function bench(initial: Partial<ReturnType<StubSettingsScope<WhatsNewSettings>['scope']['getSnapshot']>> = {
  status: 'ready', value: {}, writable: true, revision: 0,
}) {
  runtime = await SlotTestRuntime.create()
  const settings = stubSettingsScope<WhatsNewSettings>()
  const bound: string[] = []
  runtime.provide('settingsScope', {
    bind: (spec: { namespace: string }) => {
      bound.push(spec.namespace)
      return settings.scope
    },
  } as never)
  const locale = new LocaleRuntime(runtime.ctx)
  locale.register('common', { nl: commonNl, en: commonEn })
  locale.setLocale('en')
  runtime.provide('locale', locale)
  runtime.slots.installLocale(locale)
  settings.publish(initial)

  await runtime.declare({ [SLOT]: { kind: 'list', scope: 'root' } })
  const feature = await runtime.mount({ inject: [...inject], apply })
  const slot = runtime.renderSlot(SLOT, { wide: true })
  return { runtime, settings, locale, feature, slot, bound }
}

const dot = () => screen.queryByTestId('whats-new-dot')
const trigger = (name: RegExp | string) => screen.getByRole('button', { name })

describe('ui-whats-new apply', () => {
  it('seats one footer entry bound to its own settings namespace', async () => {
    const b = await bench()
    expect(inject).toEqual(['slots', 'locale', 'settingsScope'])
    expect(b.bound).toEqual([WHATS_NEW_SETTINGS_NAMESPACE])
    expect(b.runtime.slots.entries(SLOT).map(entry => entry.options)).toMatchObject([{ id: 'whats-new' }])
  })

  it('shows the dot while the newest release is unseen, and opening the dialog clears it and stores the id', async () => {
    const b = await bench()
    expect(dot()).not.toBeNull()
    fireEvent.click(trigger(en['trigger.unread']))

    const dialog = screen.getByRole('dialog', { name: en.title })
    expect(within(dialog).getByText(en['item.browserLogin'])).toBeTruthy()
    // Per release, newest first: one heading per kind, in the CHANGELOG order, each over its own list.
    const groups = within(dialog).getAllByRole('heading', { level: 4 })
    expect(groups.map(heading => heading.textContent)).toEqual([
      en['kind.security'], en['kind.changed'], en['kind.fix'],
      en['kind.security'], en['kind.changed'],
      en['kind.security'], en['kind.changed'], en['kind.fix'],
    ])
    const lists = within(dialog).getAllByRole('list')
    expect(lists.map(list => within(list).getAllByRole('listitem').length)).toEqual([1, 1, 1, 2, 1, 13, 4, 7])
    expect(within(lists[2]!).getByText(en['item.bwrapRoot'])).toBeTruthy()
    expect(within(lists[4]!).getByText(en['item.katexClasses'])).toBeTruthy()
    expect(within(lists[6]!).getByText(en['item.projectEnv'])).toBeTruthy()
    expect(within(dialog).getByText(en['release.2026-12-security-audit.note'])).toBeTruthy()
    expect(dot()).toBeNull()
    expect(b.settings.set).toHaveBeenCalledExactlyOnceWith('seen', NEWEST)

    // The Host accepts the write; the entry stays read after its echo.
    await act(async () => { b.settings.publish({ value: { seen: NEWEST }, revision: 1 }) })
    expect(dot()).toBeNull()
    expect(trigger(en.trigger).getAttribute('aria-label')).toBe(en.trigger)
  })

  it('closes from the close button, the footer button, and Escape', async () => {
    await bench()
    const open = () => { fireEvent.click(screen.getByRole('button', { name: /What's new/ })) }

    open()
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: commonEn.close })[0]!)
    expect(screen.queryByRole('dialog')).toBeNull()

    open()
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: commonEn.close })[1]!)
    expect(screen.queryByRole('dialog')).toBeNull()

    open()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('reports a failed seen write without bringing the dot back', async () => {
    const b = await bench()
    const failure = new Error('settings document is locked')
    b.settings.set.mockReturnValueOnce(Promise.reject(failure))
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      fireEvent.click(trigger(en['trigger.unread']))
      await vi.waitFor(() => {
        expect(report).toHaveBeenCalledWith('[ui-whats-new] storing the seen release failed:', failure)
      })
      expect(dot()).toBeNull()
    } finally {
      report.mockRestore()
    }
  })

  it('reads the stored seen mark: no dot when the Host already holds the newest id', async () => {
    const b = await bench({ status: 'ready', value: { seen: NEWEST }, writable: true, revision: 3 })
    expect(dot()).toBeNull()
    fireEvent.click(trigger(en.trigger))
    expect(b.settings.set).not.toHaveBeenCalled()

  })

  it('shows the dot again when the stored id is an older release', async () => {
    await bench({ status: 'ready', value: { seen: 'an-older-release' }, writable: true, revision: 3 })
    expect(dot()).not.toBeNull()
  })

  it('shows no dot while the Host answer is still loading', async () => {
    const b = await bench({ status: 'loading' })
    expect(dot()).toBeNull()
    await act(async () => { b.settings.publish({ status: 'ready', value: {}, writable: true, revision: 0 }) })
    expect(dot()).not.toBeNull()
  })

  it('keeps the seen mark process-local where the scope cannot store it', async () => {
    const b = await bench({ status: 'unavailable', mode: 'memory', writable: false })
    expect(dot()).not.toBeNull()
    fireEvent.click(trigger(en['trigger.unread']))
    expect(dot()).toBeNull()
    expect(b.settings.set).not.toHaveBeenCalled()
  })

  it('switches every string with the locale', async () => {
    const b = await bench()
    expect(trigger(en['trigger.unread'])).toBeTruthy()
    expect(screen.getByText(en.trigger)).toBeTruthy()

    await act(async () => { b.locale.setLocale('nl') })
    fireEvent.click(trigger(nl['trigger.unread']))
    const dialog = screen.getByRole('dialog', { name: nl.title })
    expect(within(dialog).getByText(nl['item.corruptSession'])).toBeTruthy()
    expect(within(dialog).getByText(nl['release.2026-12-security-audit.title'])).toBeTruthy()
    expect(within(dialog).getByText(/^Versie 0\.1\.1/)).toBeTruthy()
    expect(within(dialog).getAllByRole('button', { name: commonNl.close })).toHaveLength(2)
    expect(within(dialog).getAllByRole('heading', { level: 4 }).map(heading => heading.textContent))
      .toEqual([
        nl['kind.security'], nl['kind.changed'], nl['kind.fix'],
        nl['kind.security'], nl['kind.changed'],
        nl['kind.security'], nl['kind.changed'], nl['kind.fix'],
      ])

    await act(async () => { b.locale.setLocale('en') })
    expect(within(dialog).getByText(en['item.corruptSession'])).toBeTruthy()
  })

  it('renders the collapsed rail as an icon button with the same accessible name', async () => {
    const b = await bench()
    b.slot.update({ wide: false })
    expect(screen.queryByText(en.trigger)).toBeNull()
    expect(trigger(en['trigger.unread'])).toBeTruthy()
    expect(dot()).not.toBeNull()
  })

  it('withdraws the entry and stops following the scope on dispose', async () => {
    const b = await bench()
    expect(b.settings.listenerCount()).toBe(1)
    await b.feature.dispose()
    expect(b.runtime.slots.entries(SLOT)).toHaveLength(0)
    expect(b.settings.listenerCount()).toBe(0)
  })
})
