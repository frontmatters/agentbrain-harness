// @vitest-environment jsdom
// The conversation-level remote-image policy (security audit 2026-12,
// finding ABH-05): every view under the session (Chat markdown, Trajectory
// tool images) reads the Settings trusted-host list and the localized label
// from one provider.
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@agentbrain-harness/client-test-runtime'
import { createSnapshotStore } from '@agentbrain-harness/client-runtime/client'
import { MarkdownText, RemoteImage } from '@agentbrain-harness/client-ui-primitives'
import { nl as commonNl } from '@agentbrain-harness/client-locale/src/locales/nl.ts'
import { ConversationImagePolicy } from '../src/client/skeleton/ConversationImagePolicy.tsx'
import { nl } from '../src/client/locales.ts'

afterEach(cleanup)

const SRC = 'https://img.example.com/c.png?d=secret'

function remote(): HTMLImageElement[] {
  return [...document.querySelectorAll('img')].filter(image => image.getAttribute('src') === SRC)
}

describe('ConversationImagePolicy', () => {
  it('gates markdown and tool images with the localized label and follows the Settings list live', () => {
    const hosts = createSnapshotStore<readonly string[]>([])
    render(
      <ConversationImagePolicy useTrustedImageHosts={bindSnapshotSelector(hosts)} t={makeTranslate(nl, commonNl)}>
        <MarkdownText text={`![chart](${SRC})`} />
        <RemoteImage src={SRC} alt="tool image" />
      </ConversationImagePolicy>,
    )
    expect(remote()).toEqual([])
    // Dutch source dictionary: both views use the conversation label.
    expect(screen.getAllByRole('button', { name: /Afbeelding laden van img\.example\.com/ })).toHaveLength(2)

    act(() => { hosts.set(['example.com']) })
    expect(remote()).toHaveLength(2)
    expect(screen.queryByRole('button', { name: /Afbeelding laden/ })).toBeNull()
  })
})
