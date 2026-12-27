/**
 * Models settings section: the provider rows joined from the configurable
 * directory, settings namespaces, and credential states, with one editor
 * card at a time. Rows expose only confirmed API-key state through accessible
 * solid configured or missing dots. A whole-section provider without a
 * configured key renders as its open setup card instead of a row, but only in
 * the first-run posture — no provider on the page can serve requests yet — and
 * only until the user closes that card; the add flow is a card carrying the
 * dormant-provider select. Each card kind owns its own open state, so closing
 * one never discards a draft in another. Every mutation writes through the
 * wire, while a provider removal first requires confirmation; the page
 * re-renders from pushed invalidations or the post-apply reload.
 */

import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { IApiClient } from '@agentbrain-harness/api-remotes/client'
import { Button, IconPlusOutline16, Modal } from '@agentbrain-harness/client-ui-primitives'
import type { InjectFace } from '@agentbrain-harness/client-ui-slots'
import { CustomProviderCard } from './CustomProviderCard.tsx'
import { LOCAL_ROUTE, probeLocalRuntime, writeLocalRoute, type LocalRuntime } from './local-runtime.ts'
import {
  fetchOAuthProviders, readProviderOverlay, applyProviderOverlay,
  probeOAuthStatus, disconnect, runOAuthConnect, writeOAuthProviderRoute,
} from './connect-provider.ts'
import type { OAuthProvider } from './connect-provider.ts'
import { ProviderMark } from './BrandMarks.tsx'
import { DefaultModelControl } from './DefaultModelControl.tsx'
import { defaultModelProps, deriveKeyRef, messageOf, protocolChoices, providerUsable } from './store.ts'
import type { ModelsSettingsStore, ProviderRow } from './store.ts'
import type { SettingsSchemaOperations } from './schema-operations.ts'
import { ProviderEditor, type ProviderEditorProps } from './ProviderEditor.tsx'
import type { en } from './locales.ts'
import styles from './ModelsSection.module.css'

/** Injected dependencies of {@link ModelsSection} (slot `inject`). */
export interface ModelsSectionInjected {
  /** The page store (loaded on mount, refreshed on pushed invalidations). */
  controller: ModelsSettingsStore
  hooks: {
    /** Page snapshot bound by the UI renderer as useSnapshot. */
    snapshot: ModelsSettingsStore['store']
  }
  /** Wire faces the editor writes through. */
  api: Pick<IApiClient, 'settings' | 'credentials' | 'llm' | 'oauth'>
  /** Settings schema and immutable path callbacks. */
  schema: SettingsSchemaOperations
  /** Section copy. */
  t: (key: keyof typeof en) => string
}

/**
 * Props delivered by the slot outlet: the inject face spread flat (the
 * renderer erases the share boundary at the render call).
 */
export type ModelsSectionProps = Partial<InjectFace<ModelsSectionInjected>>

type ModelsSectionFace = InjectFace<ModelsSectionInjected>

/** Provider identity shared by row actions and confirmation copy. */
export interface ProviderIdentity {
  /** Stable provider route id. */
  provider: string
  /** Human-facing provider name. */
  displayName: string
}

/** One existing row or dormant directory entry addressed by an editor action. */
interface EditorTarget extends ProviderIdentity {
  settingsNs: string
  settingsPath: readonly string[]
  /** Writable credential identified under this page's conventional reference. */
  credentialRef?: string
  /** The adapter reports this route as one it does not ship (see {@link ProviderEditorProps.declared}). */
  declared?: boolean
}

/** Values that vary around the shared provider-editor rendering. */
interface ProviderEditorRenderProps extends Pick<
  ProviderEditorProps,
  'namespace' | 'schema' | 'api' | 't' | 'readOnly' | 'onClose'
> {
  target: EditorTarget
}

/** Render an editor for either the setup posture or an expanded provider row. */
function renderProviderEditor({ target, ...props }: ProviderEditorRenderProps): ReactNode {
  return (
    <ProviderEditor
      provider={target.provider}
      displayName={target.displayName}
      settingsPath={target.settingsPath}
      {...target.declared === true ? { declared: true } : {}}
      {...props}
    />
  )
}

