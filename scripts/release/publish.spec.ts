/** How the publish step reads a version's integrity from `npm view --json`. */

import { describe, expect, it } from 'vitest'
import { integrityFromView } from './publish.ts'

const INTEGRITY = 'sha512-wiU2/WFUe9JIsKsOmOZ3Qm4Ux1ByTNkEmNQNFtPUz/WvT8cYQSNYpqJHGf0W4lvUU4PBLMupTfwiivM9TlWnRQ=='

describe('integrityFromView', () => {
  it('reads the string npm 11 prints for one field of one version', () => {
    expect(integrityFromView(`"${INTEGRITY}"\n`, '@scope/pkg', '0.1.2')).toBe(INTEGRITY)
  })

  it('reads the one-element array npm 12 prints for the same query', () => {
    expect(integrityFromView(`[\n  "${INTEGRITY}"\n]\n`, '@scope/pkg', '0.1.2')).toBe(INTEGRITY)
  })

  it('refuses an answer that names no integrity, so a skip is never guessed', () => {
    for (const stdout of ['""', '[]', 'null', '{}', `["${INTEGRITY}", "${INTEGRITY}"]`, '[1]']) {
      expect(() => integrityFromView(stdout, '@scope/pkg', '0.1.2')).toThrow('registry reported no dist.integrity for @scope/pkg@0.1.2')
    }
  })
})
