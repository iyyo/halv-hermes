import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  DesktopButton, IconEditOutlineRegular, IconEyeOutlineRegular, IconLayersOutlineRegular, IconProjectAddOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ConversationContentProps } from '../contract/slots.ts'
import css from './HeroShell.module.css'

const shortcuts = [
  ['hero.cadValve', IconEditOutlineRegular],
  ['hero.cadRestore', IconProjectAddOutlineRegular],
  ['hero.cadRead', IconEyeOutlineRegular],
  ['hero.cadModel', IconLayersOutlineRegular],
] as const

export function CadHomeLinks({ t, useSessions, openSession, compose }: {
  t: ConversationContentProps['t']
  useSessions: ConversationContentProps['useSessions']
  openSession: (id: SessionId) => void
  compose: ((text: string) => void) | undefined
}) {
  const catalog = useSessions((snapshot: SessionListState) => snapshot)
  const recent = catalog.ids.map(id => catalog.byId[id])
    .filter(session => session !== undefined)
    .filter(session => !session.blank && session.origin !== 'side' && session.origin !== 'subagent')
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 2)
  return <div className={css.cadLinks}>
    <div className={css.cadShortcuts}>
      {shortcuts.map(([key, Icon]) => <DesktopButton key={key} type="button" className={css.cadShortcut}
        tapScale={0.98} disabled={compose === undefined}
        onClick={() => compose?.(t(key))}>
        <Icon size={18} />
        <span className={css.cadShortcutLabel}>{t(key)}</span>
      </DesktopButton>)}
    </div>
    {recent.length > 0 && <div className={css.cadRecent}>
      <span>{t('hero.cadRecent')}</span>
      {recent.map(session => <button type="button" key={session.id} title={session.displayTitle}
        onClick={() => openSession(session.id)}>
        <span>{session.displayTitle}</span>
      </button>)}
    </div>}
  </div>
}