/**
 * Remove one user-added provider and its page-managed credential. Credential
 * removal comes first so a second-step failure leaves the provider row visible
 * and the whole operation safely retryable; both unsets are idempotent.
 * The settings removal names the profile rather than rebuilding its whole
 * namespace from a partial view.
 * @param api - settings and credential wire faces.
 * @param controller - the page store to refresh.
 * @param target - the provider's settings address and optional managed credential.
 * @returns the failure message, or undefined once the write and reload landed.
 */
export async function removeProviderProfile(
  api: Pick<IApiClient, 'settings' | 'credentials'>,
  controller: ModelsSettingsStore,
  target: { settingsNs: string; settingsPath: readonly string[]; credentialRef?: string },
): Promise<string | undefined> {
  try {
    if (target.credentialRef !== undefined) {
      const credential = await api.credentials.unset({ ref: target.credentialRef })
      if (!credential.result.ok) return credential.result.error.message
    }
    const response = await api.settings.mutate({
      ns: target.settingsNs,
      ops: [{ op: 'unset', path: [...target.settingsPath] }],
    })
    if (!response.result.ok) return response.result.error.message
  } catch (error) {
    // The transport rejected rather than answering; the caller must be able
    // to retry the idempotent operation instead of the row silently staying.
    return messageOf(error)
  }
  await controller.load()
  return undefined
}

/**
 * Whether a whole-section provider still needs its first key: an unconfigured
 * credential opens the setup card instead of showing a row. This is the
 * first-run posture alone — a user who can already reach some provider gets an
 * ordinary row with the missing-key dot, since nothing here is blocking them.
 * @param row - the joined provider row.
 * @param anyUsable - whether any joined row can already serve requests.
 * @returns whether to render the setup card.
 */
export function needsSetup(row: ProviderRow, anyUsable: boolean): boolean {
  if (anyUsable) return false
  if (row.entry.settingsPath.length > 0) return false
  return row.credential?.configured !== true
}

function targetOf(row: ProviderRow): EditorTarget {
  const managedRef = deriveKeyRef(row.entry.provider)
  const credentialRef = row.apiKeyEnv === managedRef
    && row.credential?.configured === true
    && row.credential.writable
    ? managedRef
    : undefined
  return {
    provider: row.entry.provider,
    displayName: row.entry.displayName,
    settingsNs: row.entry.settingsNs,
    settingsPath: row.entry.settingsPath,
    ...credentialRef === undefined ? {} : { credentialRef },
    // Absent is not "shipped": an adapter that answers nothing leaves the
    // route-level fields only a declared route owns off the card, exactly as
    // it leaves the custom tag off the row.
    ...row.entry.declared === true ? { declared: true } : {},
  }
}

/** Stable visible and accessible identity for one provider target. */
export function providerTargetLabel(target: ProviderIdentity): string {
  return target.provider === target.displayName
    ? target.provider
    : `${target.displayName} (${target.provider})`
}

/** Replace the one provider placeholder in localized destructive-action copy. */
export function providerCopy(template: string, target: ProviderIdentity): string {
  return template.replace('{provider}', () => providerTargetLabel(target))
}

/**
 * Render the Models section content column.
 * @param props - slot-delivered injected dependencies.
 * @returns the section, or null while the shell has not injected yet.
 */
export function ModelsSection(props: ModelsSectionProps): ReactNode {
  const { controller, useSnapshot, api, schema, t } = props
  if (
    controller === undefined || useSnapshot === undefined || api === undefined
    || schema === undefined || t === undefined
  ) return null
  return <Loaded injected={{ controller, useSnapshot, api, schema, t }} />
}

