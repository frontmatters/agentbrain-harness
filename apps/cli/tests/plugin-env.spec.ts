/**
 * `abh plugin` forwards to pnpm, which runs plugin lifecycle scripts; those
 * must not inherit provider keys. A fake `pnpm` first on PATH records the
 * environment it was started with.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveProfileDir } from '@agentbrain-harness/app-boot'
import { runPlugin } from '../src/plugin.ts'

describe.skipIf(process.platform === 'win32')('runPlugin environment', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

  it('runs pnpm with the scrubbed environment', () => {
    const root = mkdtempSync(join(tmpdir(), 'abh-plugin-env-'))
    const bin = join(root, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'pnpm'), '#!/bin/sh\nenv > "$PWD/pnpm-env.txt"\nexit 3\n')
    chmodSync(join(bin, 'pnpm'), 0o755)
    vi.stubEnv('ABH_HOME', join(root, 'home'))
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`)
    vi.stubEnv('OPENAI_API_KEY', 'sk-parent')
    vi.stubEnv('ABH_LLM_API_KEY', 'sk-harness')
    vi.stubEnv('KIMI_OAUTH_HOST', 'auth.example')
    vi.stubEnv('PLUGIN_ENV_PROBE', 'visible')
    vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    expect(runPlugin('envprobe', ['add', 'some-plugin'])).toBe(3)
    const names = readFileSync(join(resolveProfileDir('envprobe', join(root, 'home')), 'pnpm-env.txt'), 'utf8')
      .split('\n').map(line => line.split('=')[0]!)
    expect(names.filter(name => /_API_KEY$|^ABH_|_OAUTH_HOST$/i.test(name))).toEqual([])
    expect(names).toContain('PLUGIN_ENV_PROBE')
    expect(names).toContain('PATH')
    expect(names).toContain('HOME')
  })
})
