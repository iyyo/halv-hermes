/** Session-scoped status of the chat drawing operation. */
import { useEffect, useState } from 'react'
type LocalCadApi = {
  cadDrawing(request: unknown): Promise<unknown>
  cadDrawingSubscribe?(listener: (event: { sessionId: string; jobId: string; type: string; text?: string }) => void): () => void
}

/** Display live drawing updates alongside the active conversation composer. */
export function LocalCadProgress({ sessionId }: { sessionId: string }) {
  const api = (window as Window & { dshDesktop?: LocalCadApi }).dshDesktop
  const [status, setStatus] = useState<string>()
  const [complete, setComplete] = useState<string>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    return api?.cadDrawingSubscribe?.(event => {
      if (event.sessionId !== sessionId || (event.type !== 'local-progress' && event.type !== 'local-completed')) return
      setStatus(event.text)
      setComplete(event.type === 'local-completed' ? event.jobId : undefined)
      setError(undefined)
    })
  }, [api, sessionId])
  function open(format: 'dwg' | 'pdf' | 'folder') {
    setError(undefined)
    void api?.cadDrawing({ action: 'local-open', sessionId, jobId: complete, format })
      .catch(() => setError('无法打开文件，请检查本机是否安装了对应软件，或打开所在文件夹。'))
  }
  return status ? <div>
    <p role="status">{status}</p>
    {complete && <div>
      <button type="button" onClick={() => open('dwg')}>打开 DWG</button>
      <button type="button" onClick={() => open('pdf')}>打开 PDF</button>
      <button type="button" onClick={() => open('folder')}>打开所在文件夹</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </div> : null
}
