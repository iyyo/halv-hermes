// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { PrecisionReview } from '../src/cad-precision-contract.ts'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import type { RestoreReviewApi } from '../src/client/cad-restore-review-types.ts'
import { choose, fill } from './cad-flange-group-controls.fixture.ts'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const sessionId = 'first'
const jobId = 'a'.repeat(64)
const raw = 6.499999999999997
const native = { id: 'A', source: 'native', value: raw }
const manual = { id: 'B', source: 'manual', value: 12.5, reason: '按加工图' }
const review: PrecisionReview = {
  jobId, name: '阀体.dwg', revision: 1, units: 'mm', decisions: [],
  rows: [
    { id: 'A', handle: 'A', view: '主视图', unit: 'mm', status: '冲突', options: [
      { id: 'native', label: '原生测量', text: String(raw), value: raw },
      { id: 'pdf-0', label: 'PDF 第 2 页候选', text: 'Φ7±0.1', value: 7, page: 2, originRatio: [0.4, 0.7] },
    ] },
    { id: 'B', handle: 'B', view: '剖视图', unit: 'mm', status: '待核', options: [] },
  ],
}
const connectionGeometry: NonNullable<PrecisionReview['connectionGeometry']> = {
  version: 1, units: 'mm', sourceLayer: 'CONNECTION_GEOMETRY_MM', confidence: .99,
  connectionEnd: {
    id: 'connection-end-A', view: 'end', center: [130, 145], bounds: [30, 45, 230, 245],
    outer: { handle: '14a0', diameter: 200 }, bore: { handle: '14a1', diameter: 132 },
    pitch: { handle: '14a2', diameter: 160, source: 'geometry' }, holeDiameter: 18, holeCount: 8,
    holes: Array.from({ length: 8 }, (_, index) => ({
      handle: (0x14a3 + index).toString(16), center: [130, 145], radius: 9, angleDegrees: index * 45,
    })),
    entityHandles: ['14a0', '14a1', '14a2'],
  },
  sectionView: { id: 'section-view', view: 'section', layer: 'CONNECTION_GEOMETRY_MM', handles: ['14ad'], bounds: [330, 45, 610, 285] },
  projectionCandidates: [],
  dimensions: [
    { name: 'D', value: 200, handles: ['14a0'] }, { name: 'D1', value: 160, handles: ['14a2'] },
    { name: 'D2', value: 132, handles: ['14a1'] }, { name: 'holeDiameter', value: 18, handles: ['14a3'] },
    { name: 'holeCount', value: 8, handles: ['14a3'] },
  ],
  tableChecks: [],
}
const sectionConnectionGeometry: NonNullable<PrecisionReview['connectionGeometry']> = {
  ...connectionGeometry,
  sectionView: { ...connectionGeometry.sectionView, handles: ['14ad', '14ae'], segments: [
    { handle: '14ad', start: [330, 45], end: [340, 45] },
    { handle: '14ae', start: [340, 45], end: [350, 45] },
  ] },
  pdfSectionEvidence: {
    page: 1, method: 'vector-section-binding', segmentCount: 2, contourCount: 0,
    segments: [
      { start: [10, 10], end: [20, 10], length: 10, directionDegrees: 0 },
      { start: [20, 10], end: [30, 10], length: 10, directionDegrees: 0 },
    ], closedContours: [], bindings: [
      { handle: '14ad', candidateIndices: [0], status: 'matched', confidence: .99,
        needsConfirmation: true, evidenceFingerprint: 'a'.repeat(64) },
      { handle: '14ae', candidateIndices: [0, 1], status: 'ambiguous', confidence: .5,
        needsConfirmation: true, evidenceFingerprint: 'b'.repeat(64) },
    ], viewPartitions: [{ id: 'section-view', role: 'section', bounds: [10, 10, 30, 30], segmentIndices: [0, 1],
      contourIndices: [], confidence: .5, needsConfirmation: true, status: 'unresolved', reason: '剖面闭合轮廓不足',
      coordinateTransform: [1, 0, 0, 1, -320, -35], evidenceFingerprint: 'e'.repeat(64) }],
  },
}
const other = { ...review, name: '阀盖.dwg', jobId: 'b'.repeat(64) }
const subscribe = vi.fn<NonNullable<RestoreReviewApi['cadDrawingSubscribe']>>()

