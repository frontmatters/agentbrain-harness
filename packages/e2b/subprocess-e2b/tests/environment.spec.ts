import { describe, expect, it } from 'vitest'
import { bootstrapEnvironment, scrubRemoteEnvironment } from '../src/environment.ts'

const RAW = [
  'PATH=/usr/bin',
  'DATABASE_URL=postgres://u:p@h/db',
  'OPENAI_API_KEY=sk-remote',
  'ABH_STALE=old',
  'GIT_AUTHOR_NAME=Me',
  'OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318',
  '',
].join('\0')

describe('remote environment scrub', () => {
  it('drops what the shared child rule withholds, by name and by value', () => {
    const kept = scrubRemoteEnvironment(RAW)
    expect([...kept.keys()]).toEqual(['PATH', 'GIT_AUTHOR_NAME', 'OTEL_EXPORTER_OTLP_ENDPOINT'])
  })

  it('blanks the same names for the bootstrap login shell', () => {
    expect(bootstrapEnvironment(RAW)).toEqual({ TERM: 'dumb', DATABASE_URL: '', OPENAI_API_KEY: '', ABH_STALE: '' })
  })
})
