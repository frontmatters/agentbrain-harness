/**
 * The HMR events channel behind the real Host Connection: its first frame is
 * the boot graph that index.html only hands to a signed-in browser, so it
 * passes the same Host/Origin fence and browser session as `/api`.
 */
import { createServer, request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@agentbrain-harness/cordis'
import { describe, expect, it } from 'vitest'
import type { WebRoute, WebServer } from '@agentbrain-harness/host-webserver'
import type { CredentialProvider, CredentialRecord } from '@agentbrain-harness/credentials'
import * as Connection from '@agentbrain-harness/client-connection'
import type { HostConnectionHandle } from '@agentbrain-harness/client-connection'

/** The slice of the HMR node half this spec drives. */
interface HmrNodeHalf {
  readonly apply: (ctx: Context, config: { pollIntervalMs?: number }) => void
  readonly Config: unknown
  readonly EVENTS_ENDPOINT: string
  readonly inject: readonly string[]
}

// A non-literal specifier keeps the Host typecheck aggregate from pulling the
// Client package's sources into its program; Vitest still loads the real module.
const HMR_SOURCE = new URL('../src/index.ts', import.meta.url).href
const { apply, Config, EVENTS_ENDPOINT, inject } = await import(HMR_SOURCE) as HmrNodeHalf

const POLL_MS = 20

/** Empty plugin table: the channel only needs a graph to announce. */
const emptyClientModules = {
  graph: () => ({ rev: 'r', entries: [] }),
  clientPath: () => undefined,
  rebuilt: () => 'r',
  onRebuilt: () => () => {},
  onGraphChanged: () => () => {},
}

/** Route-recording webServer double (Connection registers `/api`, HMR its events route). */
function fakeHttpServer(routes: WebRoute[]): WebServer {
  const fake: Pick<WebServer, 'register' | 'registerUpgrade' | 'tapIndex' | 'port'> = {
    register(route) {
      routes.push(route)
      return () => { routes.splice(routes.indexOf(route), 1) }
    },
    registerUpgrade: () => () => {},
    tapIndex: () => () => {},
    port: 0,
  }
  return fake as WebServer
}

describe('hmr events channel authentication', () => {
  it('serves the events channel only to a trusted Host with the browser session cookie', async () => {
    // In-memory credential record: Connection stores its signing secret here.
    let record: CredentialRecord | undefined
    const credentials = {
      readRecord: () => Promise.resolve(record),
      async modifyRecord(_key: unknown, mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) {
        const next = await mutate(record)
        if (next !== undefined) record = next
        return record
      },
    } as unknown as CredentialProvider
    const routes: WebRoute[] = []
    const ctx = new Context()
    ctx.provide('credentials', credentials)
    ctx.provide('webServer', fakeHttpServer(routes))
    ctx.provide('clientModules', emptyClientModules)
    const connectionFiber = ctx.plugin(Connection)
    await connectionFiber.await()
    const hmrFiber = ctx.plugin({ inject: [...inject], Config, apply } as Parameters<typeof ctx.plugin>[0], { pollIntervalMs: POLL_MS })
    await hmrFiber.await()
    const events = routes.find(route => route.path === EVENTS_ENDPOINT)!
    const server = createServer((req, res) => { void events.handler(req, res) })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const authority = `127.0.0.1:${String(port)}`

    const connection = ctx.get('connection') as HostConnectionHandle
    const launch = new URL(connection.authenticatedUrl(`http://${authority}`))
    let setCookie = ''
    connection.authorizeIndex({ method: 'GET', url: `${launch.pathname}${launch.search}`, headers: { host: authority } }, {
      writeHead(_status, headers) { setCookie = String(headers?.['set-cookie'] ?? '') },
      end() {},
    })
    const cookie = setCookie.split(';', 1)[0]!

    /** Open the channel and return the status plus the first chunk, then hang up. */
    const open = (headers: Record<string, string>): Promise<{ status: number; first: string }> =>
      new Promise((resolve, reject) => {
        const req = httpRequest({ hostname: '127.0.0.1', port, path: EVENTS_ENDPOINT, headers }, (res) => {
          res.setEncoding('utf8')
          let first = ''
          res.on('data', (chunk: string) => {
            first += chunk
            if (first.includes('"type":"graph"')) {
              req.destroy()
              resolve({ status: res.statusCode ?? 0, first })
            }
          })
          res.on('end', () => { resolve({ status: res.statusCode ?? 0, first }) })
        })
        req.once('error', reject)
        req.end()
      })
    try {
      expect(await open({ host: authority })).toEqual({ status: 401, first: 'unauthorized' })
      expect(await open({ host: 'evil.example', cookie })).toEqual({ status: 403, first: 'forbidden' })
      const admitted = await open({ host: authority, cookie })
      expect(admitted.status).toBe(200)
      expect(admitted.first).toContain('"type":"graph"')
    } finally {
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
      await hmrFiber.dispose()
      await connectionFiber.dispose()
    }
  })
})
