import { describe, expect, it, vi } from 'vitest'
import { runNativeCommand } from '@agentbrain-harness/native-command'

const node = process.execPath

describe('runNativeCommand', () => {
  it('captures utf8 stdout and stderr on exit 0', async () => {
    const result = await runNativeCommand(
      node,
      ['-e', 'process.stdout.write("out✓"); process.stderr.write("err")'],
      new AbortController().signal,
    )
    expect(result).toEqual({ stdout: 'out✓', stderr: 'err' })
  })

  it('starts the child without provider credentials from the parent', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-parent')
    vi.stubEnv('ABH_LLM_API_KEY', 'sk-harness')
    vi.stubEnv('ABH_LLM_MODEL', 'chat')
    vi.stubEnv('ANTHROPIC_CUSTOM_HEADERS', 'Authorization: Bearer x')
    vi.stubEnv('NATIVE_COMMAND_PROBE', 'visible')
    try {
      const { stdout } = await runNativeCommand(
        node,
        ['-e', 'process.stdout.write(JSON.stringify(Object.keys(process.env)))'],
        new AbortController().signal,
      )
      const names = JSON.parse(stdout) as string[]
      expect(names.filter(name => /_API_KEY$|^ABH_LLM_|_CUSTOM_HEADERS$/i.test(name))).toEqual([])
      expect(names).toContain('NATIVE_COMMAND_PROBE')
      expect(names).toContain('PATH')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('rejects a non-zero exit with code, stdout, and stderr attached', async () => {
    const failure = await runNativeCommand(
      node,
      ['-e', 'process.stdout.write("partial"); process.stderr.write("boom"); process.exit(3)'],
      new AbortController().signal,
    ).then(() => { throw new Error('unexpected resolve') }, (error: unknown) => error)
    expect(failure).toMatchObject({ code: 3, stdout: 'partial', stderr: 'boom' })
    expect((failure as Error).cause).toBeInstanceOf(Error)
  })

  it('rejects a missing executable with the spawn ENOENT code', async () => {
    const failure = await runNativeCommand(
      'abh-definitely-missing-command',
      [],
      new AbortController().signal,
    ).then(() => { throw new Error('unexpected resolve') }, (error: unknown) => error)
    expect(failure).toMatchObject({ code: 'ENOENT' })
  })

  it('terminates the child when the signal aborts', async () => {
    const abort = new AbortController()
    const pending = runNativeCommand(node, ['-e', 'setTimeout(() => {}, 60_000)'], abort.signal)
    abort.abort()
    const failure = await pending.then(() => { throw new Error('unexpected resolve') }, (error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as { code?: unknown }).code).toBe('ABORT_ERR')
  })
})
