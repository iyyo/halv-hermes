import { expect, it, vi } from 'vitest'
import { drawingFeedbackHistory, drawingRating, submitDrawingFeedback } from '../src/cad-feedback.ts'
import { flangeInstanceId } from '../src/cad-flange.ts'
import { requestCadManagement } from '../src/cad-management.ts'

vi.mock('../src/cad-management.ts', () => ({ requestCadManagement: vi.fn() }))
const post = vi.mocked(requestCadManagement)
const origin = new URL('https://example.test')
const jobId = '6de31263-2a85-4d41-affc-2618259e944d'
const ticket = 'd018f1c5-3b3d-4beb-8a20-c536f25f51ff'
const input = {
  action: 'drawing-feedback', sessionId: 'demo', jobId, featureId: flangeInstanceId(1, 4),
  category: '孔位', description: ' 第二孔偏移 ', requestId: 'ae54bbdb-40fc-44c8-a492-4661a8eae41b',
}
const store = {
  read: async (session: string) => session === 'demo' ? {
    jobId, summary: '法兰', dwgPath: 'drawing.dwg',
    flange: { drawingId: jobId, recipe: {
      units: 'mm' as const, outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150,
      holeDiameter: 18, holeCount: 4, startAngleDegrees: 0, direction: 'counterclockwise' as const,
    } },
  } : undefined,
}

it('rejects unrelated feedback and binds a reply to the original version and revision', async () => {
  post.mockClear()
  const scope = { sessionId: input.sessionId, jobId }
  const row = { id: ticket, drawingId: jobId, featureId: input.featureId, category: input.category,
    description: '孔位偏移', revision: 3, state: 'NEED_INFO', createdAt: '2026-12-27T10:30:00' }
  const reply = { ...scope, action: 'feedback-reply', id: ticket, revision: 3, requestId: input.requestId,
    change: 'SUPPLY', note: '实测 53.5 mm' }
  await expect(drawingFeedbackHistory({ ...reply, change: 'ACCEPT' }, store, origin)).rejects.toThrow()
  expect(post).not.toHaveBeenCalled()
  post.mockResolvedValueOnce(Response.json({ code: 200, data: { rows: [{ ...row, drawingId: ticket }], total: 1 } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { ticket: row, events: [] } }))
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { ...row, state: 'ACTIVE', revision: 4 } }))
  await expect(drawingFeedbackHistory({ ...scope, action: 'feedback-list', page: 1 }, store, origin)).rejects.toThrow('不匹配')
  expect(await drawingFeedbackHistory({ ...scope, action: 'feedback-detail', id: ticket }, store, origin))
    .toEqual({ ticket: row, events: [] })
  expect(await drawingFeedbackHistory(reply, store, origin)).toHaveProperty('error')
  expect(await drawingFeedbackHistory(reply, store, origin)).toHaveProperty('revision', 4)
  const [, path, options] = post.mock.calls[3]!
  expect(path).toBe('/cad/desktop/drawing-feedback/' + ticket + '/actions?drawingId=' + jobId)
  expect(JSON.parse(options!.body)).toEqual({ requestId: input.requestId, revision: 3, action: 'SUPPLY', note: reply.note })
})

it('只在提交复核事件中接收指向其他图版的修复快照', async () => {
  const createdAt = '2026-12-28T08:00:00'
  const row = { id: ticket, drawingId: jobId, category: '孔位', description: '孔数有误', revision: 3, state: 'REVIEW', createdAt }
  const repair = { jobId: input.requestId, createdAt, regression: '已核对八个孔位',
    changes: [{ name: '孔数', before: '4 个', after: '8 个' }] }
  const event = { revision: 3, action: 'SUBMIT', createdAt, note: '调整孔数', repair }
  const detail = { sessionId: input.sessionId, jobId, action: 'feedback-detail', id: ticket }
  const read = (item: typeof event) => {
    post.mockResolvedValueOnce(Response.json({ code: 200, data: { ticket: row, events: [item] } }))
    return drawingFeedbackHistory(detail, store, origin)
  }
  expect(await read(event)).toEqual({ ticket: row, events: [event] })
  await expect(read({ ...event, repair: { ...repair, jobId } })).rejects.toThrow('修复记录')
  await expect(read({ ...event, action: 'CLAIM' })).rejects.toThrow('修复记录')
})

