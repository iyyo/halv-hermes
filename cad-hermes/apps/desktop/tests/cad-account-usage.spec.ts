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
