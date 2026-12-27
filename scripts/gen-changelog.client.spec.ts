import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { main, render } from './gen-changelog.ts'

const root = resolve(import.meta.dirname, '..')
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

/** A scratch repository root holding the directories the generated paths need. */
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'abh-changelog-'))
  dirs.push(dir)
  mkdirSync(join(dir, 'apps/cli/config'), { recursive: true })
  return dir
}

describe('generated What\'s new files', () => {
  // Freshness lives in the test lane, like THIRD_PARTY_NOTICES.md: a release
  // entry or dictionary edit committed without regenerating fails here.
  it.each(render().map(file => [file.path, file.content] as const))('%s matches the What\'s new entries', (path, content) => {
    expect(readFileSync(resolve(root, path), 'utf8'), `stale ${path} — run \`pnpm run gen-changelog\``).toBe(content)
  })

  it('names every shipped release in both files, newest first', () => {
    const [changelog, notices] = render()
    const content = changelog!.content
    expect(content.indexOf('## 0.1.3 (2026-12-27)')).toBeGreaterThan(-1)
    expect(content.indexOf('## 0.1.3 (2026-12-27)')).toBeLessThan(content.indexOf('## 0.1.2 (2026-12-27)'))
    expect(content.indexOf('## 0.1.2 (2026-12-27)')).toBeLessThan(content.indexOf('## 0.1.1 (2026-12-08)'))
    expect(JSON.parse(notices!.content)).toEqual({
      '0.1.3': 'abh 0.1.3: 1 security fix, 1 change, 1 bug fix, see What\'s new in abh web',
      '0.1.2': 'abh 0.1.2: 2 security fixes, 1 change, see What\'s new in abh web',
      '0.1.1': 'abh 0.1.1: 13 security fixes, 4 changes, 7 bug fixes, see What\'s new in abh web',
    })
  })
})

describe('gen-changelog', () => {
  it('writes every generated file, and --check accepts them', () => {
    const base = scratch()
    expect(main([], base)).toBe(0)
    for (const file of render()) expect(readFileSync(join(base, file.path), 'utf8')).toBe(file.content)
    expect(main(['--check'], base)).toBe(0)
  })

  it('--check fails on drift and on a missing file, naming each stale file', () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const base = scratch()
    expect(main([], base)).toBe(0)
    writeFileSync(join(base, 'CHANGELOG.md'), `${render()[0]!.content}- a hand-edited line\n`)
    rmSync(join(base, 'apps/cli/config/update-notices.json'))
    expect(main(['--check'], base)).toBe(1)
    expect(report.mock.calls).toEqual([
      ['CHANGELOG.md is stale: run `pnpm run gen-changelog`.'],
      ['apps/cli/config/update-notices.json is stale: run `pnpm run gen-changelog`.'],
    ])
    expect(readFileSync(join(base, 'CHANGELOG.md'), 'utf8')).toContain('a hand-edited line')
  })
})