it('keeps the selected region and expected value on the original drawing through retries', async () => {
  post.mockClear()
  const region = { viewId: 'end-view', page: 1, x: 0.4, y: 0, width: 0.6, height: 0.2 }
  const request = { ...input, region, expected: '  Ø18 mm  ' }
  for (const bad of [{ page: 2 }, { viewId: 'side' }, { x: -0.1 }, { width: 0.61 }, { height: 0 }, { y: 0.9 }]) {
    await expect(submitDrawingFeedback({ ...request, region: { ...region, ...bad } }, store, origin)).rejects.toThrow()
  }
  await expect(submitDrawingFeedback({ ...request, expected: '1'.repeat(501) }, store, origin)).rejects.toThrow()
  expect(post).not.toHaveBeenCalled()
  const data = { id: ticket, drawingId: jobId, featureId: input.featureId, expected: 'Ø18 mm' }
  post.mockResolvedValueOnce(Response.json({ code: 200, data }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { ...data, region, expected: null } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { ...data, region } }))
  const send = () => submitDrawingFeedback(request, store, origin)
  await expect(send()).rejects.toThrow('回执不匹配')
  await expect(send()).rejects.toThrow('回执不匹配')
  expect(await send()).toEqual({ ticket })
  for (const [, , options] of post.mock.calls) {
    expect(JSON.parse(options!.body)).toMatchObject({ requestId: input.requestId, region, expected: data.expected })
  }
})

it('keeps the image on the original report and requires a matching receipt and detail', async () => {
  post.mockClear()
  const attachment = { name: '正确孔位.png', mime: 'image/png',
    base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=' }
  const request = { ...input, attachment }
  for (const bad of [{ name: '../a.png' }, { name: ' ' }, { mime: 'image/jpeg' },
    { base64: 'not-an-image' }, { base64: 'iVBORw0KGgoA' + 'A'.repeat(1398092) }]) {
    await expect(submitDrawingFeedback({ ...input, attachment: { ...attachment, ...bad } }, store, origin)).rejects.toThrow()
  }
  expect(post).not.toHaveBeenCalled()
  const row = { id: ticket, drawingId: jobId, featureId: input.featureId, category: input.category,
    description: '孔位偏移', revision: 1, state: 'NEW', createdAt: '2026-12-27T10:30:00', attachmentName: attachment.name }
  const details = { ticket: row, events: [] }
  post.mockResolvedValueOnce(Response.json({ code: 200, data: { ...row, attachmentName: null } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: row }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: details }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { ...details, attachment } }))
  await expect(submitDrawingFeedback(request, store, origin)).rejects.toThrow('回执不匹配')
  expect(await submitDrawingFeedback(request, store, origin)).toEqual({ ticket })
  expect(JSON.parse(post.mock.calls[1]![2]!.body)).toMatchObject({ attachment, requestId: request.requestId })
  const detail = { sessionId: input.sessionId, jobId, action: 'feedback-detail', id: ticket }
  await expect(drawingFeedbackHistory(detail, store, origin)).rejects.toThrow('附件与原工单不匹配')
  expect(await drawingFeedbackHistory(detail, store, origin)).toMatchObject({ ticket: row, attachment })
})

it('binds rating changes to one version and commits ISSUE only with its report', async () => {
  post.mockClear()
  const read = { action: 'rating-read', sessionId: input.sessionId, jobId }
  const update = { ...read, action: 'rating-change', rating: 'PASS', requestId: input.requestId }
  expect(await drawingRating({ ...read, sessionId: 'other' }, store, origin)).toHaveProperty('error')
  await expect(drawingRating({ ...update, rating: 'ISSUE' }, store, origin)).rejects.toThrow()
  expect(post).not.toHaveBeenCalled()
  const data = { drawingId: jobId, rating: 'PASS' }
  const reported = { drawingId: jobId, featureId: input.featureId, id: ticket }
  post.mockResolvedValueOnce(Response.json({ code: 200, data: { drawingId: ticket } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { drawingId: jobId } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: reported }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { ...reported, rating: 'ISSUE' } }))
  await expect(drawingRating(read, store, origin)).rejects.toThrow('评价回执')
  expect(await drawingRating(update, store, origin)).toEqual(data)
  const [, path, options] = post.mock.calls[1]!
  expect(path).toBe('/cad/desktop/drawing-versions/' + jobId + '/rating')
  expect(options?.method).toBe('PUT')
  expect(JSON.parse(options!.body)).toEqual({ requestId: input.requestId, rating: 'PASS' })
  const withdraw = { ...update, requestId: ticket, rating: 'WITHDRAW' }
  expect(await drawingRating(withdraw, store, origin)).toEqual({ drawingId: jobId, rating: null })
  const issue = { ...input, rating: 'ISSUE' }
  await expect(submitDrawingFeedback(issue, store, origin)).rejects.toThrow('反馈回执')
  expect(await submitDrawingFeedback(issue, store, origin)).toEqual({ ticket })
  expect(JSON.parse(post.mock.calls[4]![2]!.body)).toMatchObject({ drawingId: jobId, rating: 'ISSUE' })
})

