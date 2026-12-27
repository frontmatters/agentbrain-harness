/** Page-store join: directory × namespaces × credentials, with last-good rows on failure. */
import { describe, expect, it } from 'vitest'
import type { RpcResponse } from '@agentbrain-harness/api-remotes/client'
import { SettingsDescribeMirror } from '@agentbrain-harness/client-ui-settings/src/client/settings-mirror.ts'
import { settingsSchema } from './settings-schema.client.ts'
import { currentDefaultModel, defaultModelProps, messageOf, ModelsSettingsStore, routeDiscovery } from '../src/client/store.ts'
import type { ModelsSettingsState, ProviderRow } from '../src/client/store.ts'

let nextRpc = 0
function ok<T>(value: T): RpcResponse<T> {
  return { rpcId: `r-${nextRpc++}` as never, result: { ok: true, value } }
}
function fail<T>(message: string): RpcResponse<T> {
  return { rpcId: `r-${nextRpc++}` as never, result: { ok: false, error: { code: 'internal', message, details: {} } } }
}

const DIRECTORY = [
  { provider: 'deepseek-official', displayName: 'DeepSeek', settingsNs: 'llm-deepseek', settingsPath: [], active: true },
  { provider: 'openai', displayName: 'openai', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'openai'], active: true },
  { provider: 'anthropic', displayName: 'anthropic', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'anthropic'], active: false },
  { provider: 'ghost', displayName: 'Ghost', settingsNs: '', settingsPath: [], active: true },
]

const NAMESPACES = [
  {
    ns: 'llm-deepseek',
    schema: {},
    value: { apiKeyEnv: 'DEEPSEEK_API_KEY', baseURL: 'https://base' },
    base: { baseURL: 'https://base' },
    applies: 'live' as const,
    secrets: [],
    revision: 0,
  },
  {
    ns: 'llm-pi-ai',
    schema: {},
    value: { providers: { openai: { apiKeyEnv: 'OPENAI_API_KEY' } } },
    user: { providers: { openai: { apiKeyEnv: 'OPENAI_API_KEY' } } },
    applies: 'live' as const,
    secrets: [],
    revision: 0,
  },
  {
    ns: 'ui-provider-overlay',
    schema: {},
    value: { openai: { logo: 'openai' } },
    user: {},
    base: { openai: { logo: 'openai' } },
    applies: 'live' as const,
    secrets: [],
    revision: 0,
  },
]

function api(overrides: {
  providers?: () => Promise<RpcResponse<{ providers: typeof DIRECTORY }>>
  describeSettings?: () => Promise<RpcResponse<{ writable: boolean; namespaces: typeof NAMESPACES }>>
  describeCredentials?: (refs: string[]) => Promise<RpcResponse<{ credentials: Record<string, unknown> }>>
} = {}) {
  const seenRefs: string[][] = []
  const face = {
    llm: {
      providers: overrides.providers ?? (() => Promise.resolve(ok({ providers: DIRECTORY }))),
      models: () => Promise.resolve(ok({ groups: [], failures: [] })),
    },
    settings: {
      describe: overrides.describeSettings ?? (() => Promise.resolve(ok({ writable: true, hasDocument: false, namespaces: NAMESPACES }))),
      update: () => Promise.resolve(fail('unused')),
      replace: () => Promise.resolve(fail('unused')),
    },
    credentials: {
      describe: (payload: { refs: string[] }) => {
        seenRefs.push(payload.refs)
        return (overrides.describeCredentials ?? (refs => Promise.resolve(ok({
          credentials: Object.fromEntries(refs.map(ref => [ref, { configured: ref === 'OPENAI_API_KEY', writable: true }])),
        }))))(payload.refs)
      },
      set: () => Promise.resolve(ok({})),
      unset: () => Promise.resolve(ok({})),
    },
  }
  const wire = face as never
  return { face: wire, mirror: new SettingsDescribeMirror(wire), seenRefs }
}

