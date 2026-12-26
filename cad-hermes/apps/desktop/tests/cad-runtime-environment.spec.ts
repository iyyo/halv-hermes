import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { configureCadRuntimeEnvironment } from '../src/cad-runtime-environment.ts'

vi.mock('node:fs', () => ({ existsSync: (path: string) => !path.includes('missing') }))

it('discovers installed drawing tools without overwriting explicit configuration', () => {
  const environment = { LOCALAPPDATA: 'C:/Users/test/AppData/Local', HALV_CAD_PYTHON: 'D:/custom/python.exe' }
  configureCadRuntimeEnvironment(environment)
  expect(environment).toEqual({ LOCALAPPDATA: 'C:/Users/test/AppData/Local',
    HALV_CAD_PYTHON: 'D:/custom/python.exe',
    HALV_CAD_DXF2DWG: join(environment.LOCALAPPDATA, 'OmniCAD', 'libredwg', 'dxf2dwg.exe'),
    HALV_CAD_DWGREAD: join(environment.LOCALAPPDATA, 'OmniCAD', 'libredwg', 'dwgread.exe'),
  })
})

it('keeps absent executable settings absent', () => {
  const environment = { LOCALAPPDATA: 'C:/missing' }
  configureCadRuntimeEnvironment(environment)
  expect(environment).toEqual({ LOCALAPPDATA: 'C:/missing' })
})
