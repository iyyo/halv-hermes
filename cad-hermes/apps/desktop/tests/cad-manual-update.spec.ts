import { afterEach, expect, it, vi } from 'vitest'
import { createCadManualUpdatePrompt, selectCadManualUpdate } from '../src/cad-manual-update.ts'
import { zh } from '../src/locale.ts'

const origin = new URL('https://cad.example.test')
const installer = (version: string) => ({ version, sizeBytes: 1000,
  installerUrl: new URL(`/profile/desktop-installers/halv-cad-${version}.exe`, origin).href })

afterEach(() => vi.unstubAllGlobals())

it('selects only a newer executable served by the trusted HALV origin', () => {
  const releases = [installer('0.0.5'), installer('0.0.7'), installer('0.0.4'), installer('0.2.3-alpha.4.20261223.2'),
    { ...installer('0.0.8'), installerUrl: 'https://example.test/profile/desktop-installers/halv-cad-0.0.8.exe' },
    { ...installer('0.0.9'), installerUrl: `${installer('0.0.9').installerUrl}?redirect=1` }]
  const payload = { code: 200, data: releases }
  expect(selectCadManualUpdate(payload, origin, '0.0.4')).toEqual({ version: '0.0.7', url: installer('0.0.7').installerUrl })
  expect(selectCadManualUpdate(payload, origin, '0.0.7')).toBeUndefined()
  expect(() => selectCadManualUpdate({ code: 500 }, origin, '0.0.4')).toThrow()
})

it('shares concurrent checks and opens a verified URL only after the user chooses download', async () => {
  const fetch = vi.fn().mockImplementation(() => Response.json({ code: 200, data: [installer('0.0.5')] }))
  vi.stubGlobal('fetch', fetch)
  const show = vi.fn().mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 })
  const openDownload = vi.fn().mockResolvedValue(undefined)
  const open = createCadManualUpdatePrompt({ origin, version: '0.0.4', messages: () => zh,
    canShow: () => true, show, openDownload })

  await Promise.all([open(false), open(true)])
  expect(fetch).toHaveBeenCalledOnce()
  expect(show).toHaveBeenCalledWith(expect.objectContaining({ buttons: ['下载更新', '稍后更新'] }))
  expect(openDownload).not.toHaveBeenCalled()

  await open(true)
  expect(openDownload).toHaveBeenCalledExactlyOnceWith(installer('0.0.5').installerUrl)
})
