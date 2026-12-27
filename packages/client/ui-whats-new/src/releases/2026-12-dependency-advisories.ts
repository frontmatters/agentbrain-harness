/** 0.1.2: the dependency advisories fixed after the security audit. */

import type { WhatsNewRelease } from './types.ts'

/** Release entry for 0.1.2, the first npm release after 0.1.0-rc.12. */
export const dependencyAdvisories202612: WhatsNewRelease = {
  id: '2026-12-dependency-advisories',
  version: '0.1.2',
  date: '2026-12-27',
  titleKey: 'release.2026-12-dependency-advisories.title',
  noteKey: 'release.2026-12-dependency-advisories.note',
  items: [
    { kind: 'security', key: 'item.katexTrust' },
    { kind: 'security', key: 'item.dependencyAudit' },
    { kind: 'changed', key: 'item.katexClasses' },
  ],
}