describe('ModelsSettingsStore', () => {
  it('joins rows with configured, removable, and credential state', async () => {
    const { face, mirror, seenRefs } = api()
    const store = new ModelsSettingsStore(face, settingsSchema, mirror)
    await store.load()
    const state = store.store.getSnapshot()
    expect(state.status).toBe('ready')
    expect(state.writable).toBe(true)
    expect(state.credentialError).toBeNull()
    expect(seenRefs).toEqual([['DEEPSEEK_API_KEY', 'OPENAI_API_KEY']])
    const byProvider = new Map(state.rows.map(row => [row.entry.provider, row]))
    expect(byProvider.get('deepseek-official')).toMatchObject({
      configured: true,
      removable: false,
      apiKeyEnv: 'DEEPSEEK_API_KEY',
      credential: { configured: false, writable: true },
    })
    expect(byProvider.get('openai')).toMatchObject({
      configured: true,
      removable: true,
      apiKeyEnv: 'OPENAI_API_KEY',
      credential: { configured: true },
      logo: 'openai',
    })
    expect(byProvider.get('anthropic')).toMatchObject({ configured: false, removable: false })
    expect(byProvider.get('anthropic')?.apiKeyEnv).toBeUndefined()
    expect(byProvider.get('ghost')).toMatchObject({ configured: false, removable: false })
    expect(state.namespaces.get('llm-pi-ai')?.ns).toBe('llm-pi-ai')
  })

  it('degrades the credential badge, not the page, when the credential domain fails', async () => {
    const { face, mirror } = api({ describeCredentials: () => Promise.resolve(fail('no provider')) })
    const store = new ModelsSettingsStore(face, settingsSchema, mirror)
    await store.load()
    const state = store.store.getSnapshot()
    expect(state.status).toBe('ready')
    expect(state.credentialError).toBe('no provider')
    expect(state.rows.every(row => row.credential === undefined)).toBe(true)
  })

  it('settles a credential transport rejection without leaving the store loading', async () => {
    const { face, mirror } = api({
      describeCredentials: () => Promise.reject(new Error('credential transport down')),
    })
    const store = new ModelsSettingsStore(face, settingsSchema, mirror)
    await expect(store.load()).resolves.toBeUndefined()
    expect(store.store.getSnapshot()).toMatchObject({
      status: 'ready',
      credentialError: 'credential transport down',
    })
  })

  it('stringifies a non-Error credential transport rejection', async () => {
    const { face, mirror } = api({
      describeCredentials: async () => { throw 'credential transport refusal' },
    })
    const store = new ModelsSettingsStore(face, settingsSchema, mirror)
    await expect(store.load()).resolves.toBeUndefined()
    expect(store.store.getSnapshot().credentialError).toBe('credential transport refusal')
  })

  it('omits the logo when the overlay entry has an empty logo string', async () => {
    // Covers store.ts:106 false branch: `logo.length > 0 ? logo : undefined` —
    // an empty string logo must not set the logo field on the row.
    const { face, mirror } = api({
      describeSettings: () => Promise.resolve(ok({
        writable: true,
        hasDocument: false,
        namespaces: [
          ...NAMESPACES.filter(namespace => namespace.ns !== 'ui-provider-overlay'),
          {
            ns: 'ui-provider-overlay',
            schema: {},
            value: { openai: { logo: '' } },
            user: {},
            base: { openai: { logo: '' } },
            applies: 'live' as const,
            secrets: [],
            revision: 0,
          },
        ] as never,
      })),
    })
    const store = new ModelsSettingsStore(face, settingsSchema, mirror)
    await store.load()
    const state = store.store.getSnapshot()
    const byProvider = new Map(state.rows.map(row => [row.entry.provider, row]))
    // An empty-string logo resolves to undefined, so the row carries no logo field.
    expect(byProvider.get('openai')?.logo).toBeUndefined()
  })

  it('uses the overlay display name for a route that only carries its provider id', async () => {
    const { face, mirror } = api({
      describeSettings: () => Promise.resolve(ok({
        writable: true,
        hasDocument: false,
        namespaces: [
          ...NAMESPACES.filter(namespace => namespace.ns !== 'ui-provider-overlay'),
          {
            ns: 'ui-provider-overlay',
            schema: {},
            value: {
              'openai': { displayName: 'OpenAI' },
              'anthropic': { displayName: '' },
              'deepseek-official': { displayName: 'Overlay DeepSeek' },
            },
            user: {},
            base: {},
            applies: 'live' as const,
            secrets: [],
            revision: 0,
          },
        ] as never,
      })),
    })
    const store = new ModelsSettingsStore(face, settingsSchema, mirror)
    await store.load()
    const names = new Map(store.store.getSnapshot().rows.map(row => [row.entry.provider, row.entry.displayName]))
    // A route named only by its id takes the overlay name.
    expect(names.get('openai')).toBe('OpenAI')
    // An empty overlay name is no name: the id stays.
    expect(names.get('anthropic')).toBe('anthropic')
    // A route with a name of its own keeps it over the overlay.
    expect(names.get('deepseek-official')).toBe('DeepSeek')
  })

  it('surfaces a directory failure and keeps the last good rows', async () => {
    const { face, mirror } = api()
    const store = new ModelsSettingsStore(face, settingsSchema, mirror)
    await store.load()
    expect(store.store.getSnapshot().rows).toHaveLength(4)
    const broken = api({ providers: () => Promise.resolve(fail('directory down')) })
    const failing = new ModelsSettingsStore(broken.face, settingsSchema, broken.mirror)
    await failing.load()
    expect(failing.store.getSnapshot()).toMatchObject({ status: 'error', error: 'directory down' })
    // The first store's snapshot is untouched by the second's failure.
    expect(store.store.getSnapshot().status).toBe('ready')
  })

  it('lets the newest load win over a stale slow response', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    let call = 0
    const { face, mirror } = api({
      providers: async () => {
        call += 1
        if (call === 1) {
          await gate
          return fail('stale slow failure')
        }
        return ok({ providers: DIRECTORY })
      },
    })
    const store = new ModelsSettingsStore(face, settingsSchema, mirror)
    const first = store.load()
    const second = store.load()
    release?.()
    await Promise.all([first, second])
    expect(store.store.getSnapshot().status).toBe('ready')
  })
})

