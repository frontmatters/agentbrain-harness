// @vitest-environment jsdom
// Trusted image hosts (security audit 2026-12, finding ABH-05): the durable
// list, its live preference, and the General Settings row that edits it.
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import {
  bindSnapshotSelector, makeTranslate, stubSettingsScope,
} from '@agentbrain-harness/client-test-runtime'
import { createSnapshotStore, type SessionListState, type WorkspaceListState } from '@agentbrain-harness/client-runtime/client'
import {
  ConversationSettingsSchema, TRUSTED_IMAGE_HOSTS_FIELD, type ConversationSettings,
} from '../src/submission-settings.ts'
import { TrustedImageHostsPreference } from '../src/client/settings/trusted-image-hosts.ts'
import { TrustedImageHostsRow } from '../src/client/settings/TrustedImageHostsRow.tsx'
import type { TrustedImageHostsRowProps } from '../src/client/settings/TrustedImageHostsRow.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

describe('trustedImageHosts setting', () => {
  // Raw sections as a settings file holds them: unvalidated input.
  const resolve = (section: unknown) => ConversationSettingsSchema(section as ConversationSettings)

  it('defaults to an empty list and validates as a string array', () => {
    expect(resolve({})).toEqual({ busyEnter: 'queue', trustedImageHosts: [] })
    expect(resolve({ trustedImageHosts: ['example.com'] }).trustedImageHosts).toEqual(['example.com'])
    expect(() => resolve({ trustedImageHosts: 'example.com' })).toThrow()
    expect(() => resolve({ trustedImageHosts: [42] })).toThrow()
  })
})

describe('TrustedImageHostsPreference', () => {
  it('starts empty, adopts the Host list, and writes normalized additions and removals', () => {
    const stub = stubSettingsScope<ConversationSettings>()
    const preference = new TrustedImageHostsPreference(stub.scope)
    expect(preference.hosts.getSnapshot()).toEqual([])

    stub.publish({ status: 'ready', value: { busyEnter: 'queue', trustedImageHosts: ['cdn.test'] } })
    expect(preference.hosts.getSnapshot()).toEqual(['cdn.test'])
    expect(stub.set).not.toHaveBeenCalled()

    expect(preference.add('  *.Example.COM ')).toBe('added')
    expect(preference.hosts.getSnapshot()).toEqual(['cdn.test', 'example.com'])
    expect(stub.set).toHaveBeenLastCalledWith(TRUSTED_IMAGE_HOSTS_FIELD, ['cdn.test', 'example.com'])

    expect(preference.add('example.com')).toBe('exists')
    expect(preference.add('https://evil.test/x')).toBe('invalid')
    expect(preference.add('')).toBe('invalid')
    expect(preference.add('com')).toBe('invalid')
    expect(preference.add('bücher.de')).toBe('added')
    expect(stub.set).toHaveBeenLastCalledWith(TRUSTED_IMAGE_HOSTS_FIELD, ['cdn.test', 'example.com', 'xn--bcher-kva.de'])
    preference.remove('xn--bcher-kva.de')
    expect(preference.add('github.io')).toBe('invalid')
    expect(stub.set).toHaveBeenCalledTimes(3)

    preference.remove('cdn.test')
    expect(preference.hosts.getSnapshot()).toEqual(['example.com'])
    expect(stub.set).toHaveBeenLastCalledWith(TRUSTED_IMAGE_HOSTS_FIELD, ['example.com'])
    preference.remove('unknown.test')
    expect(stub.set).toHaveBeenCalledTimes(4)
  })

  it('stays process-local without a settings scope', () => {
    const preference = new TrustedImageHostsPreference()
    expect(preference.add('example.com')).toBe('added')
    expect(preference.hosts.getSnapshot()).toEqual(['example.com'])
  })
})

function emptySessions() {
  return bindSnapshotSelector(createSnapshotStore<SessionListState>({
    ids: [], byId: {}, current: undefined, phase: 'ready', subagentsByParent: {}, jobsBySession: {}, currentAddress: undefined,
  }))
}

function emptyWorkspaces() {
  return bindSnapshotSelector(createSnapshotStore<WorkspaceListState>({
    items: [], archivedSessionIds: [], state: 'idle', phase: 'ready', error: null,
    baselinesReady: true, recentWorkspaceId: undefined,
  }))
}

function mountRow() {
  const preference = new TrustedImageHostsPreference()
  const props: TrustedImageHostsRowProps = {
    useSessions: emptySessions(),
    useWorkspaces: emptyWorkspaces(),
    useTrustedImageHosts: bindSnapshotSelector(preference.hosts),
    addTrustedImageHost: input => preference.add(input),
    removeTrustedImageHost: (host) => { preference.remove(host) },
    t: makeTranslate(en),
  }
  render(<TrustedImageHostsRow {...props} />)
  return preference
}

describe('TrustedImageHostsRow', () => {
  it('adds a host from the field and removes it from the list', () => {
    const preference = mountRow()
    expect(screen.getByText('Trusted image hosts')).toBeTruthy()
    expect(screen.getByText('No trusted hosts yet')).toBeTruthy()
    const field = screen.getByRole('textbox', { name: 'Host, for example example.com' })
    const add = screen.getByRole('button', { name: 'Add' })
    expect((add as HTMLButtonElement).disabled).toBe(true)

    fireEvent.change(field, { target: { value: 'Example.com' } })
    fireEvent.click(add)
    expect(preference.hosts.getSnapshot()).toEqual(['example.com'])
    expect((field as HTMLInputElement).value).toBe('')
    const list = screen.getByRole('list', { name: 'Trusted image hosts' })
    expect(within(list).getByText('example.com')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Remove example.com' }))
    expect(preference.hosts.getSnapshot()).toEqual([])
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('keeps an invalid entry in the field with a hint until it is edited', () => {
    const preference = mountRow()
    const field = screen.getByRole('textbox', { name: 'Host, for example example.com' })
    fireEvent.change(field, { target: { value: 'https://example.com/a.png' } })
    fireEvent.submit(field.closest('form') as HTMLFormElement)
    expect(preference.hosts.getSnapshot()).toEqual([])
    expect(screen.getByRole('alert').textContent).toBe('Enter a host name only, like example.com')
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect((field as HTMLInputElement).value).toBe('https://example.com/a.png')

    fireEvent.change(field, { target: { value: 'example.com' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows the invalid-host hint for an entry too broad to trust', () => {
    const preference = mountRow()
    const field = screen.getByRole('textbox', { name: 'Host, for example example.com' })
    for (const broad of ['com', 'co.uk', 'github.io']) {
      fireEvent.change(field, { target: { value: broad } })
      fireEvent.submit(field.closest('form') as HTMLFormElement)
      expect(screen.getByRole('alert').textContent).toBe('Enter a host name only, like example.com')
    }
    expect(preference.hosts.getSnapshot()).toEqual([])
  })

  it('follows list changes made elsewhere', () => {
    const preference = mountRow()
    act(() => { preference.add('cdn.test') })
    expect(screen.getByText('cdn.test')).toBeTruthy()
  })
})
