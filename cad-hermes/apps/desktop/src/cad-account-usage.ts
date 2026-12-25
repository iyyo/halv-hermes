import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { cadManagementAccess } from './cad-management.ts'
import { DESKTOP_IPC } from './ipc.ts'

async function request(path: string, method: 'GET' | 'POST', allowUnavailable = false): Promise<unknown> {
  const { origin, key, device } = await cadManagementAccess()
  const response = await fetch(new URL(path, origin), {
    method,
    headers: { 'X-Cad-Desktop-Key': key, 'X-Cad-Desktop-Device': device },
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  })
  if (allowUnavailable && response.status === 404) return { unavailable: true }
  if (!response.ok) throw new Error('CAD 账号请求失败')
  const envelope = await response.json()
  if (envelope.code !== 200 || !envelope.data) throw new Error('CAD 账号请求失败')
  return envelope.data
}

function historyPath(query: unknown): string {
  if (!query || typeof query !== 'object') throw new Error('无效的用量请求')
  const { view, date, month, kind, id, cursor } = query as Record<string, unknown>
  const root = '/cad/desktop/account-usage'
  const types = ['chat', 'skill', 'drawing']
  const params = new URLSearchParams()
  if (view === 'month' && typeof month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    params.set('month', month)
    return `${root}/month?${params}`
  }
  if (view === 'detail' && typeof kind === 'string' && types.includes(kind)
    && typeof id === 'string' && /^(?:\d{1,19}|[a-f0-9-]{36})$/.test(id)) return `${root}/events/${kind}/${id}`
  if (view !== 'events' && view !== 'points') throw new Error('无效的用量请求')
  if (view === 'events' || date !== undefined) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('无效的用量日期')
    params.set('date', date)
  }
  if (view === 'events') {
    if (typeof kind !== 'string' || !['all', ...types].includes(kind)) throw new Error('无效的用量类型')
    params.set('kind', kind)
  }
  if (cursor !== undefined) {
    if (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(cursor)) throw new Error('无效的分页游标')
    params.set('cursor', cursor)
  }
  return `${root}/${view}?${params}`
}

export function registerCadAccountUsage(ipc: Pick<IpcMain, 'handle'>, assertSender: (event: IpcMainInvokeEvent) => void): void {
  ipc.handle(DESKTOP_IPC.cadUsageRead, (event) => {
    assertSender(event)
    return request('/cad/desktop/account-usage', 'GET')
  })
  ipc.handle(DESKTOP_IPC.cadUsageHistory, (event, query: unknown) => {
    assertSender(event)
    const path = historyPath(query)
    return request(path, 'GET', !(query && typeof query === 'object' && 'view' in query && query.view === 'detail'))
  })
  ipc.handle(DESKTOP_IPC.cadCheckin, async (event) => {
    assertSender(event)
    await request('/cad/desktop/checkin', 'POST')
    return request('/cad/desktop/account-usage', 'GET')
  })
}
