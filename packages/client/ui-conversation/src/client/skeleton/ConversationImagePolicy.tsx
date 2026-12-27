/**
 * Remote-image policy for every conversation view (Chat, Trajectory, ...):
 * images from untrusted output (assistant markdown, tool and MCP results)
 * load on a click unless their host is in the owner's trusted list
 * (security audit 2026-12, finding ABH-05). Provided once around the view
 * ring, so each view reads the same Settings list and localized label
 * without a global singleton.
 */
import { useMemo } from 'react'
import type { ReactNode } from 'react'
import type { PropsLocale } from '@agentbrain-harness/client-ui-slots'
import { MarkdownImagePolicyProvider } from '@agentbrain-harness/client-ui-primitives'
import type { MarkdownImagePolicy } from '@agentbrain-harness/client-ui-primitives'
import type { ConversationSessionSlotProps } from '../contract/slots.ts'

/** Props: the trusted-host hook from the session inject face plus the locale seat. */
export type ConversationImagePolicyProps = PropsLocale<'conversation'> & {
  /** Persisted trusted-host list (Settings, General). */
  useTrustedImageHosts: ConversationSessionSlotProps['useTrustedImageHosts']
  children?: ReactNode
}

/**
 * Provide the remote-image policy to the conversation views below.
 * @param props - trusted-host hook, locale seat, and the views.
 * @returns the provider element.
 */
export function ConversationImagePolicy({ useTrustedImageHosts, t, children }: ConversationImagePolicyProps) {
  const trustedHosts = useTrustedImageHosts(hosts => hosts)
  // Stable per list and locale revision, so memoized markdown is not re-rendered needlessly.
  const policy = useMemo<MarkdownImagePolicy>(() => ({
    trustedHosts,
    loadLabel: host => t('image.loadRemote', { host }),
  }), [trustedHosts, t])
  return <MarkdownImagePolicyProvider policy={policy}>{children}</MarkdownImagePolicyProvider>
}