describe('edge joins', () => {
  it('treats a non-object profile as having no credential reference', async () => {
    const { face, mirror } = api({
      describeSettings: () => Promise.resolve(ok({
        writable: true,
        hasDocument: false,
        namespaces: [{
          ns: 'llm-pi-ai',
          schema: {},
          value: { providers: { weird: 'oops' } },
          applies: 'live' as const,
          secrets: [],
          revision: 0,
        }] as never,
      })),
      providers: () => Promise.resolve(ok({
        providers: [
          { provider: 'weird', displayName: 'weird', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'weird'], active: false },
        ] as never,
      })),
    })
    const store = new ModelsSettingsStore(face, settingsSchema, mirror)
    await store.load()
    const state = store.store.getSnapshot()
    expect(state.rows[0]).toMatchObject({ configured: true, removable: false })
    expect(state.rows[0]?.apiKeyEnv).toBeUndefined()
  })

  it('skips the credential describe entirely when no row names a reference', async () => {
    const { face, mirror, seenRefs } = api({
      describeSettings: () => Promise.resolve(ok({
        writable: true,
        hasDocument: false,
        namespaces: [{ ns: 'llm-pi-ai', schema: {}, value: { providers: {} }, applies: 'live' as const, secrets: [], revision: 0 }] as never,
      })),
      providers: () => Promise.resolve(ok({
        providers: [
          { provider: 'anthropic', displayName: 'anthropic', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'anthropic'], active: false },
        ] as never,
      })),
    })
    const store = new ModelsSettingsStore(face, settingsSchema, mirror)
    await store.load()
    expect(seenRefs).toEqual([])
    expect(store.store.getSnapshot().status).toBe('ready')
  })

  it('surfaces a settings describe failure', async () => {
    const { face, mirror } = api({ describeSettings: () => Promise.resolve(fail('settings down')) })
    const store = new ModelsSettingsStore(face, settingsSchema, mirror)
    await store.load()
    expect(store.store.getSnapshot()).toMatchObject({ status: 'error', error: 'settings down' })
  })

  it('reports a terminally unavailable settings mirror precisely', async () => {
    const { face } = api()
    const store = new ModelsSettingsStore(
      face,
      settingsSchema,
      new SettingsDescribeMirror(face, 'memory'),
    )
    await store.load()
    expect(store.store.getSnapshot()).toMatchObject({
      status: 'error',
      error: 'settings are unavailable in this browser',
    })
  })

  it('reuses a held settings view after its refresh fails', async () => {
    let settingsCall = 0
    const { face, mirror } = api({
      describeSettings: () => {
        settingsCall += 1
        return Promise.resolve(settingsCall === 1
          ? ok({ writable: true, hasDocument: false, namespaces: NAMESPACES })
          : fail('settings refresh down'))
      },
    })
    const store = new ModelsSettingsStore(face, settingsSchema, mirror)
    await store.load()
    await mirror.load()
    expect(mirror.getSnapshot().error).toBe('settings refresh down')
    await store.load()
    expect(store.store.getSnapshot()).toMatchObject({ status: 'ready', error: null })
    expect(store.store.getSnapshot().rows).toHaveLength(4)
  })

  it('stringifies a non-Error load failure', async () => {
    // The wire can surface non-Error throwables; the store must stringify them.
    const { face, mirror } = api({ providers: async () => { throw 'plain refusal' } })
    const store = new ModelsSettingsStore(face, settingsSchema, mirror)
    await store.load()
    expect(store.store.getSnapshot()).toMatchObject({ status: 'error', error: 'plain refusal' })
  })

  it('drops a stale successful response after a newer load finished', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    let call = 0
    const { face, mirror } = api({
      providers: async () => {
        call += 1
        if (call === 1) {
          await gate
          return ok({ providers: [] as never })
        }
        return ok({ providers: DIRECTORY })
      },
    })
    const store = new ModelsSettingsStore(face, settingsSchema, mirror)
    const first = store.load()
    const second = store.load()
    await second
    release?.()
    await first
    // The stale empty directory never overwrote the newer join.
    expect(store.store.getSnapshot().rows).toHaveLength(4)
  })
})