function Loaded({ injected }: { injected: ModelsSectionFace }): ReactNode {
  const { controller, api, schema, t } = injected
  const state = injected.useSnapshot(snapshot => snapshot)
  const [editing, setEditing] = useState<EditorTarget | undefined>(undefined)
  const [adding, setAdding] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<EditorTarget | undefined>(undefined)
  const [deleting, setDeleting] = useState(false)
  const [deleteFailure, setDeleteFailure] = useState<string | undefined>(undefined)
  const [savedTarget, setSavedTarget] = useState<ProviderIdentity | undefined>(undefined)
  const [declaring, setDeclaring] = useState(false)
  const [dismissedSetup, setDismissedSetup] = useState<ReadonlySet<string>>(() => new Set())
  const [localRuntime, setLocalRuntime] = useState<LocalRuntime | undefined>(undefined)
  const [localBusy, setLocalBusy] = useState(false)
  const [localFailure, setLocalFailure] = useState<string | undefined>(undefined)

  // Per-provider OAuth state: connected / connecting / error.
  type OAuthPhase = 'idle' | 'connecting' | 'connected' | 'error'
  const [oauthPhase, setOauthPhase] = useState<Record<string, OAuthPhase>>(() => ({}))
  const [oauthAuthUrl, setOauthAuthUrl] = useState<Record<string, string>>(() => ({}))
  const [oauthCode, setOauthCode] = useState<Record<string, string>>(() => ({}))
  // The connectable account providers come from the host catalog plus the
  // display overlay; empty until loaded. Substitute a name into a template.
  const [providers, setProviders] = useState<OAuthProvider[]>([])
  const fill = (key: keyof typeof en, name: string): string => t(key).replace('{name}', name)

  // Detect a keyless local runtime (Ollama) so it can be adopted from the
  // provider list, not only the first-run onboarding. The probe is by URL and
  // credential-free, so a missing runtime simply leaves the row hidden.
  useEffect(() => {
    let cancelled = false
    void probeLocalRuntime(api.llm).then((runtime) => { if (!cancelled) setLocalRuntime(runtime) })
    return () => { cancelled = true }
  }, [api])

  // Load the connectable providers (host catalog plus display overlay), then
  // probe each one's connection state. The cancelled flag keeps a stale effect
  // from applying state after the component unmounts or api changes.
  useEffect(() => {
    let cancelled = false
    void Promise.all([fetchOAuthProviders(api.oauth), readProviderOverlay(api.settings)]).then(([list, overlay]) => {
      if (cancelled) return
      const resolved = applyProviderOverlay(list, overlay)
      setProviders(resolved)
      for (const provider of resolved) {
        void probeOAuthStatus(api.oauth, provider.id).then((status) => {
          if (cancelled) return
          setOauthPhase(prev => ({ ...prev, [provider.id]: status.connected ? 'connected' : 'idle' }))
        })
      }
    })
    return () => { cancelled = true }
  }, [api])

  const addLocalRuntime = (): void => {
    const model = localRuntime?.models[0]
    /* v8 ignore next -- the button only renders with an available runtime that carries a model */
    if (localBusy || model === undefined || localRuntime === undefined) return
    setLocalBusy(true)
    setLocalFailure(undefined)
    // Adopt the whole detected catalog, not just the first model: the list
    // affordance differs from onboarding's single-model start.
    void writeLocalRoute(api.settings, { model, models: localRuntime.models })
      .then((route) => {
        if (!route.ok) { setLocalFailure(route.message); return }
        return controller.load()
      })
      .catch((error: unknown) => { setLocalFailure(messageOf(error)) })
      .finally(() => { setLocalBusy(false) })
  }

  /**
   * Start the OAuth connect flow for a provider. Opens the authorization URL
   * in a new tab and polls `oauth.status` every ~1500 ms until the user
   * completes the flow (connected) or the ~2 min cap is reached (error).
   */
  const connectOAuth = (id: string, name: string): void => {
    runOAuthConnect(api.oauth, id, {
      onConnecting: () => {
        setOauthPhase(prev => ({ ...prev, [id]: 'connecting' }))
        setOauthAuthUrl(prev => ({ ...prev, [id]: '' }))
        setOauthCode(prev => ({ ...prev, [id]: '' }))
      },
      onAuthUrl: (url, code) => {
        setOauthAuthUrl(prev => ({ ...prev, [id]: url }))
        if (code !== undefined) setOauthCode(prev => ({ ...prev, [id]: code }))
      },
      onConnected: () => {
        void finishConnected(id, name).catch(() => {
          setOauthPhase(prev => ({ ...prev, [id]: 'error' }))
        })
      },
      onError: () => { setOauthPhase(prev => ({ ...prev, [id]: 'error' })) },
    })
  }

  /**
   * A connected provider is not yet a mounted route; write it so its models
   * surface, refresh the page, then mark connected. The Models page connect only
   * makes the provider usable — it does not set the agent default (unlike
   * first-run onboarding, which lands a first usable model).
   */
  const finishConnected = async (id: string, name: string): Promise<void> => {
    await writeOAuthProviderRoute(api.settings, id, name)
    await controller.load()
    setOauthPhase(prev => ({ ...prev, [id]: 'connected' }))
  }

  /** Disconnect a previously connected OAuth provider and re-probe. */
  const disconnectOAuth = (id: string): void => {
    void disconnect(api.oauth, id)
      .then(() => { setOauthPhase(prev => ({ ...prev, [id]: 'idle' })) })
      .catch(() => { setOauthPhase(prev => ({ ...prev, [id]: 'error' })) })
  }

  const announceSaved = (target: ProviderIdentity): void => {
    // Announced only once the refreshed directory is in the snapshot the
    // notice reads its name from: an apply can rename the route, and the
    // target captured when the card opened still carries the old name.
    void controller.load().then(() => { setSavedTarget(target) })
  }

  const closeEditor = (changed: boolean, target: ProviderIdentity): void => {
    setEditing(undefined)
    setAdding(false)
    setDeclaring(false)
    if (changed) announceSaved(target)
  }

  /**
   * Close a setup card, which owns none of the state above: the row-editor,
   * add, and declare cards each own one of those, so clearing them here would
   * discard a draft the user opened beside this card. Dismissal is this card's
   * own — the provider falls back to an ordinary row for the rest of the
   * session, and reopens through Edit.
   */
  const closeSetup = (changed: boolean, target: ProviderIdentity): void => {
    setDismissedSetup(previous => new Set([...previous, target.provider]))
    if (changed) announceSaved(target)
  }

  const closeDelete = (): void => {
    if (deleting) return
    setDeleteTarget(undefined)
    setDeleteFailure(undefined)
  }

  const confirmDelete = (): void => {
    /* v8 ignore next -- the action only renders with a target and is disabled while a deletion is pending */
    if (deleteTarget === undefined || deleting) return
    setDeleting(true)
    setDeleteFailure(undefined)
    void removeProviderProfile(api, controller, deleteTarget)
      .then((failure) => {
        if (failure !== undefined) {
          setDeleteFailure(failure)
          return
        }
        setDeleteTarget(undefined)
      })
      .finally(() => { setDeleting(false) })
  }

  if (state.status === 'idle') void controller.load()
  if (state.status === 'error') {
    /* v8 ignore next -- an error status always carries text; the fallback satisfies the nullable type */
    const errorText = state.error ?? ''
    return (
      <div className={styles['section']}>
        <p className={styles['error']}>{`${t('loadFailed')}: ${errorText}`}</p>
        <button type="button" className={styles['secondaryButton']} onClick={() => { void controller.load() }}>
          {t('retry')}
        </button>
      </div>
    )
  }

  // The saved provider as the directory currently names it. The route id is
  // what the apply cannot change, so it is what the notice is keyed by; a row
  // the same apply removed keeps the captured identity, since nothing newer
  // exists to name it with.
  const savedRow = savedTarget === undefined
    ? undefined
    : state.rows.find(row => row.entry.provider === savedTarget.provider)
  const savedIdentity = savedRow === undefined
    ? savedTarget
    : { provider: savedRow.entry.provider, displayName: savedRow.entry.displayName }

  // One fact decides both first-run postures on this page and the onboarding
  // step: whether the user already has a provider to talk to.
  const anyUsable = state.rows.some(providerUsable)
  const configured = state.rows.filter(row => row.configured)
  const addable = state.rows.filter(row => !row.configured && row.entry.settingsNs !== '')
  // Offer the detected local runtime only until it has a configured route: once
  // adopted, the `local` route joins the rows above like any other provider.
  const showLocalRuntime = localRuntime?.available === true
    && !state.rows.some(row => row.entry.provider === LOCAL_ROUTE)
  const addTarget = adding ? editing : undefined
  const addNamespace = addTarget === undefined ? undefined : state.namespaces.get(addTarget.settingsNs)
  // Hand-declared routes live in the pi-ai namespace, which is also the only
  // one whose schema names the protocols one may speak; without it mounted
  // there is nothing to declare and the entry point stays disabled.
  const piAi = state.namespaces.get('llm-pi-ai')
  const protocols = protocolChoices(piAi, schema)
  const declareRevision = piAi?.revision ?? 0

  return (
    <div className={styles['section']}>
      <h2 className={styles['title']}>{t('title')}</h2>
      <p className={styles['intro']}>{t('intro')}</p>
      {!state.writable && state.status === 'ready' ? <p className={styles['notice']}>{t('readOnly')}</p> : null}
      {savedIdentity === undefined
        ? null
        : (
          <p className={styles['savedNotice']} role="status" aria-live="polite">
            {providerCopy(t('savedProvider'), savedIdentity)}
          </p>
        )}
      <DefaultModelControl api={api} controller={controller} t={t} {...defaultModelProps(state)} />
      <p className={`${styles['groupLabel']} ${styles['orderApiKey']}`}>{t('apiKeyProvidersLabel')}</p>
      <ul className={`${styles['rows']} ${styles['orderApiKey']}`}>
        {configured.map((row) => {
          const target = targetOf(row)
          const namespace = state.namespaces.get(target.settingsNs)
          /* v8 ignore next -- the join marks a row configured only when its namespace resolved */
          if (namespace === undefined) return null
          if (needsSetup(row, anyUsable) && !dismissedSetup.has(row.entry.provider)) {
            // First-run posture: the provider exists but has no key — the
            // setup card IS its presence on the page, until the user closes it.
            return (
              <li key={row.entry.provider} className={styles['setupCard']}>
                {renderProviderEditor({
                  target,
                  namespace,
                  schema,
                  api,
                  t,
                  readOnly: !state.writable,
                  onClose: (changed) => { closeSetup(changed, target) },
                })}
              </li>
            )
          }
          const open = !adding && editing?.provider === row.entry.provider
          // A route that names a credential reference gets the traffic light;
          // native and ambient-auth routes stay unmarked as they did before.
          const hasKeyRef = row.apiKeyEnv !== undefined
          const credentialMissing = hasKeyRef && row.credential?.configured === false
          // The dot is a traffic light over the live probe: a missing key is red
          // before any probe runs, then reachability decides green vs red, with
          // amber while the endpoint is still being interrogated. A route no
          // probe runs for (unknown) is Available: green only after a check.
          const dotKind: 'connected' | 'checking' | 'error' | 'available' = credentialMissing
            ? 'error'
            : row.connection === 'connected'
              ? 'connected'
              : row.connection === 'error'
                ? 'error'
                : row.connection === 'checking' ? 'checking' : 'available'
          const dotClass = dotKind === 'connected'
            ? 'credentialDotConfigured'
            : dotKind === 'error'
              ? 'credentialDotMissing'
              : dotKind === 'checking' ? 'credentialDotChecking' : 'credentialDotAvailable'
          const dotLabel = dotKind === 'connected'
            ? t('connectionOk')
            : dotKind === 'error'
              ? (credentialMissing ? t('credentialMissing') : t('connectionError'))
              : dotKind === 'checking' ? t('connectionChecking') : t('connectionAvailable')
          return (
            <li key={row.entry.provider} className={styles['rowCard']}>
              <div className={styles['rowHead']}>
                <span className={styles['rowIdentity']}>
                  <ProviderMark logo={row.logo} name={row.entry.displayName} className={styles['providerMark']} />
                  <span className={styles['rowName']}>{row.entry.displayName}</span>
                  {/* Only the adapter can tell a hand-declared route from a
                      shipped one it also has a stored profile for, so the tag
                      follows its answer and stays off when it gives none. */}
                  {row.entry.declared === true
                    ? <span className={styles['rowTag']}>{t('customTag')}</span>
                    : null}
                  {hasKeyRef
                    ? (
                      <span
                        className={`${styles['credentialDot']} ${styles[dotClass]}`}
                        role="img"
                        aria-label={dotLabel}
                        title={dotLabel}
                      />
                    )
                    : null}
                </span>
                <span className={styles['rowActions']}>
                  {hasKeyRef
                    ? (
                      <button
                        type="button"
                        className={styles['secondaryButton']}
                        aria-label={providerCopy(t('testConnection'), target)}
                        onClick={() => { void controller.retestConnection(row.entry.provider, row.entry.settingsNs) }}
                      >
                        {t('test')}
                      </button>
                    )
                    : null}
                  <button
                    type="button"
                    className={styles['secondaryButton']}
                    aria-label={providerCopy(t('editProvider'), target)}
                    onClick={() => {
                      setSavedTarget(undefined)
                      // One card at a time: leaving `declaring` set would show
                      // the create card beside this editor, and closing either
                      // one discards the other's draft.
                      setDeclaring(false)
                      setAdding(false)
                      setEditing(open ? undefined : target)
                    }}
                  >
                    {t('edit')}
                  </button>
                  {row.removable
                    ? (
                      <button
                        type="button"
                        className={styles['dangerButton']}
                        aria-label={providerCopy(t('removeProvider'), target)}
                        disabled={!state.writable}
                        onClick={() => {
                          setSavedTarget(undefined)
                          setDeleteFailure(undefined)
                          setDeleteTarget(target)
                        }}
                      >
                        {t('remove')}
                      </button>
                    )
                    : null}
                </span>
              </div>
              {open
                ? renderProviderEditor({
                  target,
                  namespace,
                  schema,
                  api,
                  t,
                  readOnly: !state.writable,
                  onClose: (changed) => { closeEditor(changed, target) },
                })
                : null}
            </li>
          )
        })}
      </ul>
      {showLocalRuntime
        ? (
          <p className={`${styles['groupLabel']} ${styles['orderLocal']}`}>{t('localSectionLabel')}</p>
        )
        : null}
      {showLocalRuntime
        ? (
          <div className={`${styles['rowCard']} ${styles['orderLocal']}`}>
            <div className={styles['rowHead']}>
              <span className={styles['rowIdentity']}>
                <ProviderMark logo="ollama" name="Ollama" className={styles['providerMark']} />
                <span className={styles['rowName']}>{t('localRuntimeTitle')}</span>
              </span>
              <span className={styles['rowActions']}>
                <button
                  type="button"
                  className={styles['secondaryButton']}
                  disabled={localBusy || !state.writable}
                  onClick={addLocalRuntime}
                >
                  {localBusy ? t('localRuntimeAdding') : t('localRuntimeUse')}
                </button>
              </span>
            </div>
            <p className={styles['intro']}>{t('localRuntimeDescription')}</p>
            {localFailure === undefined ? null : <p className={styles['error']}>{localFailure}</p>}
          </div>
        )
        : null}
      <p className={`${styles['groupLabel']} ${styles['orderSignin']}`}>{t('accountSigninLabel')}</p>
      {providers.map((provider) => {
        const phase = oauthPhase[provider.id] ?? 'idle'
        const authUrl = oauthAuthUrl[provider.id] ?? ''
        // onConnecting always writes '' to oauthCode[id] before the auth URL is
        // set, so once phase==='connecting' && authUrl!=='' the code entry is
        // '' (not undefined). The null branch below is unreachable from there.
        /* v8 ignore next -- see comment above: code is always a string (possibly empty) while authUrl is non-empty */
        const deviceCode = oauthCode[provider.id] !== undefined ? <><br />{t('connectDeviceCode')} <code>{oauthCode[provider.id]}</code></> : null
        return (
          <div key={provider.id} className={`${styles['rowCard']} ${styles['orderSignin']}`}>
            <div className={styles['rowHead']}>
              <span className={styles['rowIdentity']}>
                <ProviderMark logo={provider.logo} name={provider.name} className={styles['providerMark']} />
                <span className={styles['rowName']}>{provider.name}</span>
                {phase === 'connected'
                  ? (
                    <span
                      className={`${styles['credentialDot']} ${styles['credentialDotConfigured']}`}
                      role="img"
                      aria-label={t('credentialConfigured')}
                      title={t('credentialConfigured')}
                    />
                  )
                  : null}
              </span>
              <span className={styles['rowActions']}>
                {phase === 'connected'
                  ? (
                    <button
                      type="button"
                      className={styles['dangerButton']}
                      onClick={() => { disconnectOAuth(provider.id) }}
                    >
                      {t('disconnect')}
                    </button>
                  )
                  : (
                    <button
                      type="button"
                      className={styles['secondaryButton']}
                      disabled={phase === 'connecting'}
                      onClick={() => { connectOAuth(provider.id, provider.name) }}
                    >
                      {phase === 'connecting' ? t('connecting') : fill('connectProvider', provider.name)}
                    </button>
                  )}
              </span>
            </div>
            {phase === 'connecting' && authUrl !== ''
              ? (
                <p className={styles['intro']}>
                  {t('connectAuthorise')}
                  {' '}
                  <a href={authUrl} target="_blank" rel="noopener noreferrer">{authUrl}</a>{deviceCode}
                </p>
              )
              : null}
            {phase === 'connected'
              ? <p className={styles['intro']}>{t('connectConnected')}</p>
              : null}
            {phase === 'error'
              ? <p className={styles['error']}>{t('connectFailed')}</p>
              : null}
          </div>
        )
      })}
      <div className={`${styles['addBlock']} ${styles['orderApiKey']}`}>
        {addTarget !== undefined && addNamespace !== undefined
          ? (
            <div className={styles['addCard']}>
              <div className={styles['field']}>
                <span className={styles['fieldLabel']}>{t('provider')}</span>
                <select
                  className={`${styles['input']} ${styles['selectInput']}`}
                  value={addTarget.provider}
                  aria-label={t('provider')}
                  onChange={(event) => {
                    const row = addable.find(candidate => candidate.entry.provider === event.target.value)
                    /* v8 ignore next -- the select only lists addable rows */
                    if (row === undefined) return
                    setEditing(targetOf(row))
                  }}
                >
                  {addable.map(row => (
                    <option key={row.entry.provider} value={row.entry.provider}>{row.entry.displayName}</option>
                  ))}
                </select>
              </div>
              <ProviderEditor
                key={addTarget.provider}
                provider={addTarget.provider}
                displayName={addTarget.displayName}
                hideTitle
                namespace={addNamespace}
                schema={schema}
                settingsPath={addTarget.settingsPath}
                api={api}
                t={t}
                readOnly={!state.writable}
                onClose={(changed) => { closeEditor(changed, addTarget) }}
              />
            </div>
          )
          : declaring
            ? (
              <div className={styles['addCard']}>
                <CustomProviderCard
                  taken={state.rows.map(row => row.entry.provider)}
                  protocols={protocols}
                  revision={declareRevision}
                  api={api}
                  t={t}
                  readOnly={!state.writable}
                  onClose={(changed) => {
                    setDeclaring(false)
                    if (changed) void controller.load()
                  }}
                />
              </div>
            )
            : (
              // One row for the two ways to gain a provider: adopt one the
              // adapter already knows, or declare one it does not. Side by side
              // and equal-width so they read as siblings and line up with the
              // rows above, rather than two pills of different lengths.
              <div className={styles['addActions']}>
                <button
                  type="button"
                  className={styles['addButton']}
                  disabled={addable.length === 0 || !state.writable}
                  onClick={() => {
                    const first = addable[0]
                    /* v8 ignore next -- the button is disabled while nothing is addable */
                    if (first === undefined) return
                    setSavedTarget(undefined)
                    setDeclaring(false)
                    setAdding(true)
                    setEditing(targetOf(first))
                  }}
                >
                  {/* Same glyph as the composer's attach button. */}
                  <IconPlusOutline16 size={14} />
                  {t('add')}
                </button>
                <button
                  type="button"
                  className={styles['addButton']}
                  disabled={protocols.length === 0 || !state.writable}
                  onClick={() => {
                    setSavedTarget(undefined)
                    setAdding(false)
                    setEditing(undefined)
                    setDeclaring(true)
                  }}
                >
                  <IconPlusOutline16 size={14} />
                  {t('customAdd')}
                </button>
              </div>
            )}
      </div>
      <Modal
        open={deleteTarget !== undefined}
        onClose={closeDelete}
        title={deleteTarget === undefined ? '' : providerCopy(t('deleteTitle'), deleteTarget)}
        closeLabel={t('close')}
        description={deleteTarget === undefined
          ? ''
          : providerCopy(
            deleteTarget.credentialRef === undefined
              ? t('deleteDescription')
              : t('deleteDescriptionWithCredential'),
            deleteTarget,
          )}
        className={styles['deleteDialog'] as string}
        footer={(
          <>
            <Button variant="outline" autoFocus disabled={deleting} onClick={closeDelete}>
              {t('cancel')}
            </Button>
            <Button
              variant="outline"
              className={styles['deleteConfirm']}
              disabled={deleting}
              onClick={confirmDelete}
            >
              {deleteTarget === undefined
                ? ''
                : providerCopy(deleting ? t('deleting') : t('deleteConfirm'), deleteTarget)}
            </Button>
          </>
        )}
      >
        {deleteFailure === undefined ? null : <p className={styles['error']}>{deleteFailure}</p>}
      </Modal>
    </div>
  )
}