beforeEach(() => {
  subscribe.mockReset().mockReturnValue(vi.fn())
  vi.stubGlobal('dshDesktop', { cadDrawing, cadDrawingSubscribe: subscribe })
})

function notify(session: string) {
  act(() => { subscribe.mock.calls.at(-1)?.[0]({ sessionId: session, type: 'precision-updated' }) })
}

function connectionReview(pdfPageText?: boolean[]): PrecisionReview {
  return { ...review, rows: [], connectionGeometry, titleEvidence: pdfPageText
    ? { dwg: [{ field: 'number', value: 'Q944F', handle: '14a0' }, { field: 'revision', value: 'A', handle: '14a1' }],
      pdf: [{ field: 'number', value: 'Q944F', page: 1 }, { field: 'revision', value: 'A', page: 1 }], pdfPageText }
    : { dwg: [], pdf: [] } }
}

function sectionConnectionReview(): PrecisionReview {
  return { ...connectionReview([true]), connectionGeometry: sectionConnectionGeometry }
}

function sectionRegionConnectionReview(): PrecisionReview {
  const region = { id: 'section-region-14af', handles: ['14ad', '14ae', '14af'],
    points: [[330, 45], [356, 45], [356, 245], [330, 245], [330, 45]] as [number, number][],
    bounds: [330, 45, 356, 245] as [number, number, number, number], area: 5200, kind: 'unknown' as const,
    needsConfirmation: true }
  return { ...connectionReview([true]), connectionGeometry: {
    ...sectionConnectionGeometry,
    sectionView: { ...sectionConnectionGeometry.sectionView, handles: ['14ad', '14ae', '14af'],
      segments: [...(sectionConnectionGeometry.sectionView.segments ?? []), { handle: '14af', start: [350, 45], end: [360, 45] }],
      regions: [region] },
    pdfSectionEvidence: { ...sectionConnectionGeometry.pdfSectionEvidence!, segmentCount: 3,
      bindings: [...sectionConnectionGeometry.pdfSectionEvidence!.bindings, { handle: '14af', candidateIndices: [0],
        status: 'matched' as const, confidence: .99, needsConfirmation: true, evidenceFingerprint: 'c'.repeat(64) }],
      regionBindings: [{ regionId: region.id, candidateIndices: [0], status: 'matched' as const, confidence: .99,
        needsConfirmation: true, evidenceFingerprint: 'd'.repeat(64), expectedBounds: [330, 45, 356, 245], expectedArea: 5200,
        candidates: [{ index: 0, score: .1, bounds: [330, 45, 356, 245], area: 5100, areaError: .02 }] }] },
  } }
}

function ambiguousSectionRegionConnectionReview(): PrecisionReview {
  const item = sectionRegionConnectionReview()
  const binding = item.connectionGeometry!.pdfSectionEvidence!.regionBindings![0]!
  return { ...item, connectionGeometry: {
    ...item.connectionGeometry!,
    pdfSectionEvidence: { ...item.connectionGeometry!.pdfSectionEvidence!, regionBindings: [{ ...binding,
      candidateIndices: [0, 1], candidates: [...(binding.candidates ?? []),
        { index: 1, score: .2, bounds: [331, 45, 357, 245], area: 5090, areaError: .021 }],
    }] },
  } }
}

async function openConnection(pdfPageText?: boolean[]) {
  await open([connectionReview(pdfPageText)]); click('阀门连接端几何证据')
}

async function openSectionConnection() {
  await open([sectionConnectionReview()]); click('阀门连接端几何证据')
}

async function openSectionRegionConnection() {
  await open([sectionRegionConnectionReview()]); click('阀门连接端几何证据')
}

