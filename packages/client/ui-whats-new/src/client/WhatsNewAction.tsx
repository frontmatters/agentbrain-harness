/**
 * What's new entry point at the sidebar foot plus the dialog it opens. The
 * row carries an unread dot while the newest release has not been opened;
 * opening the dialog marks it seen. The dialog lists every release with its
 * lines grouped by kind, in the active locale.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import clsx from 'clsx'
import {
  Button, IconCloseOutline16, IconSparkle16, Modal, Tooltip,
} from '@agentbrain-harness/client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@agentbrain-harness/client-ui-slots'
import type {} from '@agentbrain-harness/client-ui-sidebar/client'
import { KIND_LABEL, KIND_ORDER } from '../kinds.ts'
import type { WhatsNewRelease } from '../releases/index.ts'
import type { WhatsNewActionFace } from './contract.ts'
import css from './WhatsNewAction.module.css'

/** Full entry props composed by the sidebar footer-action slot. */
export type WhatsNewActionProps =
  PropsRuntime<'sidebar.footer.action'> & InjectFace<WhatsNewActionFace> & PropsLocale<'whats-new'>

/**
 * One release section: headline, version and date, the scope note, then one
 * heading and list per kind, in the changelog's order.
 * @param props.release - the release to render.
 * @param props.t - the namespace translate function.
 * @returns the section element.
 */
function ReleaseSection({ release, t }: { release: WhatsNewRelease; t: WhatsNewActionProps['t'] }) {
  const headingId = useId()
  const version = t('release.version', { version: release.version })
  return (
    <section className={css.release} aria-labelledby={headingId}>
      <h3 id={headingId} className={css.releaseTitle}>
        {release.titleKey === undefined ? version : t(release.titleKey)}
      </h3>
      <p className={css.releaseMeta}>
        {release.titleKey === undefined ? null : <>{version}{' · '}</>}
        <time dateTime={release.date}>{release.date}</time>
      </p>
      {release.noteKey === undefined ? null : <p className={css.releaseNote}>{t(release.noteKey)}</p>}
      {KIND_ORDER.map((kind) => {
        const items = release.items.filter(item => item.kind === kind)
        if (items.length === 0) return null
        return (
          <div key={kind} className={css.group}>
            <h4 className={css.groupTitle} data-kind={kind}>{t(KIND_LABEL[kind])}</h4>
            <ul className={css.items}>
              {items.map(item => <li key={item.key} className={css.item}>{t(item.key)}</li>)}
            </ul>
          </div>
        )
      })}
    </section>
  )
}

/**
 * Render the sidebar entry point and its dialog.
 * @param props - composed slot props.
 * @returns the entry element tree.
 */
export function WhatsNewAction({ wide, releases, onOpen, useSeen, t }: WhatsNewActionProps) {
  const unread = useSeen(state => state.unread)
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const closeButton = useRef<HTMLButtonElement | null>(null)

  const close = useCallback(() => {
    setOpen(false)
    trigger.current?.focus()
  }, [])

  // Entering the dialog lands on its close button, as in the Settings panel.
  useEffect(() => {
    if (open) closeButton.current?.focus()
  }, [open])

  const label = t('trigger')
  return (
    <div className={clsx(css.layer, !wide && css.rail)}>
      <Tooltip label={label} delayMs={500} disabled={wide}>
        <button
          ref={trigger}
          type="button"
          className={css.trigger}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={unread ? t('trigger.unread') : label}
          data-unread={unread ? '' : undefined}
          onClick={() => {
            setOpen(true)
            onOpen()
          }}
        >
          <span className={css.icon} aria-hidden="true">
            <IconSparkle16 size={wide ? 16 : 18} />
            {unread && <span className={css.dot} data-testid="whats-new-dot" />}
          </span>
          {wide && <span className={css.label}>{label}</span>}
        </button>
      </Tooltip>
      <Modal open={open} onClose={close} title={t('title')} headless className={css.dialog as string}>
        <div className={css.header}>
          <h2 className={css.title}>{t('title')}</h2>
          <button
            ref={closeButton}
            type="button"
            className={css.close}
            aria-label={t('close')}
            onClick={close}
          >
            <IconCloseOutline16 size={14} />
          </button>
        </div>
        <div className={css.body}>
          {releases.map(release => <ReleaseSection key={release.id} release={release} t={t} />)}
        </div>
        <div className={css.footer}>
          <Button variant="primary" className={css.done} onClick={close}>{t('close')}</Button>
        </div>
      </Modal>
    </div>
  )
}
