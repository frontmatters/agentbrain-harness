/** General Settings row for the trusted image hosts (chat images that load without a click). */
import { useId, useState } from 'react'
import type { FormEvent } from 'react'
import type { SnapshotStore } from '@agentbrain-harness/client-runtime/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@agentbrain-harness/client-ui-slots'
import { Button, IconCloseOutline16, Input } from '@agentbrain-harness/client-ui-primitives'
import css from './TrustedImageHostsRow.module.css'

/** Registration-side preference face. */
export interface TrustedImageHostsRowInjected {
  hooks: {
    /** Persisted trusted-host list bound as useTrustedImageHosts. */
    trustedImageHosts: SnapshotStore<readonly string[]>
  }
  /** Add one typed host; `invalid` keeps the draft and shows the hint. */
  addTrustedImageHost: (input: string) => 'added' | 'exists' | 'invalid'
  /** Remove one listed host. */
  removeTrustedImageHost: (host: string) => void
}

/** Full Settings-row props. */
export type TrustedImageHostsRowProps =
  PropsRuntime<'settings.general.item'>
  & PropsLocale<'conversation'>
  & InjectFace<TrustedImageHostsRowInjected>

/**
 * Render the trusted image host list with an add field.
 * @param props - composed Settings slot props.
 * @returns the preference row.
 */
export function TrustedImageHostsRow({
  useTrustedImageHosts, addTrustedImageHost, removeTrustedImageHost, t,
}: TrustedImageHostsRowProps) {
  const hosts = useTrustedImageHosts(value => value)
  const [draft, setDraft] = useState('')
  const [invalid, setInvalid] = useState(false)
  const hintId = useId()

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (draft.trim() === '') return
    const result = addTrustedImageHost(draft)
    if (result === 'invalid') {
      setInvalid(true)
      return
    }
    setInvalid(false)
    setDraft('')
  }

  return (
    <div className={css.row}>
      <div className={css.rowText}>
        <div className={css.title}>{t('settings.imageHosts.title')}</div>
        <div className={css.desc}>{t('settings.imageHosts.description')}</div>
      </div>
      {hosts.length === 0
        ? <div className={css.empty}>{t('settings.imageHosts.empty')}</div>
        : (
          <ul className={css.list} aria-label={t('settings.imageHosts.title')}>
            {hosts.map(host => (
              <li key={host} className={css.item}>
                <span className={css.host}>{host}</span>
                <button
                  type="button"
                  className={css.remove}
                  aria-label={t('settings.imageHosts.remove', { host })}
                  title={t('settings.imageHosts.remove', { host })}
                  onClick={() => { removeTrustedImageHost(host) }}
                >
                  <IconCloseOutline16 />
                </button>
              </li>
            ))}
          </ul>
        )}
      <form className={css.form} onSubmit={submit}>
        <Input
          className={css.input ?? ''}
          value={draft}
          placeholder={t('settings.imageHosts.input')}
          aria-label={t('settings.imageHosts.input')}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? hintId : undefined}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => {
            setDraft(event.target.value)
            setInvalid(false)
          }}
        />
        <Button type="submit" variant="outline" className={css.add} disabled={draft.trim() === ''}>
          {t('settings.imageHosts.add')}
        </Button>
      </form>
      {invalid && <div id={hintId} className={css.invalid} role="alert">{t('settings.imageHosts.invalid')}</div>}
    </div>
  )
}
