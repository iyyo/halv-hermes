import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { balloonCandidates } from './cad-balloon-candidates.ts'
import { balloonScene } from './cad-balloon-scene.ts'
import { inspectionDrawing } from './cad-inspection-read.ts'
import type { CadLocalResultStore } from './cad-local-result-store.ts'
import { requestCadManagement } from './cad-management.ts'
import { feedbackAttachment, feedbackBalloon, feedbackDetail, feedbackHole, feedbackPage, feedbackRegion, feedbackTicket } from './cad-feedback-contract.ts'

const scope = z.strictObject({ sessionId: z.string().min(1).max(256), jobId: z.uuid() })
const historyRequest = z.discriminatedUnion('action', [
  scope.extend({ action: z.literal('feedback-list'), page: z.int().positive() }),
  scope.extend({ action: z.literal('feedback-detail'), id: z.uuid() }),
  scope.extend({
    action: z.literal('feedback-reply'), id: z.uuid(), revision: z.int().positive(), requestId: z.uuid(),
    change: z.enum(['SUPPLY', 'REOPEN']), note: z.string().trim().min(1).max(2000),
  }),
])

const report = scope.extend({
  action: z.literal('drawing-feedback'),
  requestId: z.uuid(),
  description: z.string().trim().min(1).max(2000),
})
const holeReport = report.extend({
  featureId: z.string().min(1).max(128),
  category: z.enum(['孔位', '尺寸', '公差', '结构', '标注', '其他']),
  region: feedbackRegion.optional(),
  attachment: feedbackAttachment.optional(),
  expected: z.string().trim().min(1).max(500).optional(),
  rating: z.literal('ISSUE').optional(),
})

const submission = z.discriminatedUnion('category', [
  holeReport,
  report.extend({ category: z.literal('气泡'), balloon: feedbackBalloon }),
])

const receipt = z.object({
  code: z.literal(200),
  data: feedbackTicket.pick({ id: true, drawingId: true, featureId: true,
    expected: true, region: true, rating: true, attachmentName: true, balloon: true }).extend({
    category: z.string().optional(), description: z.string().optional(),
  }),
})

// 主进程按本版检验清单还原关联。继承编号由服务端在归档锁内按已存修订核对。
async function location(request: z.infer<typeof submission>, store: Pick<CadLocalResultStore, 'read'>) {
  const { sessionId, jobId } = request
  if (request.category === '气泡') {
    const { balloon } = request
    const file = await inspectionDrawing({ action: 'inspection-read', sessionId, jobId }, store)
    const scene = balloonScene(file.drawing, file.sheet)
    const { candidates, issues } = balloonCandidates({ sheet: file.sheet, parentId: file.parentId, scene }, balloon.mode)
    const row = candidates.find(item => item.key === balloon.key)
    if (issues.length || !row || row.item.id !== balloon.itemId || row.signature !== balloon.signature) {
      return { error: '气泡与当前图版的检验特性不匹配，请重新载入工序。' }
    }
    const featureId = balloon.mode === 'hole' ? row.positions[0]?.holeId : undefined
    return { featureId, balloon }
  }
  const { featureId, region, expected, rating, attachment } = request
  const drawing = await store.read(sessionId, jobId)
  const recipe = drawing?.flange?.recipe
  const hole = feedbackHole(featureId)
  const count = hole?.groupId
    ? recipe?.additionalGroups?.find(group => group.id === hole.groupId)?.holeCount
    : recipe?.holeCount
  // A reduced fraction occurs in this pattern exactly when its denominator divides the hole count.
  if (drawing?.jobId !== jobId || !hole || !count || count < 1 || count > 1994 || count % hole.denominator !== 0) {
    return { error: '图纸或孔位已失效，请重新打开图纸。' }
  }
  return { featureId, region, expected, rating, attachment }
}