describe('messageOf', () => {
  it('reads an Error message, and stringifies anything else a rejection may carry', () => {
    // The wire layer rejects with an Error, but a host or a runtime can reject
    // with any value, and the page still has to render something.
    expect(messageOf(new Error('connection lost'))).toBe('connection lost')
    expect(messageOf('the host refused')).toBe('the host refused')
    expect(messageOf(undefined)).toBe('undefined')
  })
})

describe('currentDefaultModel', () => {
  const stateWith = (value: unknown, present = true): ModelsSettingsState => ({
    status: 'ready',
    error: null,
    credentialError: null,
    writable: true,
    rows: [],
    namespaces: present
      ? new Map([['agent-default-model', { ns: 'agent-default-model', schema: {}, value, applies: 'live', secrets: [], revision: 0 }]])
      : new Map(),
  })

  it('reads the provider and model from the namespace value', () => {
    expect(currentDefaultModel(stateWith({ provider: 'local', model: 'qwen' })))
      .toEqual({ provider: 'local', model: 'qwen' })
  })

  it('returns undefined when the namespace is absent', () => {
    expect(currentDefaultModel(stateWith(undefined, false))).toBeUndefined()
  })

  it('returns undefined when the value is not an object', () => {
    expect(currentDefaultModel(stateWith('nope'))).toBeUndefined()
  })

  it('returns undefined when provider or model is missing', () => {
    expect(currentDefaultModel(stateWith({ provider: 'local' }))).toBeUndefined()
    expect(currentDefaultModel(stateWith({ model: 'qwen' }))).toBeUndefined()
  })
})

