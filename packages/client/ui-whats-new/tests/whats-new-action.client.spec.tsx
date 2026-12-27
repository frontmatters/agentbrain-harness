// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@agentbrain-harness/client-test-runtime'
import { createSnapshotStore } from '@agentbrain-harness/client-runtime/client'
import { en as commonEn } from '@agentbrain-harness/client-locale/src/locales/index.ts'
import { WhatsNewAction, type WhatsNewActionProps } from '../src/client/WhatsNewAction.tsx'
import type { WhatsNewSeenState } from '../src/client/seen-store.ts'
import { en } from '../src/locales.ts'

afterEach(() => { cleanup() })

const neverHook = (() => { throw new Error('the entry must not read global hooks') }) as never

describe('WhatsNewAction', () => {
  it('heads an untitled release with its version and lists releases in the given order', () => {
    const seen = createSnapshotStore<WhatsNewSeenState>({ unread: false })
    render(
      <WhatsNewAction
        wide
        useSessions={neverHook}
        useWorkspaces={neverHook}
        useSeen={bindSnapshotSelector(seen)}
        onOpen={() => {}}
        t={makeTranslate(en, commonEn) as WhatsNewActionProps['t']}
        releases={[
          { id: 'r2', version: '0.2.0', date: '2027-02-01', items: [{ kind: 'feature', key: 'item.remoteImages' }] },
          { id: 'r1', version: '0.1.9', date: '2027-01-01', items: [{ kind: 'fix', key: 'item.staleLock' }] },
        ]}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: en.trigger }))
    const headings = within(screen.getByRole('dialog')).getAllByRole('heading', { level: 3 })
    expect(headings.map(heading => heading.textContent)).toEqual(['Version 0.2.0', 'Version 0.1.9'])
    expect(within(screen.getByRole('dialog')).getAllByRole('heading', { level: 4 }).map(heading => heading.textContent))
      .toEqual([en['kind.feature'], en['kind.fix']])
    expect(screen.getByText('2027-02-01').getAttribute('datetime')).toBe('2027-02-01')
  })
})
