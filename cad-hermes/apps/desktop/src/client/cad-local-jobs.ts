import type { LocalCadApi } from './cad-attachments.ts'

type Listener = Parameters<NonNullable<LocalCadApi['cadDrawingSubscribe']>>[0]
type DrawingEvent = Parameters<Listener>[0]
export type LocalEvent = Omit<DrawingEvent, 'sessionId'>
export type Progress = { jobId: string; action: string; stages: string[] }
export const waiting = '已提交，等待处理'

/** One ordered stream per conversation. Retain no completed files or recipes. */
class LocalJob {
  private retired = new Set<string>()
  private current?: Pick<LocalEvent, 'type' | 'jobId'>
  progress: Progress | undefined
  failure: LocalEvent | undefined

  accept(event: LocalEvent) {
    const { type, jobId } = event
    if (type !== 'local-progress' && type !== 'local-completed' && type !== 'local-failed') return false
    const previous = this.current
    if (this.retired.has(jobId)) {
      if (type !== 'local-progress' || event.text !== '' || previous?.type === 'local-progress') return false
      this.retired.delete(jobId)
    }
    if (previous && previous.jobId !== jobId) {
      if (previous.type === 'local-progress' && type !== 'local-progress') {
        this.retired.add(jobId)
        return false
      }
      this.retired.add(previous.jobId)
    } else if (previous?.type === 'local-completed') {
      // The host can republish a completed summary after an archive failure.
      if (type !== 'local-completed') return false
    } else if (previous?.type === 'local-failed' && type === 'local-progress' && event.text !== '') {
      // Only an explicit start can reopen a failed job with the same ID.
      return false
    }
    this.current = { type, jobId }
    this.failure = type === 'local-failed' ? event : undefined
    if (type !== 'local-progress') {
      this.progress = undefined
      return true
    }
    const text = event.text?.trim()
    const last = this.progress
    const sameJob = last?.jobId === jobId
    if (sameJob && (!text || last.stages.includes(text))) return false
    const stages = sameJob ? last.stages : []
    this.progress = { jobId, action: text || waiting, stages: text ? [...stages, text] : stages }
    return true
  }
}

type Receive = (event: LocalEvent, progress: Progress | undefined) => void

/** The panel outlives its conversation roots. Continue listening while a different chat is active. */
export function trackLocalJobs(api: LocalCadApi) {
  const jobs = new Map<string, LocalJob>()
  const listeners = new Map<string, Set<Receive>>()
  function remember(sessionId: string, job: LocalJob) {
    jobs.delete(sessionId)
    jobs.set(sessionId, job)
    if (jobs.size > 64) {
      for (const [id, entry] of jobs) {
        if (entry.progress || listeners.has(id)) continue
        jobs.delete(id)
        break
      }
    }
  }
  const unsubscribe = api.cadDrawingSubscribe?.((event) => {
    const { sessionId } = event
    const job = jobs.get(sessionId) ?? new LocalJob()
    if (!job.accept(event)) return
    remember(sessionId, job)
    for (const receive of listeners.get(sessionId) ?? []) receive(event, job.progress)
  })
  return {
    restoreResult(sessionId: string, jobId: string) {
      if (jobs.has(sessionId)) return
      const job = new LocalJob()
      job.accept({ jobId, type: 'local-completed' })
      remember(sessionId, job)
    },
    subscribe(sessionId: string, receive: Receive) {
      const group = listeners.get(sessionId) ?? new Set<Receive>()
      group.add(receive)
      listeners.set(sessionId, group)
      const job = jobs.get(sessionId)
      if (job?.progress) receive({ type: 'local-progress', jobId: job.progress.jobId }, job.progress)
      else if (job?.failure) receive(job.failure, undefined)
      return () => {
        group.delete(receive)
        if (!group.size) listeners.delete(sessionId)
      }
    },
    close() {
      unsubscribe?.()
      listeners.clear()
      jobs.clear()
    },
  }
}
