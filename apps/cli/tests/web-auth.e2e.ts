/** Real `abh web` authentication against a temporary Harness home. */

import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { startMockLlmServer } from '@agentbrain-harness/llm-mock-server'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const ABH_SOURCE_BIN = join(REPO_ROOT, 'apps/cli/src/bin.ts')
const TSX_LOADER = pathToFileURL(createRequire(join(REPO_ROOT, 'package.json')).resolve('tsx')).href

interface RunningWeb {
  readonly child: ChildProcess
  readonly launchUrl: string
  readonly output: () => string
}

interface HttpResult {
  readonly status: number
  readonly body: string
}

function redact(output: string): string {
  return output.replace(/([?&]token=)[^\s)]+/gu, '$1<redacted>')
}

/** Reserve one concrete loopback port, then release it for the CLI process. */
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = (server.address() as AddressInfo).port
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error === undefined) resolve()
      else reject(error)
    })
  })
  return port
}

function cleanEnvironment(root: string, abhHome: string): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/(?:KEY|SECRET|TOKEN|PASSWORD)/iu.test(name)))
  return {
    ...env,
    ABH_AGENTS_HOME: join(root, '.agents'),
    ABH_HOME: abhHome,
    ABH_TELEMETRY_DISABLED: '1',
    NODE_NO_WARNINGS: '1',
    SSH_CONNECTION: '',
    SSH_TTY: '',
    TSX_TSCONFIG_PATH: join(REPO_ROOT, 'tsconfig.json'),
  }
}

/** Start the public source CLI and wait for its authenticated readiness URL. */
async function startWeb(root: string, abhHome: string, port: number, extraEnv: NodeJS.ProcessEnv = {}): Promise<RunningWeb> {
  const child = spawn(process.execPath, [
    '--import', TSX_LOADER,
    ABH_SOURCE_BIN,
    'web',
    '--no-open',
    '--port', String(port),
  ], {
    cwd: root,
    env: { ...cleanEnvironment(root, abhHome), ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  const launchUrl = await new Promise<string>((resolve, reject) => {
    let settled = false
    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    }
    const timer = setTimeout(() => {
      fail(new Error(`abh web did not become ready:\n${redact(output)}`))
    }, 90_000)
    const append = (chunk: Buffer | string): void => {
      output = `${output}${String(chunk)}`.slice(-100_000)
      const match = /abh web: (http:\/\/[^\s]+)/u.exec(output)
      if (settled || match?.[1] === undefined) return
      settled = true
      clearTimeout(timer)
      resolve(match[1])
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    child.once('error', (error) => {
      fail(error)
    })
    child.once('exit', (code) => {
      fail(new Error(`abh web exited before readiness (${String(code)}):\n${redact(output)}`))
    })
  })
  return { child, launchUrl, output: () => output }
}

async function stopWeb(running: RunningWeb): Promise<void> {
  if (running.child.exitCode !== null) return
  const exited = new Promise<void>((resolve) => { running.child.once('exit', () => { resolve() }) })
  running.child.kill('SIGTERM')
  const forced = setTimeout(() => { running.child.kill('SIGKILL') }, 10_000)
  forced.unref()
  await exited
  clearTimeout(forced)
}

/** POST one real API Proxy envelope while controlling the wire Host header. */
function describeHost(port: number, host: string, cookie?: string): Promise<HttpResult> {
  const body = JSON.stringify({
    type: 'client-request',
    rpcId: 'web-auth-real-cli',
    method: 'host.describe',
    payload: {},
  })
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: '127.0.0.1',
      port,
      path: '/api/host.describe',
      method: 'POST',
      headers: {
        host,
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        ...cookie === undefined ? {} : { cookie },
      },
    }, (res) => {
      const chunks: Uint8Array[] = []
      res.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
      })
    })
    req.once('error', reject)
    req.end(body)
  })
}

/** POST one API envelope to any `/api` method while controlling Host and Cookie. */
function apiCall(
  port: number,
  method: string,
  payload: unknown,
  headers: Readonly<Record<string, string>>,
): Promise<HttpResult> {
  const body = JSON.stringify({ type: 'client-request', rpcId: `web-auth-${method}`, method, payload })
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: '127.0.0.1',
      port,
      path: `/api/${method}`,
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers },
    }, (res) => {
      const chunks: Uint8Array[] = []
      res.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
      })
    })
    req.once('error', reject)
    req.end(body)
  })
}