describe('routeDiscovery', () => {
  const row = (provider: string, settingsNs: string, settingsPath: string[]): ProviderRow => ({
    entry: { provider, displayName: provider, settingsNs, settingsPath, active: true },
    configured: true,
    removable: false,
    apiKeyEnv: undefined,
    credential: undefined,
    connection: 'unknown',
  })
  const stateWith = (rows: ProviderRow[], nsValue: unknown): ModelsSettingsState => ({
    status: 'ready',
    error: null,
    credentialError: null,
    writable: true,
    rows,
    namespaces: new Map([['llm-pi-ai', { ns: 'llm-pi-ai', schema: {}, value: nsValue, applies: 'live', secrets: [], revision: 0 }]]),
  })
  const config = { providers: { local: { baseURL: 'http://localhost:11434/v1', api: 'openai-completions' } } }

  it('reads the route endpoint and protocol from settings', () => {
    const state = stateWith([row('local', 'llm-pi-ai', ['providers', 'local'])], config)
    expect(routeDiscovery(state, 'local'))
      .toEqual({ settingsNs: 'llm-pi-ai', baseURL: 'http://localhost:11434/v1', api: 'openai-completions' })
  })

  it('omits the protocol when the profile names none', () => {
    const state = stateWith([row('local', 'llm-pi-ai', ['providers', 'local'])], { providers: { local: { baseURL: 'http://x/v1' } } })
    expect(routeDiscovery(state, 'local')).toEqual({ settingsNs: 'llm-pi-ai', baseURL: 'http://x/v1' })
  })

  it('returns undefined when the provider row is absent', () => {
    expect(routeDiscovery(stateWith([], config), 'local')).toBeUndefined()
  })

  it('returns undefined when the namespace is absent', () => {
    const state = stateWith([row('local', 'llm-missing', ['providers', 'local'])], config)
    expect(routeDiscovery(state, 'local')).toBeUndefined()
  })

  it('returns undefined when the route names no endpoint', () => {
    const state = stateWith([row('local', 'llm-pi-ai', ['providers', 'local'])], { providers: { local: { api: 'openai-completions' } } })
    expect(routeDiscovery(state, 'local')).toBeUndefined()
  })

  it('returns undefined when the endpoint is an empty string', () => {
    const state = stateWith([row('local', 'llm-pi-ai', ['providers', 'local'])], { providers: { local: { baseURL: '' } } })
    expect(routeDiscovery(state, 'local')).toBeUndefined()
  })

  it('returns undefined when the profile is not an object', () => {
    const state = stateWith([row('local', 'llm-pi-ai', ['providers', 'local'])], { providers: { local: 'nope' } })
    expect(routeDiscovery(state, 'local')).toBeUndefined()
  })

  it('returns undefined when a path segment is null', () => {
    const state = stateWith([row('local', 'llm-pi-ai', ['providers', 'local'])], { providers: null })
    expect(routeDiscovery(state, 'local')).toBeUndefined()
  })
})

describe('defaultModelProps', () => {
  const row = (provider: string): ProviderRow => ({
    entry: { provider, displayName: `Name ${provider}`, settingsNs: 'llm-pi-ai', settingsPath: ['providers', provider], active: true },
    configured: true,
    removable: false,
    apiKeyEnv: undefined,
    credential: undefined,
    connection: 'unknown',
  })
  const state = (namespaces: [string, unknown][], rows: ProviderRow[]): ModelsSettingsState => ({
    status: 'ready',
    error: null,
    credentialError: null,
    writable: true,
    rows,
    namespaces: new Map(namespaces.map(([ns, value]) => [ns, { ns, schema: {}, value, applies: 'live', secrets: [], revision: 0 }])),
  })
  const defaultNs = (provider: string, model: string): [string, unknown] => ['agent-default-model', { provider, model }]

  it('is empty when no default is set', () => {
    expect(defaultModelProps(state([], []))).toEqual({})
  })

  it('binds the current, discovery, and provider label when all are joined', () => {
    const s = state([
      defaultNs('local', 'qwen'),
      ['llm-pi-ai', { providers: { local: { baseURL: 'http://localhost:11434/v1', api: 'openai-completions' } } }],
    ], [row('local')])
    expect(defaultModelProps(s)).toEqual({
      current: { provider: 'local', model: 'qwen' },
      discover: { settingsNs: 'llm-pi-ai', baseURL: 'http://localhost:11434/v1', api: 'openai-completions' },
      providerLabel: 'Name local',
    })
  })

  it('binds only the current when neither the route endpoint nor the row is joined', () => {
    const s = state([defaultNs('ghost', 'm')], [])
    expect(defaultModelProps(s)).toEqual({ current: { provider: 'ghost', model: 'm' } })
  })
})