async function open(items = [review]) {
  cadDrawing.mockResolvedValueOnce(items)
  const view = render(<CadPrecisionReview sessionId={sessionId} />)
  if (items.length > 1) {
    expect(await screen.findByRole('combobox', { name: '选择图纸' })).toHaveProperty('textContent', items[0]?.name)
  } else {
    await screen.findByText(/阀体\.dwg · mm/u)
  }
  return view
}

it('审阅等待提示只跟随当前会话和请求，迟到的结束事件不清除后续任务', async () => {
  cadDrawing.mockResolvedValue([])
  const view = render(<CadPrecisionReview sessionId={sessionId} />)
  await act(async () => { await Promise.resolve() })
  const send = (session: string, id: string, opened: boolean) => {
    act(() => { subscribe.mock.calls.at(-1)?.[0]({ sessionId: session, jobId: id, type: 'precision-reading', opened }) })
  }
  send('other', 'a', true)
  expect(view.container.textContent).toBe('')
  send(sessionId, 'a', true)
  send(sessionId, 'b', true)
  send(sessionId, 'a', false)
  expect(screen.getByRole('status').textContent).toBe('正在核对上传图纸的尺寸和视图')
  send(sessionId, 'b', false)
  expect(view.container.textContent).toBe('')
  expect(cadDrawing).toHaveBeenCalledTimes(1)
})

it('配对图签按原图扩展名识别，切图后不沿用前一张图的格式', async () => {
  const paired = { ...review, name: '阀体.dwg.DxF · 阀体.pdf',
    titleEvidence: { dwg: [{ field: 'number' as const, value: 'F01', handle: 'A1' }], pdf: [] } }
  const dwg = { ...other, name: '阀盖.dwg · 阀盖.dxf.pdf' }
  await open([paired, dwg])
  expect(screen.getByText('DXF · 图号 F01 (A1)')).toBeTruthy()
  await choose('选择图纸', dwg.name)
  expect(screen.getByText('DWG · 未识别图号和版次')).toBeTruthy()
  expect(screen.queryByText(/DXF · 图号/u)).toBeNull()
})

it('空列表隐藏，只有本会话事件重新读取', async () => {
  cadDrawing.mockResolvedValueOnce([]).mockResolvedValueOnce([review])
  const view = render(<CadPrecisionReview sessionId={sessionId} />)
  await act(async () => { await Promise.resolve() })
  expect(view.container.textContent).toBe('')
  notify('other')
  expect(cadDrawing).toHaveBeenCalledExactlyOnceWith({ action: 'precision-list', sessionId })
  notify(sessionId)
  expect(await screen.findByText(/阀体.dwg/u)).toBeTruthy()
})

it('PDF 候选定位到当前图纸的页内原点，不自动采纳', async () => {
  await open()
  expect(screen.queryByRole('region', { name: '法兰端视图重建' })).toBeNull()
  expect(screen.getByText(/图号、版次和视图/u)).toBeTruthy()
  expect(screen.getByText('Φ7±0.1')).toBeTruthy()
  cadDrawing.mockResolvedValueOnce({ mediaType: 'image/png', data: 'AAAA', width: 800, height: 600 })
  click('定位 · 7 mm')
  const marker = await screen.findByRole('img', { name: '当前来源位置框' })
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-image', sessionId, jobId, pageId: '2' })
  expect(marker.style.left).toBe('38.5%')
  expect(marker.style.top).toBe('68%')
  expect(button('保存确认')).toHaveProperty('disabled', true)
})