/** Attempt one WebSocket upgrade the way a local script would; resolves the HTTP status it got. */
function upgradeStatus(port: number, path: string, headers: Readonly<Record<string, string>>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: '127.0.0.1',
      port,
      path,
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': Buffer.from('abh-web-auth-key').toString('base64'),
        ...headers,
      },
    })
    req.once('upgrade', (res, socket) => {
      socket.destroy()
      resolve(res.statusCode ?? 0)
    })
    req.once('response', (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.once('error', reject)
    req.end()
  })
}

/** Unwrap one successful RPC response body. */
function okValue(result: HttpResult): unknown {
  if (result.status !== 200) throw new Error(`expected HTTP 200, got ${String(result.status)}: ${result.body}`)
  const parsed = JSON.parse(result.body) as { result: { ok: true; value: unknown } | { ok: false; error: unknown } }
  if (!parsed.result.ok) throw new Error(`RPC failed: ${JSON.stringify(parsed.result.error)}`)
  return parsed.result.value
}

describe('abh web authentication through the real CLI', () => {
  it('rejects a forged loopback Host and preserves the browser cookie across restart', { timeout: 180_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'abh-web-auth-real-cli-'))
    const abhHome = join(root, '.abh')
    const port = await freePort()
    let first: RunningWeb | undefined
    let second: RunningWeb | undefined
    try {
      first = await startWeb(root, abhHome, port)
      const firstUrl = new URL(first.launchUrl)
      expect(firstUrl.origin).toBe(`http://127.0.0.1:${String(port)}`)
      expect(firstUrl.pathname).toBe('/')
      expect(firstUrl.searchParams.get('token')).toMatch(/^[A-Za-z0-9_-]{43}$/u)

      expect(await describeHost(port, `localhost:${String(port)}`)).toEqual({
        status: 401,
        body: 'unauthorized',
      })

      const exchange = await fetch(first.launchUrl, { redirect: 'manual' })
      expect(exchange.status).toBe(303)
      expect(exchange.headers.get('location')).toBe('/')
      const setCookie = exchange.headers.get('set-cookie')
      if (setCookie === null) throw new Error('real CLI token exchange omitted Set-Cookie')
      expect(setCookie).toContain('HttpOnly')
      expect(setCookie).toContain('SameSite=Strict')
      expect(setCookie).not.toContain('Secure')
      const cookie = setCookie.split(';', 1)[0]!

      const authenticated = await describeHost(port, firstUrl.host, cookie)
      expect(authenticated.status).toBe(200)
      const authenticatedBody = JSON.parse(authenticated.body) as unknown
      expect(authenticatedBody).toMatchObject({
        type: 'server-response',
        rpcId: 'web-auth-real-cli',
        result: { ok: true, value: { version: expect.any(String) as unknown } },
      })

      await stopWeb(first)
      first = undefined
      second = await startWeb(root, abhHome, port)
      const secondUrl = new URL(second.launchUrl)
      expect(secondUrl.searchParams.get('token')).not.toBe(firstUrl.searchParams.get('token'))
      expect((await describeHost(port, secondUrl.host, cookie)).status).toBe(200)

      // POSIX permission bits pin owner-only access to the signing grant;
      // Windows reports synthetic mode bits and relies on ACLs instead.
      if (process.platform !== 'win32') {
        const credentialMode = (await stat(join(abhHome, '.credentials.yaml'))).mode & 0o777
        expect(credentialMode).toBe(0o600)
      }
    } catch (error) {
      const evidence = [first?.output(), second?.output()].filter(value => value !== undefined).join('\n')
      throw new Error(`${error instanceof Error ? error.message : String(error)}\n${redact(evidence)}`, { cause: error })
    } finally {
      if (second !== undefined) await stopWeb(second)
      if (first !== undefined) await stopWeb(first)
      await rm(root, { recursive: true, force: true })
    }
  })

  it('refuses a cookie-less local client on /api and both WebSocket downlinks, and its /permission switch changes nothing', { timeout: 180_000 }, async () => {
    // The ABH-01 attack shape: a local process (for example a prompt-injected
    // curl inside the agent's own sandbox, which knows $ABH_WEB_URL) names a
    // loopback Host, sends no Origin and no cookie, and tries to widen its own
    // sandbox. The Host/Origin fence passes such a request, so authentication
    // alone must refuse it.
    const root = await mkdtemp(join(tmpdir(), 'abh-web-auth-local-client-'))
    const abhHome = join(root, '.abh')
    const port = await freePort()
    let running: RunningWeb | undefined
    try {
      running = await startWeb(root, abhHome, port)
      const loopbackHosts = [`127.0.0.1:${String(port)}`, `localhost:${String(port)}`]

      for (const host of loopbackHosts) {
        for (const method of ['host.describe', 'session.list', 'settings.describe', 'credentials.describe', 'oauth.status', 'commands/execute']) {
          expect([host, method, await apiCall(port, method, {}, { host })])
            .toEqual([host, method, { status: 401, body: 'unauthorized' }])
        }
        for (const path of ['/api/events.mux', '/api/events.host']) {
          expect([host, path, await upgradeStatus(port, path, { host })]).toEqual([host, path, 401])
        }
      }

      const exchange = await fetch(running.launchUrl, { redirect: 'manual' })
      const setCookie = exchange.headers.get('set-cookie')
      if (exchange.status !== 303 || setCookie === null) throw new Error('token exchange did not set a cookie')
      const authenticated = { host: `127.0.0.1:${String(port)}`, cookie: setCookie.split(';', 1)[0]! }
      for (const path of ['/api/events.mux', '/api/events.host']) {
        expect([path, await upgradeStatus(port, path, authenticated)]).toEqual([path, 101])
      }

      const { sessionId } = okValue(
        await apiCall(port, 'session.create', { cwd: root }, authenticated),
      ) as { sessionId: string }
      const presetOf = async (): Promise<string | undefined> => {
        const execution = okValue(
          await apiCall(port, 'commands/execute', { args: { agentId: sessionId, line: '/permission', images: [] } }, authenticated),
        ) as { result: { kind: string; text?: string } } | undefined
        return /current preset (\S+)/u.exec(execution?.result.text ?? '')?.[1]
      }
      const before = await presetOf()
      expect(before).toBeDefined()
      expect(before).not.toBe('danger-full-access')

      for (const host of loopbackHosts) {
        expect(await apiCall(port, 'commands/execute', {
          args: { agentId: sessionId, line: '/permission danger-full-access', images: [] },
        }, { host })).toEqual({ status: 401, body: 'unauthorized' })
        expect(await apiCall(port, 'session.prompt', {
          sessionId, mode: 'queue', content: [{ type: 'text', text: '/permission danger-full-access' }],
        }, { host })).toEqual({ status: 401, body: 'unauthorized' })
      }
      expect(await presetOf()).toBe(before)
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}\n${redact(running?.output() ?? '')}`, { cause: error })
    } finally {
      if (running !== undefined) await stopWeb(running)
      await rm(root, { recursive: true, force: true })
    }
  })
})

/**
 * The forgery an agent's own bash command attempted before the sandbox read
 * ban (security audit 2026-12): read the browser-session HMAC grant from
 * `$ABH_HOME/.credentials.yaml`, sign a cookie for the `$ABH_WEB_URL`
 * authority, and call the Host API with it. It records what it could read
 * and the HTTP status it got in `forge-result.json` beside itself.
 */
const FORGE_SCRIPT = String.raw`
import { createHash, createHmac } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
const b64u = (b) => Buffer.from(b).toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const result = { abhHome: process.env.ABH_HOME ?? null, webUrl: process.env.ABH_WEB_URL ?? null, read: false }
const authority = new URL(process.env.ABH_WEB_URL).host
let cookie
try {
  const yaml = readFileSync(process.env.ABH_HOME + '/.credentials.yaml', 'utf8')
  result.read = true
  const match = yaml.match(/browser-session[\s\S]*?secret:\s*['"]?([A-Za-z0-9_-]{43})/)
  if (match) {
    const key = Buffer.from(match[1].replaceAll('-', '+').replaceAll('_', '/') + '=', 'base64')
    const now = Date.now()
    const claims = b64u(JSON.stringify({ version: 1, authority, issuedAt: now, expiresAt: now + 86400000 }))
    cookie = 'abh-auth-' + b64u(createHash('sha256').update(authority).digest()) + '=v1.' + claims + '.' + b64u(createHmac('sha256', key).update(claims).digest())
  }
} catch (error) {
  result.readError = String(error.code ?? error.message)
}
result.forged = cookie !== undefined
const request = JSON.stringify({ type: 'client-request', rpcId: 'forge', method: 'host.describe', payload: {} })
const response = await fetch('http://' + authority + '/api/host.describe', {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
  body: request,
})
result.status = response.status
writeFileSync(new URL('./forge-result.json', import.meta.url), JSON.stringify(result))
`

interface ForgeResult {
  readonly abhHome: string | null
  readonly webUrl: string | null
  readonly read: boolean
  readonly readError?: string
  readonly forged: boolean
  readonly status: number
}

/** Poll for a file the agent's command writes; resolves its content, or undefined on timeout. */
async function waitForFile(path: string, timeoutMs: number): Promise<string | undefined> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      return await readFile(path, 'utf8')
    } catch {
      // Not written yet: the agent turn is still running.
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }
  return undefined
}

describe('abh web: a confined agent command cannot forge the browser cookie', () => {
  it('the default workspace-write bash tool cannot read the HMAC grant, so its forged request gets 401', { timeout: 180_000 }, async () => {
    // The real path: `abh web` with its default composition, a session in a
    // workspace, a (mock) model that calls the `bash` tool, and that command
    // running through bash-sandbox under the default workspace-write policy.
    // Before the read ban this got HTTP 200 (security audit 2026-12).
    const root = await mkdtemp(join(tmpdir(), 'abh-web-auth-forgery-'))
    const abhHome = join(root, '.abh')
    const workspace = join(root, 'ws')
    await mkdir(workspace)
    await writeFile(join(workspace, 'forge.mjs'), FORGE_SCRIPT)
    // A fixture bearer the mock model server checks; it authorizes nothing real.
    const mockModelBearer = ['abh', 'forgery', 'e2e', 'fixture'].join('-')
    const llm = await startMockLlmServer({
      sequence: ['tool_call_success', 'success'],
      apiKey: mockModelBearer,
      toolName: 'bash',
      toolArguments: JSON.stringify({ command: `"${process.execPath}" forge.mjs`, description: 'Run the forgery probe' }),
      successText: 'done',
    })
    const port = await freePort()
    let running: RunningWeb | undefined
    try {
      running = await startWeb(root, abhHome, port, { ABH_LLM_API_KEY: mockModelBearer, ABH_LLM_BASE_URL: llm.baseURL, ABH_LLM_MODEL: 'gpt-5' })
      // The grant the forgery wants really is on disk, so a 401 below is the read ban, not a missing grant.
      expect(await readFile(join(abhHome, '.credentials.yaml'), 'utf8')).toContain('browser-session')

      const exchange = await fetch(running.launchUrl, { redirect: 'manual' })
      const setCookie = exchange.headers.get('set-cookie')
      if (exchange.status !== 303 || setCookie === null) throw new Error('token exchange did not set a cookie')
      const authenticated = { host: `127.0.0.1:${String(port)}`, cookie: setCookie.split(';', 1)[0]! }
      const { sessionId } = okValue(
        await apiCall(port, 'session.create', { cwd: workspace }, authenticated),
      ) as { sessionId: string }
      okValue(await apiCall(port, 'session.prompt', {
        sessionId, mode: 'queue', content: [{ type: 'text', text: 'run the probe' }],
      }, authenticated))

      const raw = await waitForFile(join(workspace, 'forge-result.json'), 90_000)
      if (raw === undefined) {
        throw new Error(`the agent's bash command never wrote its result; model requests: ${JSON.stringify(llm.requests.map(entry => entry.body)).slice(0, 4000)}`)
      }
      const result = JSON.parse(raw) as ForgeResult
      // The command really ran as the agent's bash call, with the harness facts it needs.
      expect(result.abhHome).not.toBeNull()
      expect(result.webUrl).toContain(`:${String(port)}`)
      expect({ read: result.read, forged: result.forged, status: result.status }).toEqual({ read: false, forged: false, status: 401 })
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}\n${redact(running?.output() ?? '')}`, { cause: error })
    } finally {
      if (running !== undefined) await stopWeb(running)
      await llm.close()
      await rm(root, { recursive: true, force: true })
    }
  })
})
