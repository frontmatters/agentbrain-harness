import { afterEach, describe, expect, it, vi } from 'vitest'
import { dialogWorkerEnv } from '../src/win32-dialog-host.ts'

describe('dialogWorkerEnv', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  it('starts the dialog child from the scrubbed environment plus its title', () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-parent')
    vi.stubEnv('ABH_LLM_API_KEY', 'sk-harness')
    vi.stubEnv('ABH_LLM_MODEL', 'chat')
    vi.stubEnv('DATABASE_URL', 'postgres://u:p@h/db')
    vi.stubEnv('DIALOG_ENV_PROBE', 'visible')
    const env = dialogWorkerEnv('Choose a workspace')
    expect(Object.keys(env).filter(name => /_API_KEY$|^ABH_LLM_|^DATABASE_URL$/i.test(name))).toEqual([])
    expect(env.ABH_DIALOG_TITLE).toBe('Choose a workspace')
    expect(env.DIALOG_ENV_PROBE).toBe('visible')
    expect(env.PATH).toBe(process.env.PATH)
  })
})
