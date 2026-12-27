// @vitest-environment jsdom
/**
 * The panel's approval affordance: every model-requested run waits for one
 * decision about one Package, a host-only Package included, and the decision
 * offers no wider "future versions" grant.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CordisRunActivity } from '@agentbrain-harness/cordis-client-runner/client'
import type { SessionId } from '@agentbrain-harness/client-connection/client'
import { CordisPanel } from '../src/client/CordisPanel.tsx'
import type { CordisPanelProps } from '../src/client/CordisPanel.tsx'
import type { CordisInventorySnapshot } from '../src/client/inventory.ts'
import type {
  ApprovalRequestId, CordisDynamicPackageId, CordisDynamicPluginId, CordisDynamicPluginRunId,
} from '../src/client/events.ts'
import { en, nl } from '../src/client/locales.ts'

afterEach(cleanup)

const PLUGIN = 'watch-1' as CordisDynamicPluginId
const PACKAGE = 'pkg-1' as CordisDynamicPackageId
const REQUEST = 'rr-1' as ApprovalRequestId
const SESSION = 'session-1' as SessionId

/** A host-only Package the model asked to run, as the inventory and the runner report it. */
const HOST_ONLY: CordisInventorySnapshot = {
  read: true,
  removed: new Set(),
  rows: [{
    pluginId: PLUGIN,
    agentId: SESSION,
    packages: [{
      packageId: PACKAGE, name: 'Folder watch', purpose: 'watch a folder', hasHostHalf: true, hasClientHalf: false,
    }],
    nextPackageId: PACKAGE,
    latestRun: {
      pluginRunId: 'run-1' as CordisDynamicPluginRunId,
      packageId: PACKAGE,
      mode: 'run',
      status: 'awaiting-approval',
      approvalRequestId: REQUEST,
      requiresApproval: true,
      host: { status: 'pending', waitingFor: [] },
      client: { status: 'absent', waitingFor: [] },
    },
  }],
}

const AWAITING = new Map<CordisDynamicPluginId, CordisRunActivity>([[PLUGIN, {
  phase: 'awaiting-approval',
  requestId: REQUEST,
  agentId: SESSION,
  packageId: PACKAGE,
  mode: 'run',
  name: 'Folder watch',
  purpose: 'watch a folder',
}]])

/** A selector hook over one fixed snapshot. */
function fixed<T>(snapshot: T) {
  return <R,>(select: (value: T) => R): R => select(snapshot)
}

function renderPanel() {
  const onApprove = vi.fn((_requestId: ApprovalRequestId) => Promise.resolve())
  const onDecline = vi.fn((_requestId: ApprovalRequestId) => Promise.resolve())
  const props = {
    wide: true,
    useSessions: fixed({ current: SESSION }),
    useInventory: fixed(HOST_ONLY),
    useActiveRuns: fixed(AWAITING),
    useRunErrors: fixed(new Map()),
    useLoaded: fixed([]),
    useRenderFailures: fixed(new Map()),
    onApprove,
    onDecline,
    onRun: vi.fn(() => Promise.resolve()),
    onStop: vi.fn(() => Promise.resolve({ ok: true })),
    onRemove: vi.fn(() => Promise.resolve({ ok: true })),
    onRefresh: vi.fn(),
    t: (key: keyof typeof en) => en[key],
  } as unknown as CordisPanelProps
  render(<CordisPanel {...props} />)
  return { onApprove, onDecline }
}

describe('Cordis panel approvals', () => {
  it('offers approve and decline for a host-only request, and no future-versions grant', () => {
    renderPanel()

    // A newly discovered request opens the panel on its own.
    const row = document.querySelector(`[data-cordis-row="${PLUGIN}"]`)
    expect(row?.getAttribute('data-cordis-awaiting')).toBe('true')
    expect(document.querySelector(`[data-cordis-approve="${REQUEST}"]`)).not.toBeNull()
    expect(document.querySelector(`[data-cordis-decline="${REQUEST}"]`)).not.toBeNull()
    expect(document.querySelector('[data-cordis-approve-plugin]')).toBeNull()
    expect(screen.queryByLabelText(/future versions/i)).toBeNull()
  })

  it('shows each decision as visible text, which is also its accessible name', () => {
    renderPanel()

    const approve = screen.getByRole('button', { name: 'Allow this version' })
    const decline = screen.getByRole('button', { name: 'Decline' })
    expect(approve.textContent).toBe('Allow this version')
    expect(decline.textContent).toBe('Decline')
    expect(approve.getAttribute('data-cordis-approve')).toBe(REQUEST)
    expect(decline.getAttribute('data-cordis-decline')).toBe(REQUEST)
    // No hidden label diverging from the words on the button, and no icon-only control.
    for (const button of [approve, decline]) {
      expect(button.getAttribute('aria-label')).toBeNull()
      expect(button.getAttribute('type')).toBe('button')
    }
    // The only decisions offered are these two.
    const row = document.querySelector(`[data-cordis-row="${PLUGIN}"]`) as HTMLElement
    expect([...row.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Allow this version', 'Decline'])
  })

  it('uses the Dutch labels from the same keys', () => {
    expect(nl['action.approveOnce']).toBe('Deze versie toestaan')
    expect(nl['action.decline']).toBe('Weigeren')
  })

  it('declines exactly the requested Package', async () => {
    const { onDecline } = renderPanel()

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Decline' })) })

    expect(onDecline.mock.calls).toEqual([[REQUEST]])
  })

  it('approves exactly the requested Package', async () => {
    const { onApprove } = renderPanel()

    const approve = document.querySelector(`[data-cordis-approve="${REQUEST}"]`)
    if (approve === null) throw new Error('no approve control')
    await act(async () => { fireEvent.click(approve) })

    expect(onApprove.mock.calls).toEqual([[REQUEST]])
  })
})
