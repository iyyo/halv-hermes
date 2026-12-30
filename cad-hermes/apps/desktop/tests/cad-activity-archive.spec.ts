/** 桌面归档的 multipart 附件与服务端回执。 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { archiveDrawing, type RuleUsage } from '../src/cad-activity-archive.ts'
import { cadManagementAccess } from '../src/cad-management.ts'

vi.mock('../src/cad-management.ts', () => ({ cadManagementAccess: vi.fn() }))

const jobId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const drawingId = '6de31263-2a85-4d41-affc-2618259e944d'
const itemId = drawingId + '/left/diameter'
const usage: RuleUsage = { series: 'V1', operation: '精铣', end: 'left', releaseId: null, version: 0, side: 14 }
const inspection = JSON.stringify({
  schemaVersion: 1, jobId,
  items: [{
    itemId,
    design: {
      drawingId, part: 'stem', ruleVersion: 'stem/1',
      featureId: 'left', dimensionId: 'left-diameter', name: '中心孔直径', statement: 'Ø2.5', unit: 'mm',
      nominal: 2.5, lowerLimit: null, upperLimit: null, cadValue: 2.5, handle: 'AC',
    },
    positions: [{ id: itemId + '/1', label: '左端中心孔' }],
  }],
})
const accepted = { code: 200, data: { inspectionArchived: true } }
const send = vi.fn<typeof fetch>()
let root: string
let drawing: string
let preview: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'halv-activity-archive-'))
  drawing = join(root, '阀杆.dwg')
  preview = join(root, '阀杆.pdf')
  await writeFile(drawing, 'AC1015'.padEnd(1200))
  await writeFile(preview, '%PDF-1.7'.padEnd(1200))
  vi.mocked(cadManagementAccess).mockResolvedValue({ origin: 'https://cad.example.test', key: 'test', device: 'device' })
  vi.stubGlobal('fetch', send)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  await rm(root, { recursive: true, force: true })
})

function archiveBody() {
  expect(send).toHaveBeenCalledOnce()
  const body = send.mock.calls[0]?.[1]?.body
  if (!(body instanceof FormData)) throw new Error('归档请求缺少 multipart 表单')
  return body
}

it('在当前图版的 DWG、PDF 和企标旁附上唯一的 UTF-8 检验清单文件', async () => {
  send.mockResolvedValueOnce(Response.json(accepted))
  await archiveDrawing(jobId, drawing, preview, usage, inspection)
  const body = archiveBody()
  expect(send.mock.calls[0]?.[0]).toHaveProperty('href', 'https://cad.example.test/cad/desktop/drawing-archive/' + jobId)
  expect(send.mock.calls[0]?.[1]?.method).toBe('POST')
  expect(body.get('dwg')).toMatchObject({ name: '阀杆.dwg', type: 'application/octet-stream' })
  expect(body.get('pdf')).toMatchObject({ name: 'drawing.pdf', type: 'application/pdf' })
  expect(body.get('ruleUsage')).toBe(JSON.stringify(usage))
  expect(body.getAll('inspection')).toHaveLength(1)
  const file = body.get('inspection')
  if (!file || typeof file === 'string') throw new Error('检验清单必须是文件')
  expect(file).toMatchObject({ name: 'inspection.json', type: 'application/json', size: Buffer.byteLength(inspection) })
  expect(await file.text()).toBe(inspection)
})

it.each([
  { code: 200 },
  { code: 200, inspectionArchived: true },
  { code: 200, data: { inspectionArchived: false } },
  { code: 200, data: { inspectionArchived: 'true' } },
  { code: 409, data: { inspectionArchived: true } },
])('携带清单时拒绝未明确确认归档成功的回执 %j', async (receipt) => {
  send.mockResolvedValueOnce(Response.json(receipt))
  await expect(archiveDrawing(jobId, drawing, preview, undefined, inspection)).rejects.toThrow('cad_archive_rejected')
  expect(archiveBody().has('inspection')).toBe(true)
})

it('按 UTF-8 字节接受恰好 8 MiB 的清单，超出一个字节即在发送前拒绝', async () => {
  const limit = 8 * 1024 * 1024
  const full = inspection + ' '.repeat(limit - Buffer.byteLength(inspection))
  send.mockResolvedValueOnce(Response.json(accepted))
  await archiveDrawing(jobId, drawing, preview, undefined, full)
  expect(archiveBody().get('inspection')).toMatchObject({ size: limit })
  await expect(archiveDrawing(jobId, drawing, preview, undefined, full + ' ')).rejects.toThrow('cad_archive_file_size')
  expect(send).toHaveBeenCalledOnce()
})

it('旧式非检验图只上传 DWG 和 PDF，接受原成功回执', async () => {
  send.mockResolvedValueOnce(Response.json({ code: 200 }))
  await archiveDrawing(jobId, drawing, preview)
  const body = archiveBody()
  expect(body.has('inspection')).toBe(false)
  expect(body.has('pdf')).toBe(true)
})

it('原生绘图沿用几何预览和原成功回执', async () => {
  send.mockResolvedValueOnce(Response.json({ code: 200 }))
  await archiveDrawing(jobId, drawing, [])
  const body = archiveBody()
  expect(body.has('inspection')).toBe(false)
  expect(body.get('geometry')).toBe('[]')
})