it('部分保存提交未经舍入的值，拒绝数值被改写的回执，接受相同版本重试', async () => {
  const view = await open()
  expect(view.container.textContent).not.toContain(String(raw))
  await choose('确认依据 A', '原生测量 · 6.5 mm')
  cadDrawing.mockResolvedValueOnce({ ...review, revision: 2, decisions: [{ ...native, value: 6.5 }] })
  click('保存确认')
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-save', sessionId, jobId, revision: 1, decisions: [native] })
  cadDrawing.mockResolvedValueOnce({ ...review, decisions: [native] })
  click('保存确认')
  expect(await screen.findByText('已确认 1/2')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('更正需要正数和原因，失败保留输入，成功重开回显全部依据', async () => {
  const view = await open([{ ...review, decisions: [native] }])
  await choose('确认依据 B', '手动更正')
  fill('更正值 (mm)', '0')
  const reason = screen.getByLabelText('更正原因')
  expect(reason).toHaveProperty('maxLength', 500)
  fireEvent.change(reason, { target: { value: manual.reason } })
  expect(button('保存确认')).toHaveProperty('disabled', true)
  fill('更正值 (mm)', '12.5')
  fireEvent.change(reason, { target: { value: '  ' } })
  expect(button('保存确认')).toHaveProperty('disabled', true)
  fireEvent.change(reason, { target: { value: manual.reason } })
  cadDrawing.mockRejectedValueOnce(new Error('private failure'))
  click('保存确认')
  expect(await screen.findByText(/保存失败/u)).toBeTruthy()
  expect(reason).toHaveProperty('value', manual.reason)
  const saved = { ...review, revision: 2, decisions: [native, manual] }
  cadDrawing.mockResolvedValueOnce(saved)
  click('保存确认')
  expect(await screen.findByText('已确认 2/2')).toBeTruthy()
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-save', sessionId, jobId, revision: 1, decisions: saved.decisions })
  view.unmount()
  await open([saved])
  expect(screen.getByLabelText('更正原因')).toHaveProperty('value', manual.reason)
  expect(screen.getByLabelText('更正值 (mm)')).toHaveProperty('value', '12.5')
  expect(screen.getByRole('combobox', { name: '确认依据 A' }).textContent).toContain('原生测量 · 6.5 mm')
})

it('切图、通知刷新及切换会话分别保留编辑，不串用相同 jobId 的输入', async () => {
  const view = await open([review, other])
  await choose('确认依据 B', '手动更正')
  fill('更正值 (mm)', '15')
  await choose('选择图纸', other.name)
  expect(screen.queryByLabelText('更正原因')).toBeNull()
  await choose('选择图纸', review.name)
  cadDrawing.mockResolvedValueOnce([other, { ...review, revision: 3 }])
  notify(sessionId)
  await screen.findByText(/修订 3/u)
  expect(screen.getByLabelText('更正值 (mm)')).toHaveProperty('value', '15')
  cadDrawing.mockResolvedValueOnce([review])
  view.rerender(<CadPrecisionReview sessionId="second" />)
  await screen.findByText(/修订 1/u)
  expect(screen.queryByLabelText('更正原因')).toBeNull()
  cadDrawing.mockResolvedValueOnce([review])
  view.rerender(<CadPrecisionReview sessionId={sessionId} />)
  await waitFor(() => { expect(screen.getByLabelText('更正值 (mm)')).toHaveProperty('value', '15') })
})

it('没有同版 PDF 时禁用建立连接端识别稿', async () => {
  await openConnection()
  expect(button('建立连接端识别稿')).toHaveProperty('disabled', true)
})

it('建立连接端识别稿显示等待并阻止重复点击，成功后显示已建立', async () => {
  await openConnection([true])
  let resolveRestore!: (value: unknown) => void
  cadDrawing.mockReturnValueOnce(new Promise<unknown>((resolve) => { resolveRestore = resolve }))
  click('建立连接端识别稿')
  expect(await screen.findByRole('button', { name: '正在建立识别稿' })).toHaveProperty('disabled', true)
  fireEvent.click(button('正在建立识别稿'))
  expect(cadDrawing).toHaveBeenCalledTimes(2)
  resolveRestore({ jobId: 'restore-draft', revision: 1, state: 'awaiting_review', lastSeq: 1, duplicate: false,
    sourceJobId: jobId, sourceRevision: 1 })
  expect(await screen.findByRole('button', { name: '识别稿已建立' })).toHaveProperty('disabled', true)
})

it('IPC 失败显示告警并允许重试', async () => {
  await openConnection([true])
  cadDrawing.mockRejectedValueOnce(new Error('连接端识别稿创建失败'))
  click('建立连接端识别稿')
  expect((await screen.findByRole('alert')).textContent).toContain('连接端识别稿创建失败')
  expect(button('重试建立识别稿')).toHaveProperty('disabled', false)
  cadDrawing.mockResolvedValueOnce({ jobId: 'restore-draft', revision: 1, state: 'awaiting_review', lastSeq: 1, duplicate: false,
    sourceJobId: jobId, sourceRevision: 1 })
  click('重试建立识别稿')
  expect(await screen.findByRole('button', { name: '识别稿已建立' })).toBeTruthy()
})

it('连接端候选已建立时明确标出通用视图识别未完成', async () => {
  await openConnection([true])
  expect(screen.getByText('通用视图识别未完成')).toBeTruthy()
  expect(screen.getByText('连接端候选已建立')).toBeTruthy()
  expect(screen.getByText('当前仅有连接端候选，可先审阅连接端候选。')).toBeTruthy()
})

it('逐段确认只允许唯一候选，保存失败保留重试入口', async () => {
  await openSectionConnection()
  expect(button('确认绑定')).toHaveProperty('disabled', false)
  expect(button('拒绝候选')).toHaveProperty('disabled', false)

  cadDrawing.mockRejectedValueOnce(new Error('section save failed'))
  click('确认绑定')
  expect(await screen.findByText('绑定确认保存失败，请重试。')).toBeTruthy()
  expect(button('确认绑定')).toHaveProperty('disabled', false)

  const saved = { ...sectionConnectionReview(), revision: 2,
    sectionBindingDecisions: [{ handle: '14ad', evidenceFingerprint: 'a'.repeat(64), status: 'accepted' as const }] }
  cadDrawing.mockResolvedValueOnce(saved)
  click('确认绑定')
  expect(await screen.findByRole('button', { name: '恢复待核' })).toBeTruthy()
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-section-binding-save', sessionId,
    jobId, revision: 1, handle: '14ad', evidenceFingerprint: 'a'.repeat(64), status: 'accepted' })
})

it('歧义剖视线选择 PDF 候选后传递 candidateIndex 并允许确认', async () => {
  await openSectionConnection()
  await choose('剖视线 14ae 候选', 'PDF 候选 2')
  const saved = { ...sectionConnectionReview(), revision: 2,
    sectionBindingDecisions: [{ handle: '14ae', evidenceFingerprint: 'b'.repeat(64), status: 'accepted' as const, candidateIndex: 1 }] }
  cadDrawing.mockResolvedValueOnce(saved)
  const line = screen.getByRole('group', { name: '剖视线 14ae' })
  fireEvent.click(within(line).getByRole('button', { name: '确认绑定' }))
  expect(await within(line).findByRole('button', { name: '恢复待核' })).toBeTruthy()
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-section-binding-save', sessionId,
    jobId, revision: 1, handle: '14ae', evidenceFingerprint: 'b'.repeat(64), status: 'accepted', candidateIndex: 1 })
})

