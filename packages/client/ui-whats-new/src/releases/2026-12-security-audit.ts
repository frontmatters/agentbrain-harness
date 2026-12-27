/** The 2026-12 security audit: every user-visible outcome of the audit branch. */

import type { WhatsNewRelease } from './types.ts'

/**
 * Release entry for the security audit. It carries 0.1.1, the version every
 * package already has (npm holds only 0.1.0 release candidates); the note
 * says that 0.1.1 also contains earlier, unlisted changes.
 */
export const securityAudit202612: WhatsNewRelease = {
  id: '2026-12-security-audit',
  version: '0.1.1',
  date: '2026-12-08',
  titleKey: 'release.2026-12-security-audit.title',
  noteKey: 'release.2026-12-security-audit.note',
  items: [
    { kind: 'security', key: 'item.browserLogin' },
    { kind: 'security', key: 'item.sandboxSecrets' },
    { kind: 'security', key: 'item.sandboxPid' },
    { kind: 'security', key: 'item.runCodeApproval' },
    { kind: 'security', key: 'item.cordisApproval' },
    { kind: 'security', key: 'item.remoteImages' },
    { kind: 'security', key: 'item.providerEnv' },
    { kind: 'security', key: 'item.noFraming' },
    { kind: 'security', key: 'item.bashHistory' },
    { kind: 'security', key: 'item.pwshQuotes' },
    { kind: 'security', key: 'item.dependencyFloors' },
    { kind: 'security', key: 'item.pnpmPolicy' },
    { kind: 'security', key: 'item.ciPinned' },
    { kind: 'changed', key: 'item.sandboxBreaks' },
    { kind: 'changed', key: 'item.headlessCordis' },
    { kind: 'changed', key: 'item.projectEnv' },
    { kind: 'changed', key: 'item.sdkDefaultRoute' },
    { kind: 'fix', key: 'item.cookieLockout' },
    { kind: 'fix', key: 'item.settingsPhone' },
    { kind: 'fix', key: 'item.cordisButtons' },
    { kind: 'fix', key: 'item.watcherClose' },
    { kind: 'fix', key: 'item.staleLock' },
    { kind: 'fix', key: 'item.corruptSession' },
    { kind: 'fix', key: 'item.pythonSdk' },
  ],
}