it('blocks requests for other sessions and holes absent from this revision', async () => {
  post.mockClear()
  for (const change of [{ sessionId: 'other' }, { featureId: flangeInstanceId(1, 8) }]) {
    expect(await submitDrawingFeedback({ ...input, ...change }, store, origin)).toHaveProperty('error')
  }
  expect(post).not.toHaveBeenCalled()
})

it('validates the angular fraction against its own group and requires the full feedback ID on replay', async () => {
  post.mockClear()
  const drawing = (await store.read('demo'))!
  const recipe = { ...drawing.flange.recipe, boreDiameter: 60, thickness: 20, additionalGroups: [{
    id: 'g2', holeCount: 6, holeDiameter: 8, pitchDiameter: 110, startAngleDegrees: 30, direction: 'clockwise' as const,
    blindHole: { face: 'back' as const, depth: 8, tipDepth: 2 },
  }] }
  const grouped = { read: async (session: string) => session === 'demo'
    ? { ...drawing, flange: { ...drawing.flange, recipe } } : undefined }
  const request = { ...input, featureId: 'g2-hole-1-of-3' }
  for (const featureId of ['g1-hole-0-of-1', 'g2-hole-1-of-4', 'g2-hole-2-of-6', 'g3-hole-0-of-1', 'hole-1-of-3']) {
    expect(await submitDrawingFeedback({ ...input, featureId }, grouped, origin)).toHaveProperty('error')
  }
  expect(await submitDrawingFeedback(request, store, origin)).toHaveProperty('error')
  expect(await submitDrawingFeedback({ ...request, jobId: ticket }, grouped, origin)).toHaveProperty('error')
  expect(await submitDrawingFeedback({ ...request, sessionId: 'other' }, grouped, origin)).toHaveProperty('error')
  expect(post).not.toHaveBeenCalled()
  const receipt = { id: ticket, drawingId: jobId, featureId: request.featureId }
  post.mockResolvedValueOnce(Response.json({ code: 200, data: { ...receipt, featureId: 'g3-hole-1-of-3' } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: receipt }))
  await expect(submitDrawingFeedback(request, grouped, origin)).rejects.toThrow('回执不匹配')
  expect(await submitDrawingFeedback(request, grouped, origin)).toEqual({ ticket })
  for (const [, , options] of post.mock.calls) {
    expect(JSON.parse(options!.body)).toMatchObject({ requestId: input.requestId, drawingId: jobId, featureId: request.featureId })
  }
})

it('retries with the original id and accepts only the selected drawing receipt', async () => {
  post.mockClear()
  const receipt = { id: ticket, drawingId: jobId, featureId: input.featureId }
  post.mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: { ...receipt, drawingId: ticket } }))
    .mockResolvedValueOnce(Response.json({ code: 200, data: receipt }))
  const send = () => submitDrawingFeedback(input, store, origin)
  expect(await send()).toHaveProperty('error')
  await expect(send()).rejects.toThrow('回执不匹配')
  expect(await send()).toEqual({ ticket })
  for (const [, path, options] of post.mock.calls) {
    expect(path).toBe('/cad/desktop/drawing-feedback')
    expect(JSON.parse(options!.body)).toEqual({
      requestId: input.requestId, drawingId: jobId, category: '孔位', featureId: input.featureId, description: '第二孔偏移',
    })
  }
})