it('视图分区显示证据不足和原因，并把剖视线标成可审阅分组', async () => {
  await openSectionConnection()
  expect(screen.getByText('证据不足 1 个')).toBeTruthy()
  expect(screen.getByText('剖面闭合轮廓不足')).toBeTruthy()
  expect(screen.getByText('独立坐标变换')).toBeTruthy()
  const partition = screen.getByRole('group', { name: '视图分区 section-view' })
  expect(partition.querySelector('[data-state="error"]')).toBeTruthy()
  expect(screen.getByRole('group', { name: '剖视线 14ad' })).toBeTruthy()
})

it('全部匹配但尚未确认时显示待核，不显示持续 loading', async () => {
  const matched = sectionConnectionReview()
  matched.connectionGeometry = { ...matched.connectionGeometry!, pdfSectionEvidence: {
    ...matched.connectionGeometry!.pdfSectionEvidence!,
    bindings: [matched.connectionGeometry!.pdfSectionEvidence!.bindings[0]!], viewPartitions: [],
  } }
  const view = await open([matched])
  click('阀门连接端几何证据')
  expect(screen.getByText('待核对 1 条')).toBeTruthy()
  expect(view.container.querySelector('[data-state="ongoing"]')).toBeNull()
})

it('逐段确认显示等待状态，完成后可以恢复待核', async () => {
  await openSectionConnection()
  let resolveSave!: (value: unknown) => void
  cadDrawing.mockReturnValueOnce(new Promise<unknown>((resolve) => { resolveSave = resolve }))
  click('确认绑定')
  expect(await screen.findByRole('button', { name: '保存中' })).toHaveProperty('disabled', true)
  expect(await screen.findByText('当前审阅正在处理，操作暂不可用。')).toBeTruthy()
  expect(button('拒绝候选')).toHaveProperty('disabled', true)

  resolveSave({ ...sectionConnectionReview(), revision: 2,
    sectionBindingDecisions: [{ handle: '14ad', evidenceFingerprint: 'a'.repeat(64), status: 'accepted' as const }] })
  expect(await screen.findByRole('button', { name: '恢复待核' })).toBeTruthy()
  expect(button('拒绝候选')).toHaveProperty('disabled', false)
})

