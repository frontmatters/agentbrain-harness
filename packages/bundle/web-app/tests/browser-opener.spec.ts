/**
 * The real default-browser helper: a spawned Node process running the shipped
 * opener program over a stubbed `open` module and a real stdin pipe. The launch
 * URL carries a full-API credential, so it must arrive on stdin and never in
 * the helper's argv, where a same-user process listing would show it.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { internals } from '../src/index.ts'

const shippedOpener = internals.openerModule
let dir: string

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'abh-browser-opener-')) })
afterEach(() => {
  internals.openerModule = shippedOpener
  rmSync(dir, { recursive: true, force: true })
})

/** Write one opener stub module and point the helper at it. */
function stubOpener(source: string): void {
  const path = join(dir, 'open.mjs')
  writeFileSync(path, source)
  internals.openerModule = pathToFileURL(path).href
}

describe('browser opener helper', () => {
  it('receives the launch URL on stdin and keeps it out of its argv', async () => {
    const record = join(dir, 'record.json')
    stubOpener(`
import { writeFileSync } from 'node:fs'
export default async function open(url) {
  writeFileSync(${JSON.stringify(record)}, JSON.stringify({ url, argv: process.argv, execArgv: process.execArgv }))
  return { exitCode: 0 }
}
`)
    const launchUrl = new URL('http://127.0.0.1:4567/')
    launchUrl.searchParams.set('token', 'fixture-launch-value-for-argv-probe')

    await internals.openBrowser(launchUrl.href)

    const seen = JSON.parse(readFileSync(record, 'utf8')) as { url: string; argv: string[]; execArgv: string[] }
    expect(seen.url).toBe(launchUrl.href)
    const commandLine = [...seen.execArgv, ...seen.argv].join(' ')
    expect(commandLine).not.toContain('fixture-launch-value-for-argv-probe')
    expect(commandLine).not.toContain('127.0.0.1:4567')
  })

  it('reports a helper that exits before reading stdin, without an unhandled broken pipe', async () => {
    // The helper dies while loading the opener, before it reads stdin; a large
    // URL makes the parent's pending write fail with EPIPE.
    stubOpener('process.exit(7)\n')
    const launchUrl = new URL('http://127.0.0.1:4567/')
    launchUrl.searchParams.set('pad', 'x'.repeat(4 * 1024 * 1024))

    await expect(internals.openBrowser(launchUrl.href)).rejects.toThrow('browser launcher exited with code 7')
  })

  it('fails loud when stdin closes without a URL', async () => {
    stubOpener('export default async function open() { throw new Error("must not be called") }\n')

    await expect(internals.openBrowser('')).rejects.toThrow('browser opener received no URL on stdin')
  })
})
