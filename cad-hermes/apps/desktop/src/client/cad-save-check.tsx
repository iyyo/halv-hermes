import { useCallback, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import confirmation from '@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.module.css'
import type { DrawingSave } from '../cad-drawing-events.ts'
import type { LocalCadApi } from './cad-attachments.ts'

type Props = {
  api: LocalCadApi
  sessionId: string
  attempt: DrawingSave
  ready: boolean
  timeout: boolean
  zh: boolean
}

/** Guard the native file dialog before the first save event arrives. */
export function CadSaveButton({ jobId, command, ready, zh }: {
  jobId: string
  command: (action: 'save', jobId: string) => Promise<void>
  ready: boolean
  zh: boolean
}) {
  const [choosing, setChoosing] = useState(false)
  const save = useCallback(() => {
    if (!ready || choosing) return
    setChoosing(true)
    void command('save', jobId).finally(() => { setChoosing(false) })
  }, [ready, choosing, command, jobId])
  return <Button size="sm" variant="primary" disabled={!ready || choosing} onClick={save}>
    {choosing && <StateDot state="ongoing" size={16} />}
    {zh ? '保存 DWG' : 'Save DWG'}
  </Button>
}

/** Inspect a journalled save without selecting a new path or issuing another write. */
export function CadSaveCheck({ api, sessionId, attempt, ready, timeout, zh }: Props) {
  const [state, setState] = useState<'idle' | 'checking' | 'unknown'>('idle')
  const busy = useRef(false)
  const { jobId, attemptId } = attempt
  const check = useCallback(() => {
    if (!ready || busy.current) return
    busy.current = true
    setState('checking')
    void api.cadDrawing({ action: 'verify-save', sessionId, jobId, attemptId }).then((phase) => {
      setState(phase === 'completed' || phase === 'failed' || phase === 'cancelled' ? 'idle' : 'unknown')
    }).catch(() => { setState('unknown') }).finally(() => { busy.current = false })
  }, [api, sessionId, jobId, attemptId, ready])
  const checking = state === 'checking'
  let message = timeout
    ? (zh ? '保存超时，草稿已保留，请核对保存结果' : 'Save timed out. The draft is retained. Verify the save outcome.')
    : (zh ? '保存结果待核对，已保留草稿' : 'Save outcome needs reconciliation. The draft is retained.')
  if (checking) message = zh ? '正在核对保存结果' : 'Checking save outcome'
  else if (!ready) message = zh ? '草稿已保留，请连接 AutoCAD 后核对保存结果。' : 'Draft retained. Connect AutoCAD to check the save.'
  else if (state === 'unknown') message = zh ? '尚未确认保存结果，草稿已保留。请稍后再核对。' : 'Outcome unknown. Draft retained. Check again later.'
  return <div className={fields.field}>
    <div className={fields.head} role="status" aria-atomic="true">
      {checking && <StateDot state="ongoing" size={16} />}
      <span className={confirmation.description}>{message}</span>
    </div>
    <div className={fields.head}>
      <Button size="sm" variant="outline" disabled={!ready || checking} onClick={check}>
        {zh ? '核对保存结果' : 'Check save outcome'}
      </Button>
    </div>
  </div>
}
