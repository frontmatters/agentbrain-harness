/**
 * The one source of What's new entries, newest first. The browser dialog, the
 * sidebar unread dot, the CLI update line, and the generated `CHANGELOG.md`
 * all read this list. Add a release as its own file in this directory, put it
 * at the head of {@link RELEASES}, add its keys to both dictionaries in
 * `../locales.ts`, and run `pnpm run gen-changelog`.
 */

import { dependencyAdvisories202612 } from './2026-12-dependency-advisories.ts'
import { sandboxRoot202612 } from './2026-12-sandbox-root.ts'
import { securityAudit202612 } from './2026-12-security-audit.ts'
import type { WhatsNewRelease } from './types.ts'

export type { WhatsNewItem, WhatsNewKind, WhatsNewRelease } from './types.ts'

/** Every release, newest first. */
export const RELEASES: readonly WhatsNewRelease[] = [
  sandboxRoot202612,
  dependencyAdvisories202612,
  securityAudit202612,
]
