import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-session'
import type { DesktopManagementAccess } from './authentication.ts'

/** Archive completed foreground turns using the authenticated desktop identity. */
export function installChatArchive(ctx: Context, access: DesktopManagementAccess, signal: AbortSignal): void {
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end' || event.data.reason.kind !== 'completed' || signal.aborted) return
    const events = session.snapshotEvents()
    const startIndex = events.findLastIndex(item => item.type === 'turn/start' && item.seq < event.seq)
    if (startIndex < 0) return
    const turn = events.slice(startIndex + 1, events.length).filter(item => item.seq < event.seq)
    const question = turn.flatMap(item => item.type === 'user/message' && item.data.source.kind === 'user'
      ? item.data.content.flatMap(block => block.type === 'text' ? [block.text] : []) : []).join('\n')
    const reply = turn.findLast(item => item.type === 'assistant/message')
    if (!question.trim() || reply?.type !== 'assistant/message') return
    if (reply.data.message.content.some(block => block.type === 'tool-call')) return
    const answer = reply.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
    if (!answer.trim()) return
    const id = createHash('sha256').update(JSON.stringify([session.id, event.seq])).digest('hex')
    void fetch(new URL('/cad/desktop/chat-turns/' + id, access.origin), {
      method: 'POST', redirect: 'error',
      headers: { 'content-type': 'application/json', 'x-cad-desktop-key': access.key, 'x-cad-desktop-device': access.device },
      body: JSON.stringify({ question: question.slice(0, 262144), answer: answer.slice(0, 262144),
        model: reply.data.message.source.model, durationMs: Math.max(0, event.time - (events[startIndex]?.time ?? event.time)) }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    }).then(async response => {
      await response.body?.cancel()
      if (!response.ok) console.warn('HALV chat archive failed', response.status)
    }).catch((error: unknown) => {
      if (!signal.aborted) console.warn('HALV chat archive unavailable', error instanceof Error ? error.name : 'unknown')
    })
  })
}