it('区域分类保存失败显示错误并恢复确认入口', async () => {
  await openSectionRegionConnection()
  await choose('工程类别', '轴 / 杆件')
  cadDrawing.mockRejectedValueOnce(new Error('region save failed'))
  click('确认区域')
  expect(await screen.findByText('剖面区域保存失败，请重试。')).toBeTruthy()
  expect(button('确认区域')).toHaveProperty('disabled', false)
})

it('歧义剖面区域选择 PDF 候选后传递 candidateIndex 并允许确认', async () => {
  await open([ambiguousSectionRegionConnectionReview()])
  click('阀门连接端几何证据')
  await choose('剖面区域 section-region-14af PDF 候选', 'PDF 候选 2')
  await choose('工程类别', '轴 / 杆件')
  const saved = { ...ambiguousSectionRegionConnectionReview(), revision: 2,
    sectionRegionDecisions: [{ regionId: 'section-region-14af', evidenceFingerprint: 'd'.repeat(64),
      status: 'accepted' as const, category: 'shaft' as const, candidateIndex: 1 }] }
  cadDrawing.mockResolvedValueOnce(saved)
  click('确认区域')
  expect(await screen.findByRole('button', { name: '恢复待核' })).toBeTruthy()
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-section-region-save', sessionId, jobId,
    revision: 1, regionId: 'section-region-14af', evidenceFingerprint: 'd'.repeat(64), status: 'accepted',
    category: 'shaft', candidateIndex: 1 })
})

it('类别待确认时不允许确认区域，选择轴后保存类别', async () => {
  await openSectionRegionConnection()
  expect(screen.getByText(/面积误差 2.00%/u)).toBeTruthy()
  expect(screen.getByRole('combobox', { name: '工程类别' }).textContent).toContain('待确认类别')
  await choose('工程类别', '轴 / 杆件')
  expect(button('确认区域')).toHaveProperty('disabled', false)
  const saved = { ...sectionRegionConnectionReview(), revision: 2,
    sectionRegionDecisions: [{ regionId: 'section-region-14af', evidenceFingerprint: 'd'.repeat(64),
      status: 'accepted' as const, category: 'shaft' as const }] }
  cadDrawing.mockResolvedValueOnce(saved)
  click('确认区域')
  expect(await screen.findByRole('button', { name: '恢复待核' })).toBeTruthy()
  expect(cadDrawing).toHaveBeenLastCalledWith({ action: 'precision-section-region-save', sessionId, jobId,
    revision: 1, regionId: 'section-region-14af', evidenceFingerprint: 'd'.repeat(64), status: 'accepted', category: 'shaft' })
})
