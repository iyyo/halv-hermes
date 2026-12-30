import { beforeEach, expect, it, vi } from 'vitest'
import { balloonCandidates } from '../src/cad-balloon-candidates.ts'
import { balloonScene } from '../src/cad-balloon-scene.ts'
import { readFeatureSheet } from '../src/cad-feature-sheet.ts'
import { drawingFeedbackHistory, submitDrawingFeedback } from '../src/cad-feedback.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeVersion } from '../src/cad-flange-manifest.ts'
import { inspectionDrawing } from '../src/cad-inspection-read.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { requestCadManagement } from '../src/cad-management.ts'
import { stemVersion } from '../src/cad-part-version.ts'
import { stemInspection, stemManifest } from '../src/cad-stem-manifest.ts'

vi.mock('../src/cad-management.ts', () => ({ requestCadManagement: vi.fn() }))
vi.mock('../src/cad-feature-sheet.ts', () => ({ readFeatureSheet: vi.fn() }))

const post = vi.mocked(requestCadManagement)
const origin = new URL('https://example.test')
const jobId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const sessionId = 'balloon-report'
const ticket = 'd018f1c5-3b3d-4beb-8a20-c536f25f51ff'
const requestId = 'ae54bbdb-40fc-44c8-a492-4661a8eae41b'
const scope = { jobId, sessionId }

beforeEach(() => {
  post.mockReset()
  vi.mocked(readFeatureSheet).mockReset()
})

async function prepare(part: 'stem' | 'flange') {
  const stem = stemVersion.parse({ drawingId: jobId, recipe: {
    units: 'mm', segments: [{ diameter: 30, length: 50 }, { diameter: 40, length: 90 }, { diameter: 24, length: 40 }],
  } })
  const flange = flangeVersion.parse({ drawingId: jobId, recipe: {
    units: 'mm', outerDiameter: 200, boreDiameter: 80, pitchDiameter: 150,
    holeCount: 4, holeDiameter: 18, startAngleDegrees: 0, direction: 'counterclockwise',
  } })
  const version = part === 'stem' ? { stem } : { flange }
  const manifest = part === 'stem' ? stemManifest(stem.recipe, jobId) : flangeManifest(flange)
  const drawing = parseLocalDrawing(JSON.stringify(manifest))
  const inspection = part === 'stem' ? stemInspection(stem.recipe, jobId) : flangeInspection(jobId, flange, drawing)
  const sheet = { ...version, versionId: jobId, inspection, drawing: { ...drawing, drawing_id: jobId } }
  vi.mocked(readFeatureSheet).mockResolvedValue({ sheet, drawing, bytes: Buffer.alloc(0), readback: undefined })
  const store = { read: async (id: string) => id === sessionId
    ? { ...version, jobId, dwgPath: 'drawing.dwg', summary: part } : undefined }
  const file = await inspectionDrawing({ action: 'inspection-read', ...scope }, store)
  const scene = balloonScene(file.drawing, file.sheet)
  const mode = part === 'stem' ? 'group' : 'hole'
  const { candidates } = balloonCandidates({ ...file, scene }, mode)
  const row = candidates.find(item => part === 'stem' || item.positions[0]?.holeId)
  if (!row) throw new Error('测试清单缺少气泡')
  const balloon = { operation: '精车', mode, key: row.key, number: 53, signature: row.signature,
    revision: 2, itemId: row.item.id, problem: part === 'stem' ? '重复' : '错误' }
  const input = { ...scope, action: 'drawing-feedback', category: '气泡', description: '  请复核  ', requestId, balloon }
  const data = { id: ticket, drawingId: jobId, category: '气泡', description: '请复核', balloon,
    featureId: row.positions[0]?.holeId ?? null, state: 'NEW', revision: 1, createdAt: '2026-12-27T12:00:00' }
  return { input, store, data }
}

it.each(['stem', 'flange'] as const)('按本版清单校验 %s 纠错，保留继承编号、工序修订和历史定位', async (part) => {
  const { input, store, data } = await prepare(part)
  post.mockResolvedValueOnce(Response.json({ code: 200, data }))
  await expect(submitDrawingFeedback(input, store, origin)).resolves.toEqual({ ticket })
  const call = post.mock.calls[0]
  expect(call?.[1]).toBe('/cad/desktop/drawing-feedback')
  expect(JSON.parse(call?.[2]?.body ?? '{}')).toEqual({
    drawingId: jobId, requestId, description: '请复核', category: '气泡', balloon: data.balloon,
    ...(data.featureId && { featureId: data.featureId }),
  })
  post.mockResolvedValueOnce(Response.json({ code: 200, data: { rows: [data], total: 1 } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { ticket: data, events: [] } }))
  await expect(drawingFeedbackHistory({ ...scope, action: 'feedback-list', page: 1 }, store, origin))
    .resolves.toEqual({ rows: [data], total: 1 })
  await expect(drawingFeedbackHistory({ ...scope, action: 'feedback-detail', id: ticket }, store, origin))
    .resolves.toEqual({ ticket: data, events: [] })
})

it('拒绝跨会话、未保存、错版、伪造特性和篡改孔实例', async () => {
  const { input, store } = await prepare('flange')
  for (const invalid of [
    { sessionId: 'other' }, { jobId: ticket }, { featureId: 'hole-1' }, { category: '其他' },
    ...[{ revision: 0 }, { number: 0 }, { problem: '其他' }, { operation: '' }, { extra: true }]
      .map(patch => ({ balloon: { ...input.balloon, ...patch } })),
  ]) await expect(submitDrawingFeedback({ ...input, ...invalid }, store, origin)).rejects.toThrow()
  for (const patch of [{ key: '伪造' }, { signature: '旧版' }, { itemId: '其他' }, { mode: 'group' }]) {
    const request = { ...input, balloon: { ...input.balloon, ...patch } }
    await expect(submitDrawingFeedback(request, store, origin)).resolves.toHaveProperty('error')
  }
  expect(post).not.toHaveBeenCalled()
})

it('拒收遗漏定位、换工序、换修订或换编号的回执', async () => {
  const { input, store, data } = await prepare('stem')
  for (const balloon of [null, ...[{ operation: '磨削' }, { revision: 3 }, { number: 54 }, { problem: '错误' }]
    .map(patch => ({ ...input.balloon, ...patch }))]) {
    post.mockResolvedValueOnce(Response.json({ code: 200, data: { ...data, balloon } }))
    await expect(submitDrawingFeedback(input, store, origin)).rejects.toThrow('回执不匹配')
  }
  post.mockResolvedValueOnce(new Response(null, { status: 409 }))
  await expect(submitDrawingFeedback(input, store, origin)).resolves.toHaveProperty('error', expect.stringContaining('重新载入'))
})
