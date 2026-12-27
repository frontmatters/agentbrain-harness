/** Kind order and headings shared by the dialog and the generated changelog. */

import type { WhatsNewKey } from './locales.ts'
import type { WhatsNewKind } from './releases/types.ts'

/** Group order inside one release, in the dialog, the changelog, and the CLI count. */
export const KIND_ORDER: readonly WhatsNewKind[] = ['security', 'changed', 'feature', 'fix']

/** Dictionary key of each kind's group heading. */
export const KIND_LABEL = {
  security: 'kind.security',
  changed: 'kind.changed',
  feature: 'kind.feature',
  fix: 'kind.fix',
} as const satisfies Record<WhatsNewKind, WhatsNewKey>
