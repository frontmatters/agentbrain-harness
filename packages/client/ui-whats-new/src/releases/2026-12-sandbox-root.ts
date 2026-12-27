/** 0.1.3: the Linux sandbox as root in a container, and a release published from CI again. */

import type { WhatsNewRelease } from './types.ts'

/** Release entry for 0.1.3. */
export const sandboxRoot202612: WhatsNewRelease = {
  id: '2026-12-sandbox-root',
  version: '0.1.3',
  date: '2026-12-27',
  titleKey: 'release.2026-12-sandbox-root.title',
  noteKey: 'release.2026-12-sandbox-root.note',
  items: [
    { kind: 'fix', key: 'item.bwrapRoot' },
    { kind: 'changed', key: 'item.bwrapUserNamespace' },
    { kind: 'security', key: 'item.provenanceAgain' },
  ],
}
