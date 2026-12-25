import { useEffect, useState } from 'react'

export type ActivityKind = 'chat' | 'skill' | 'drawing'
export type ActivityFilter = ActivityKind | 'all'
export type HistoryQuery =
  | { view: 'month'; month: string }
  | { view: 'events'; date: string; kind: ActivityFilter; cursor?: string }
  | { view: 'points'; date?: string; cursor?: string }
  | { view: 'detail'; kind: ActivityKind; id: string }
export interface MonthlyUsage {
  days: ReadonlyArray<Record<ActivityKind, number> & { date: string; checkedIn: boolean }>
}
export interface Activity {
  kind: ActivityKind
  id: string
  occurredAt: string
  label: string
  model?: string | null
  version?: string | null
  status?: string | null
}
export interface ActivityDetail {
  question?: string
  answer?: string
  model?: string
  durationMs?: number
  status?: string
  label?: string
  version?: string
  formats?: string
}
export interface PointsEntry {
  id: number
  occurredAt: string
  description: string
  delta: number
  balanceAfter: number
}
export interface Page<T> { items: readonly T[]; nextCursor: string | null }
export interface ActivityPage extends Page<Activity> { counts: Record<ActivityKind, number> }
export type HistoryRead = (query: HistoryQuery) => Promise<unknown>
interface HistoryResult<T> {
  key: string
  revision: number
  scope: string | undefined
  value?: T
  previousValue?: T
  unavailable?: boolean
  error?: boolean
}

export function useHistory<T>(read: HistoryRead | undefined, query: HistoryQuery | undefined, revision: number, scope?: string): HistoryResult<T> {
  const key = query ? JSON.stringify(query) : ''
  const [result, setResult] = useState<HistoryResult<T>>()
  useEffect(() => {
    if (!key || !read) return
    let active = true
    void read(JSON.parse(key) as HistoryQuery).then(value => {
      if (!active) return
      if (value && typeof value === 'object' && 'unavailable' in value) setResult({ key, revision, scope, unavailable: true })
      else setResult({ key, revision, scope, value: value as T })
    }).catch(() => { if (active) setResult({ key, revision, scope, error: true }) })
    return () => { active = false }
  }, [read, key, revision, scope])
  if (result?.key === key && result.revision === revision && result.scope === scope) return result
  if (read && scope !== undefined && result?.scope === scope && result.revision === revision && result.value !== undefined) {
    return { key, revision, scope, previousValue: result.value }
  }
  return { key, revision, scope, unavailable: !read }
}

export function usageTime(timestamp: string): string {
  return timestamp.replace('T', ' ').replace(/(\d{2}:\d{2}):\d{2}(?:\.\d+)?/, '$1')
}
