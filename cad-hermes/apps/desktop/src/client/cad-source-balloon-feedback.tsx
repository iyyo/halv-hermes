import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { progressLabel, type Delivery } from './cad-source-balloon-delivery.ts'
import './cad-source-balloon-loading.css'

type Props = {
  saving: Delivery | undefined
  error: string | undefined
  page: number | undefined
  retry: (() => void) | undefined
}

export function SourceBalloonLoading() {
  return <div className="halv-source-balloon-loading" role="status">
    <div className="halv-source-balloon-loading-paper" aria-hidden="true">
      <span className="halv-source-balloon-loading-drawing" />
      <span className="halv-source-balloon-loading-scan" />
    </div>
    <span>{progressLabel(undefined)}</span>
  </div>
}

/** Only failed reads can reload the page. Save and export failures keep the draft open. */
export function SourceBalloonFeedback({ saving, error, page, retry }: Props) {
  if (!error) return <div role="status" className={fields.head}>
    <StateDot state="ongoing" />{progressLabel(saving)}
  </div>
  return <div className="halv-restore-toolbar">
    <span role="alert" className={fields.invalid}>
      {retry && page !== undefined && <span>第 {page} 页 · </span>}
      <span>{error}</span>
    </span>
    {retry && <Button size="sm" onClick={retry}>重新读取</Button>}
  </div>
}
