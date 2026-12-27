import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  compareVersions, LAST_RUN_VERSION_FILENAME, printUpdateNotice, realUpdateNoticeDeps, type UpdateNoticeDeps,
} from '../src/update-notice.ts'

const LINE = 'abh 0.1.1: 13 security fixes, see What\'s new in abh web'
const NOTICES = JSON.stringify({ '0.1.1': LINE })

function mock(overrides: Partial<UpdateNoticeDeps> = {}) {
  const files = new Map<string, string>()
  const lines: string[] = []
  const deps: UpdateNoticeDeps = {
    home: '/home/.abh',
    version: '0.1.1',
    profile: 'web',
    args: [],
    notices: () => NOTICES,
    readFile: path => files.get(path),
    writeFile: (path, content) => { files.set(path, content) },
    isTTY: true,
    log: (line) => { lines.push(line) },
    ...overrides,
  }
  const record = join('/home/.abh', LAST_RUN_VERSION_FILENAME)
  return { deps, files, lines, record }
}

describe('printUpdateNotice', () => {
  it('prints the notice once after an update and records the running version', () => {
    const m = mock()
    m.files.set(m.record, '0.1.0-rc.12\n')
    printUpdateNotice(m.deps)
    expect(m.lines).toEqual([LINE])
    expect(m.files.get(m.record)).toBe('0.1.1\n')

    printUpdateNotice(m.deps)
    expect(m.lines).toHaveLength(1)
  })

  it('stays quiet on a first run and only records the version', () => {
    const m = mock()
    printUpdateNotice(m.deps)
    expect(m.lines).toEqual([])
    expect(m.files.get(m.record)).toBe('0.1.1\n')
  })

  it('records an update to a version without entries silently', () => {
    const m = mock({ version: '0.1.2' })
    m.files.set(m.record, '0.1.1\n')
    printUpdateNotice(m.deps)
    expect(m.lines).toEqual([])
    expect(m.files.get(m.record)).toBe('0.1.2\n')
  })

  it.each([
    ['the headless profile', { profile: 'headless' }],
    ['the ACP profile', { profile: 'acp' }],
    ['-h', { args: ['-h'] }],
    ['--help', { args: ['--port', '3080', '--help'] }],
  ] as const)('stays quiet and keeps the record for %s', (_name, overrides) => {
    const m = mock({ ...overrides, args: 'args' in overrides ? [...overrides.args] : [] })
    m.files.set(m.record, '0.1.0\n')
    printUpdateNotice(m.deps)
    expect(m.lines).toEqual([])
    expect(m.files.get(m.record)).toBe('0.1.0\n')
  })

  it('records a downgrade silently', () => {
    const m = mock({ version: '0.1.1' })
    m.files.set(m.record, '0.2.0\n')
    printUpdateNotice(m.deps)
    expect(m.lines).toEqual([])
    expect(m.files.get(m.record)).toBe('0.1.1\n')
  })

  it('treats an unparsable record as a first run', () => {
    for (const recorded of ['garbage\n', 'v0.1.0\n', '0..1\n', '\n']) {
      const m = mock()
      m.files.set(m.record, recorded)
      printUpdateNotice(m.deps)
      expect(m.lines).toEqual([])
      expect(m.files.get(m.record)).toBe('0.1.1\n')
    }
  })

  it('prints after an update from a release candidate of an older version', () => {
    const m = mock()
    m.files.set(m.record, '0.1.0-rc.12\n')
    printUpdateNotice(m.deps)
    expect(m.lines).toEqual([LINE])
  })

  it('leaves the record alone without a terminal, so the operator still sees the line later', () => {
    const m = mock({ isTTY: false })
    m.files.set(m.record, '0.1.0\n')
    printUpdateNotice(m.deps)
    expect(m.lines).toEqual([])
    expect(m.files.get(m.record)).toBe('0.1.0\n')
  })

  it('treats an unreadable notice table as no notice and still records the version', () => {
    for (const notices of [() => undefined, () => '{not json', () => '["0.1.1"]', () => '{"0.1.1": 3}']) {
      const m = mock({ notices })
      m.files.set(m.record, '0.1.0\n')
      printUpdateNotice(m.deps)
      expect(m.lines).toEqual([])
      expect(m.files.get(m.record)).toBe('0.1.1\n')
    }
  })

  it('never fails the launch when the record cannot be written', () => {
    const m = mock({ writeFile: () => { throw new Error('EACCES') } })
    m.files.set(m.record, '0.1.0\n')
    expect(() => { printUpdateNotice(m.deps) }).not.toThrow()
    expect(m.lines).toHaveLength(1)
  })
})

describe('compareVersions', () => {
  it.each([
    ['0.1.1', '0.1.0', 1],
    ['0.1.0', '0.1.1', -1],
    ['0.1.1', '0.1.1', 0],
    ['0.10.0', '0.9.9', 1],
    ['1.0', '1.0.0', 0],
    ['0.1.1', '0.1.1-rc.3', 1],
    ['0.1.1-rc.3', '0.1.1', -1],
    ['0.1.1-rc.10', '0.1.1-rc.9', 1],
    ['0.1.1-rc.2', '0.1.1-alpha.5', 1],
    ['0.1.1-rc', '0.1.1-rc.1', -1],
  ] as const)('%s vs %s -> %i', (a, b, expected) => {
    expect(compareVersions(a, b)).toBe(expected)
  })

  it('returns undefined for anything but dotted numeric versions', () => {
    for (const bad of ['', 'garbage', 'v1.0.0', '1..0', '1.0.0-', '1.0.0-rc..1', '-1.0']) {
      expect(compareVersions(bad, '1.0.0')).toBeUndefined()
      expect(compareVersions('1.0.0', bad)).toBeUndefined()
    }
  })
})

describe('realUpdateNoticeDeps', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('reads the shipped notice table and round-trips the record under a fresh home', () => {
    const home = join(mkdtempSync(join(tmpdir(), 'abh-notice-')), 'nested-home')
    dirs.push(home)
    const deps = realUpdateNoticeDeps({ version: '0.1.1', profile: 'web', args: [] }, { ABH_HOME: home })
    expect(deps.home).toBe(home)
    expect(deps.profile).toBe('web')
    expect(deps.isTTY).toBe(process.stdout.isTTY && process.stderr.isTTY)
    expect(JSON.parse(deps.notices()!)).toHaveProperty('0.1.1')
    const record = join(home, LAST_RUN_VERSION_FILENAME)
    expect(deps.readFile(record)).toBeUndefined()
    deps.writeFile(record, '0.1.1\n')
    expect(readFileSync(record, 'utf8')).toBe('0.1.1\n')
    expect(deps.readFile(record)).toBe('0.1.1\n')
    writeFileSync(record, '0.1.0\n')
    expect(deps.readFile(record)).toBe('0.1.0\n')
  })
})
