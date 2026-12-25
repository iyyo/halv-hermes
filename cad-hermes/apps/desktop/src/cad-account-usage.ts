import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { cadManagementAccess } from './cad-management.ts'
import { DESKTOP_IPC } from './ipc.ts'

async function request(path: string, method: 'GET' | 'POST'): Promise<unknown> {
  const { origin, key, device } = await cadManagementAccess()
  const response = await fetch(new URL(path, origin), {
    method,
    headers: { 'X-Cad-Desktop-Key': key, 'X-Cad-Desktop-Device': device },
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error('CAD 账号请求失败')
  const envelope = await response.json()
  if (envelope.code !== 200 || !envelope.data) throw new Error('CAD 账号请求失败')
  return envelope.data
}

export function registerCadAccountUsage(ipc: Pick<IpcMain, 'handle'>, assertSender: (event: IpcMainInvokeEvent) => void): void {
  ipc.handle(DESKTOP_IPC.cadUsageRead, (event) => {
    assertSender(event)
    return request('/cad/desktop/account-usage', 'GET')
  })
  ipc.handle(DESKTOP_IPC.cadCheckin, async (event) => {
    assertSender(event)
    await request('/cad/desktop/checkin', 'POST')
    return request('/cad/desktop/account-usage', 'GET')
  })
}
