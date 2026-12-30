// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { PrecisionFlangeRebuild } from '../src/client/cad-precision-flange-rebuild.tsx'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import { choose } from './cad-flange-group-controls.fixture.ts'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const candidate = {
  insertPath: ['A1', 'A2'], outerHandle: 'B1', boreHandle: 'B2',
  outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18,
  holes: [0, 90, 180, 270].map((angleDegrees, i) => ({ handle: `C${i}`, angleDegrees })),
}
const rebuild = { candidate, change: { holeCount: 8 } }
const props = { sessionId: 'first', jobId: 'a'.repeat(64), revision: 2, zh: true, disabled: false, rebuild, format: 'DWG' as const }
const submit = '确认通孔并生成端视图'
const preview = '改图预览 · 端视图'
const success = '端视图已生成，请在「图纸」中查看。'

beforeEach(() => {
  vi.stubGlobal('dshDesktop', { cadDrawing })
})

async function select() {
  expect(button(submit)).toHaveProperty('disabled', true)
  await choose('首孔', '90° · 句柄 C1')
  expect(button(submit)).toHaveProperty('disabled', true)
  await choose('编号方向', '顺时针')
}

it('无待核尺寸时展示原图来源与改动，选择后可预览，提交中和成功后阻止重复生成', async () => {
  const result = Promise.withResolvers<{ jobId: string }>()
  cadDrawing.mockResolvedValueOnce([{
    jobId: props.jobId, revision: props.revision, name: '法兰.DXF', units: 'mm', rows: [], decisions: [], rebuild,
  }]).mockReturnValueOnce(result.promise)
  render(<CadPrecisionReview sessionId="first" />)
  await screen.findByRole('region', { name: '法兰端视图重建' })
  expect(screen.getByText('来源 · DXF · A1 / A2 · 外圆 B1 · 内孔 B2')).toBeTruthy()
  expect(screen.getByText(/孔数 4 → 8/u)).toBeTruthy()
  expect(screen.queryByRole('button', { name: preview })).toBeNull()
  await select()
  click(preview)
  expect(screen.getByRole('img', { name: preview })).toBeTruthy()
  click(submit)
  expect(button(submit)).toHaveProperty('disabled', true)
  click(submit)
  await act(async () => { result.resolve({ jobId: 'generated' }) })
  expect(screen.getByText(success)).toBeTruthy()
  expect(button(submit)).toHaveProperty('disabled', true)
  expect(cadDrawing).toHaveBeenCalledTimes(2)
  const { requestId } = cadDrawing.mock.calls[1]?.[0] as { requestId: string }
  expect(requestId).toMatch(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u)
  expect(cadDrawing).toHaveBeenLastCalledWith({
    action: 'precision-flange-draw', sessionId: 'first', jobId: props.jobId, revision: 2,
    requestId, firstHandle: 'C1', direction: 'clockwise', confirmThrough: true,
  })
})

it('消除直径和角度的浮点尾数，选择后保留字段名和角度基准', async () => {
  const source = {
    ...candidate, outerDiameter: 199.99999999999997, boreDiameter: 100.00000000000001,
    pitchDiameter: 150.00000000000003, holeDiameter: 18.499999999999996,
    holes: [0, 89.99999999999999, 180, 270].map((angleDegrees, i) => ({ handle: `C${i}`, angleDegrees })),
  }
  render(<PrecisionFlangeRebuild {...props} rebuild={{ candidate: source, change: { holeDiameter: 20.000000000000004 } }} />)
  expect(screen.getByText('来源 · DWG · A1 / A2 · 外圆 B1 · 内孔 B2')).toBeTruthy()
  expect(screen.getByText('原图 · 外径 Ø200 mm · 内径 Ø100 mm · 孔数 4 · 孔径 Ø18.5 mm · 分度圆直径 Ø150 mm')).toBeTruthy()
  expect(screen.getByText('改动 · 孔径 Ø18.5 → Ø20 mm')).toBeTruthy()
  await select()
  expect(screen.getByText(/从 \+X 轴起逆时针量取.*仅决定孔的编号顺序/u)).toBeTruthy()
  expect(screen.getByText('首孔')).toBeTruthy()
  expect(screen.getByText('编号方向')).toBeTruthy()
  expect(screen.getByRole('combobox', { name: '首孔' }).textContent).toContain('90° · 句柄 C1')
  expect(screen.getByRole('combobox', { name: '编号方向' }).textContent).toContain('顺时针')
})

it('请求失败和回执缺失可原样重试，改方向或首孔后重新分配请求号', async () => {
  cadDrawing.mockRejectedValueOnce(new Error('failed')).mockResolvedValue({})
  render(<PrecisionFlangeRebuild {...props} />)
  await select()
  async function attempt() {
    click(submit)
    await screen.findByRole('alert')
    return cadDrawing.mock.calls.at(-1)?.[0]
  }
  const initial = await attempt()
  expect(await attempt()).toEqual(initial)
  await choose('编号方向', '逆时针')
  expect(screen.queryByRole('alert')).toBeNull()
  const second = await attempt()
  expect(second).toMatchObject({ direction: 'counterclockwise' })
  await choose('首孔', '0° · 句柄 C0')
  expect(await attempt()).toMatchObject({ firstHandle: 'C0' })
  const ids = cadDrawing.mock.calls.map(([request]) => (request as { requestId: string }).requestId)
  expect(new Set(ids).size).toBe(3)
})

it('孔径超出外圆时阻止预览和生成', async () => {
  render(<PrecisionFlangeRebuild {...props} rebuild={{ candidate, change: { holeDiameter: 60 } }} />)
  await select()
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(screen.queryByRole('button', { name: preview })).toBeNull()
  expect(button(submit)).toHaveProperty('disabled', true)
  expect(cadDrawing).not.toHaveBeenCalled()
})

it('切图隔离首孔、方向和迟到回执，未保存的尺寸修改阻止生成', async () => {
  const review = {
    jobId: props.jobId, revision: 2, name: '甲.dwg', units: 'mm', rebuild,
    rows: [{ id: 'A', handle: 'A', view: '主视图', unit: 'mm', status: '冲突',
      options: [{ id: 'native', label: '原生测量', text: '12', value: 12 }] }],
    decisions: [{ id: 'A', source: 'native', value: 12 }],
  }
  const other = { ...review, jobId: 'b'.repeat(64), name: '乙.dwg', rebuild: { candidate, change: { pitchDiameter: 160 } } }
  const result = Promise.withResolvers<{ jobId: string }>()
  cadDrawing.mockResolvedValueOnce([review, other]).mockReturnValueOnce(result.promise)
  render(<CadPrecisionReview sessionId="first" />)
  await screen.findByRole('region', { name: '法兰端视图重建' })
  await select()
  click(submit)
  await choose('选择图纸', other.name)
  await act(async () => { result.resolve({ jobId: 'generated' }) })
  expect(screen.queryByText(success)).toBeNull()
  expect(screen.getByText(/分度圆直径 Ø150 → Ø160/u)).toBeTruthy()
  await select()
  expect(button(submit)).toHaveProperty('disabled', false)
  await choose('确认依据 A', '手动更正')
  expect(button(submit)).toHaveProperty('disabled', true)
})
