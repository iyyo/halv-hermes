import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { deliverLocalDrawing } from '../src/cad-local-delivery.ts'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'halv-delivery-test-')) })
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it('returns the paired files from live CAD without an independent converter', async () => {
  const result = await deliverLocalDrawing({ root, script: '', input: '{}', name: '四孔法兰', progress: vi.fn(),
    async draw(dwg, pdf) {
      await writeFile(dwg, 'AC1032 fixture')
      await writeFile(pdf, '%PDF-1.7 fixture')
      return true
    },
  })
  expect(result).toMatchObject({ live: true, dwgPath: expect.stringMatching(/四孔法兰\.dwg$/u),
    pdfPath: expect.stringMatching(/四孔法兰\.pdf$/u) })
})

it('rejects a DXF mislabeled as DWG', async () => {
  await expect(deliverLocalDrawing({ root, script: '', input: '{}', name: '测试图纸', progress: vi.fn(),
    async draw(dwg, pdf) {
      await writeFile(dwg, '0\nSECTION\n')
      await writeFile(pdf, '%PDF-1.7 fixture')
      return true
    },
  })).rejects.toThrow('CAD 导出文件格式无效')
})

it('reports the missing converter and cleans up an unstarted drawing', async () => {
  vi.stubEnv('HALV_CAD_DXF2DWG', '')
  vi.stubEnv('HALV_CAD_DWGREAD', '')
  await expect(deliverLocalDrawing({ root, script: '', input: '{}', name: '测试图纸', progress: vi.fn(),
    draw: async () => false,
  })).rejects.toThrow('HALV_CAD_DXF2DWG')
  expect(await readdir(root)).toEqual([])
})

it('falls back after refusal and preserves the AutoCAD output directory', async () => {
  vi.stubEnv('HALV_CAD_DXF2DWG', '')
  vi.stubEnv('HALV_CAD_DWGREAD', '')
  const progress = vi.fn()
  await expect(deliverLocalDrawing({ root, script: '', input: '{}', name: '测试图纸', progress,
    async draw(dwg) {
      await writeFile(dwg, 'AC1032 AutoCAD partial output')
      return 'rejected'
    },
  })).rejects.toThrow('HALV_CAD_DXF2DWG')
  expect(progress).toHaveBeenCalledWith('AutoCAD 重试 3 次后仍拒绝调用，正在使用独立转换器出图')
  expect(await readdir(root)).toHaveLength(1)
})