/** Verify the version and the selected instance before forwarding the report. */
export async function submitDrawingFeedback(input: unknown, store: Pick<CadLocalResultStore, 'read'>, origin?: URL) {
  const request = submission.parse(input)
  const { jobId, category, description, requestId } = request
  const target = await location(request, store)
  if (target.error) return { error: target.error }
  const { featureId, balloon, region, expected, rating, attachment } = target
  if (!origin) return { error: '请先连接企业服务。' }
  const response = await requestCadManagement(origin, '/cad/desktop/drawing-feedback', {
    body: JSON.stringify({ requestId, drawingId: jobId, category, description, ...target }),
    signal: AbortSignal.timeout(15_000),
  })
  if (response.status === 413) return { error: '图片过大，请缩小后重新添加。' }
  if (response.status === 400 && attachment) return { error: '请核对图片格式、尺寸和反馈内容后重试。' }
  if (response.status === 404) return { error: '图纸归档暂不可用，请稍后重试。' }
  if (balloon && (response.status === 400 || response.status === 409)) {
    return { error: '气泡修订或工单内容不匹配，请核对反馈记录并重新载入工序。' }
  }
  if (response.status === 409) return { error: '提交内容与原工单冲突，请先核对反馈记录。' }
  if (response.status === 401 || response.status === 403) return { error: '请核对桌面授权和企业反馈权限。' }
  if (!response.ok) throw new Error('反馈服务暂不可用')
  const { data } = receipt.parse(await response.json())
  if (data.drawingId !== jobId || (data.featureId ?? undefined) !== featureId || (data.expected ?? undefined) !== expected ||
    !isDeepStrictEqual(data.balloon ?? undefined, balloon) ||
    (balloon && (data.category !== category || data.description !== description)) ||
    (data.attachmentName ?? undefined) !== attachment?.name ||
    (data.rating ?? undefined) !== rating ||
    JSON.stringify(data.region ?? undefined) !== JSON.stringify(region)) throw new Error('反馈回执不匹配')
  return { ticket: data.id }
}

const ratingRequest = z.discriminatedUnion('action', [
  scope.extend({ action: z.literal('rating-read') }),
  scope.extend({ action: z.literal('rating-change'), requestId: z.uuid(), rating: z.enum(['PASS', 'WITHDRAW']) }),
])
const ratingReceipt = z.object({
  code: z.literal(200),
  data: z.object({ drawingId: z.uuid(), rating: z.enum(['PASS', 'ISSUE']).nullish() }),
})

/** Negative ratings travel with the report so that cancelling it leaves the prior rating intact. */
export async function drawingRating(input: unknown, store: Pick<CadLocalResultStore, 'read'>, origin?: URL) {
  const request = ratingRequest.parse(input)
  const { jobId, sessionId } = request
  if (!origin) return { error: '请先连接企业服务。' }
  if ((await store.read(sessionId, jobId))?.jobId !== jobId) return { error: '图纸已失效，请重新打开。' }
  const path = '/cad/desktop/drawing-versions/' + jobId + '/rating'
  const response = await requestCadManagement(origin, path, request.action === 'rating-change' ? {
    method: 'PUT', body: JSON.stringify({ requestId: request.requestId, rating: request.rating }),
    signal: AbortSignal.timeout(15_000),
  } : undefined)
  if (response.status === 409) return { error: '评价已变化，请刷新后重试。' }
  if (!response.ok) return { error: '评价暂不可用，请核对图纸归档和企业权限。' }
  const { data } = ratingReceipt.parse(await response.json())
  const rating = data.rating ?? null
  if (data.drawingId !== jobId || (request.action === 'rating-change' &&
      rating !== (request.rating === 'WITHDRAW' ? null : request.rating))) throw new Error('评价回执不匹配')
  return { drawingId: jobId, rating }
}

/** Scope every read and reply to the version opened in the current session. */
export async function drawingFeedbackHistory(input: unknown, store: Pick<CadLocalResultStore, 'read'>, origin?: URL) {
  const request = historyRequest.parse(input)
  const { sessionId, jobId } = request
  if (!origin) return { error: '请先连接企业服务。' }
  const drawing = await store.read(sessionId, jobId)
  if (drawing?.jobId !== jobId) return { error: '图纸已失效，请重新打开。' }
  const root = '/cad/desktop/drawing-feedback'
  const query = '?drawingId=' + jobId
  const mismatch = new Error('工单与当前图纸不匹配')
  if (request.action === 'feedback-list') {
    const response = await requestCadManagement(origin, root + query + '&page=' + String(request.page))
    const { data } = z.object({ code: z.literal(200), data: feedbackPage }).parse(await response.json())
    if (data.rows.some(row => row.drawingId !== jobId)) throw mismatch
    return data
  }
  const path = root + '/' + request.id
  if (request.action === 'feedback-detail') {
    const response = await requestCadManagement(origin, path + query)
    const { data } = z.object({ code: z.literal(200), data: feedbackDetail }).parse(await response.json())
    if (data.ticket.id !== request.id || data.ticket.drawingId !== jobId) throw mismatch
    return data
  }
  const { requestId, revision, change, note } = request
  const response = await requestCadManagement(origin, path + '/actions' + query, {
    body: JSON.stringify({ requestId, revision, action: change, note }), signal: AbortSignal.timeout(15_000),
  })
  if (response.status === 409) return { error: '工单状态已变化，请刷新后核对。' }
  if (!response.ok) return { error: '提交失败，请核对权限或稍后重试。' }
  const { data } = z.object({ code: z.literal(200), data: feedbackTicket }).parse(await response.json())
  if (data.id !== request.id || data.drawingId !== jobId || data.revision <= revision) throw mismatch
  return data
}
