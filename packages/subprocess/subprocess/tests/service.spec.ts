import { describe, expect, it, vi } from 'vitest'
import { PassThrough } from 'node:stream'
import { Context } from '@agentbrain-harness/cordis'
import { scrubbedParentEnv, SubprocessRuntime } from '@agentbrain-harness/subprocess'
import type {
  SubprocessHandle,
  SubprocessOutputRead,
  SubprocessSpawnSpec,
  SubprocessTerminalHandle,
  SubprocessTerminalSpawnSpec,
} from '@agentbrain-harness/subprocess'

/**
 * Minimal concrete service: a hand-built handle. The seam is spawn-only —
 * defaulting, shell semantics, and deadlines belong to callers — so this stub
 * is all an implementation owes the abstract class.
 */
class StubSubprocessRuntime extends SubprocessRuntime {
  async resolveExecutable(command: string): Promise<string> {
    return `/bin/${command}`
  }

  spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    const read: SubprocessOutputRead = { text: '', nextOffset: 0, lossy: false }
    const collected = spec.stdio.stdout !== 'pipe' && spec.stdio.stdout !== 'inherit'
      ? { stdout: { readFrom: () => read } }
      : {}
    return {
      pid: spec.argv.length,
      stdin: undefined,
      stdout: undefined,
      stderr: undefined,
      collected,
      done: Promise.resolve({ exitCode: 0, signal: null }),
      terminate: () => {},
      waitForExit: () => Promise.resolve(true),
    }
  }

  async spawnTerminal(spec: SubprocessTerminalSpawnSpec): Promise<SubprocessTerminalHandle> {
    return {
      pid: spec.argv.length,
      output: new PassThrough(),
      done: Promise.resolve({ exitCode: 0, signal: null }),
      write: async () => {},
      inspectForeground: async () => ({ processGroupId: 1, inputWaiting: true }),
      signalForeground: async () => 1,
      terminate: async () => {},
    }
  }
}

describe('SubprocessRuntime seam', () => {
  it('a concrete subclass registers as ctx.subprocess and serves the abstract API', async () => {
    const ctx = new Context()
    await ctx.plugin(StubSubprocessRuntime)
    const handle = ctx.subprocess.spawn({
      argv: ['true'],
      cwd: '/stub',
      stdio: { stdin: 'ignore', stdout: { maxBytes: 1 }, stderr: 'inherit' },
      graceMs: 1,
    })
    expect(handle.pid).toBe(1)
    expect(handle.collected.stdout!.readFrom(0)).toEqual({ text: '', nextOffset: 0, lossy: false })
    handle.terminate()
    await expect(handle.waitForExit()).resolves.toBe(true)
    const outcome = await handle.done
    expect(outcome.exitCode).toBe(0)
  })

  it('loading a second implementation throws (one subprocess service per context — cordis standard)', async () => {
    const ctx = new Context()
    await ctx.plugin(StubSubprocessRuntime)
    class SecondService extends StubSubprocessRuntime {}
    await expect(ctx.plugin(SecondService)).rejects.toThrow(/service "subprocess" has been registered/)
  })

  it('scrubbedParentEnv drops provider credentials, credential-shaped names and credential-bearing URLs but keeps plain endpoints', () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-parent')
    vi.stubEnv('ABH_LLM_API_KEY', 'sk-harness')
    vi.stubEnv('ANTHROPIC_CUSTOM_HEADERS', 'Authorization: Bearer x')
    vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', 'http://localhost:4318')
    vi.stubEnv('DATABASE_URL', 'postgres://u:p@h/db')
    vi.stubEnv('GH_PAT', 'ghp_x')
    vi.stubEnv('DB_PASSWD', 'x')
    vi.stubEnv('LANG', 'en_US.UTF-8')
    vi.stubEnv('TERM', 'xterm')
    vi.stubEnv('PWD', '/work')
    try {
      const env = scrubbedParentEnv()
      for (const name of ['OPENAI_API_KEY', 'ABH_LLM_API_KEY', 'ANTHROPIC_CUSTOM_HEADERS', 'DATABASE_URL', 'GH_PAT', 'DB_PASSWD']) {
        expect(env[name], name).toBeUndefined()
      }
      expect(env.LANG).toBe('en_US.UTF-8')
      expect(env.TERM).toBe('xterm')
      expect(env.PWD).toBe('/work')
      expect(env.OTEL_EXPORTER_OTLP_ENDPOINT).toBe('http://localhost:4318')
      expect(env.PATH).toBeDefined()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('scrubbedParentEnv drops credential-shaped and ABH_ names (case-insensitively) but keeps PATH', () => {
    process.env.ABH_SCRUB_PROBE = 'stale'
    process.env.abh_scrub_probe_lower = 'stale'
    process.env.SCRUB_PROBE_TOKEN = 'secret'
    process.env.SCRUB_PROBE_PASSWORD = 'secret'
    process.env.SCRUB_PROBE_PLAIN = 'visible'
    try {
      const env = scrubbedParentEnv()
      expect(env.ABH_SCRUB_PROBE).toBeUndefined()
      expect(env.abh_scrub_probe_lower).toBeUndefined()
      expect(env.SCRUB_PROBE_TOKEN).toBeUndefined()
      expect(env.SCRUB_PROBE_PASSWORD).toBeUndefined()
      expect(env.SCRUB_PROBE_PLAIN).toBe('visible')
      expect(env.PATH).toBeDefined()
    } finally {
      delete process.env.ABH_SCRUB_PROBE
      delete process.env.abh_scrub_probe_lower
      delete process.env.SCRUB_PROBE_TOKEN
      delete process.env.SCRUB_PROBE_PASSWORD
      delete process.env.SCRUB_PROBE_PLAIN
    }
  })
})
