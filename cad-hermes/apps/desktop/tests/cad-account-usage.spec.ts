import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { registerCadAccountUsage } from '../src/cad-account-usage.ts'
import { cadManagementAccess } from '../src/cad-management.ts'
import { DESKTOP_IPC } from '../src/ipc.ts'

vi.mock('../src/cad-management.ts', () => ({ cadManagementAccess: vi.fn() }))

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

it('validates history requests and keeps authentication in the main process', async () => {
  const handle = vi.fn<IpcMain['handle']>()
  const verifySender = vi.fn()
  registerCadAccountUsage({ handle }, verifySender)
  const handler = handle.mock.calls.find(([channel]) => channel === DESKTOP_IPC.cadUsageHistory)?.[1]
  if (!handler) throw new Error('Missing history IPC handler')
  const event = {} as IpcMainInvokeEvent
  vi.mocked(cadManagementAccess).mockResolvedValue({ origin: 'https://cad.example.test', key: 'test-key', device: 'device' })
  const fetch = vi.fn().mockResolvedValue(Response.json({ code: 200, data: { items: [], nextCursor: null } }))
  vi.stubGlobal('fetch', fetch)
  await expect(handler(event, { view: 'events', date: '2026-12-25', kind: 'all' }))
    .resolves.toEqual({ items: [], nextCursor: null })
  expect(fetch.mock.calls[0]?.[0].pathname).toBe('/cad/desktop/account-usage/events')
  expect(fetch.mock.calls[0]?.[0].searchParams.get('date')).toBe('2026-12-25')
  expect(verifySender).toHaveBeenCalledWith(event)
  expect(() => handler(event, { view: 'detail', kind: 'chat', id: '../../secret' })).toThrow('无效的用量请求')
  expect(fetch).toHaveBeenCalledOnce()
  fetch.mockResolvedValueOnce(new Response('', { status: 404 }))
  await expect(handler(event, { view: 'month', month: '2026-12' })).resolves.toEqual({ unavailable: true })
})

it('checks the IPC sender before dispatch and returns refreshed account data after check-in', async () => {
  const handle = vi.fn<IpcMain['handle']>()
  const verifySender = vi.fn()
  registerCadAccountUsage({ handle }, verifySender)
  const handler = handle.mock.calls.find(([channel]) => channel === DESKTOP_IPC.cadCheckin)?.[1]
  if (!handler) throw new Error('Missing check-in IPC handler')
  const event = {} as IpcMainInvokeEvent
  verifySender.mockImplementationOnce(() => { throw new Error('wrong window') })
  await expect(handler(event)).rejects.toThrow('wrong window')
  expect(cadManagementAccess).not.toHaveBeenCalled()

  const access = { origin: 'https://cad.example.test', key: 'test-key', device: 'test-device' }
  vi.mocked(cadManagementAccess).mockResolvedValue(access)
  const usage = { checkin: { checkedIn: true, balance: 10 }, chatTurns: 2 }
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ code: 200, data: usage.checkin }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: usage }))
  vi.stubGlobal('fetch', fetch)
  await expect(handler(event)).resolves.toEqual(usage)
  expect(fetch.mock.calls.map(([url, options]) => [url.pathname, options.method])).toEqual([
    ['/cad/desktop/checkin', 'POST'], ['/cad/desktop/account-usage', 'GET'],
  ])
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({
    headers: { 'X-Cad-Desktop-Key': access.key, 'X-Cad-Desktop-Device': access.device },
    redirect: 'error',
  })
})
