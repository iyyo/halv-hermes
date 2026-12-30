// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import * as groups from '../src/cad-precision-groups.ts'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import { choose } from './cad-flange-group-controls.fixture.ts'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const jobId = 'a'.repeat(64)
const targetLabel = '要修改的孔组'
const outer = '孔组 1 · 分度圆直径 Ø180 mm · 孔径 Ø18 mm · 孔数 4'
const inner = '孔组 2 · 分度圆直径 Ø110 mm · 孔径 Ø10 mm · 孔数 3'
const submit = '确认通孔并生成端视图'
const preview = '改图预览 · 端视图'

function group(id: number, pitchDiameter: number, holeDiameter: number, count: number) {
  return {
    pitchDiameter, holeDiameter,
    holes: Array.from({ length: count }, (_, i) => ({ handle: `C${id}${i}`, angleDegrees: 360 * i / count })),
  }
}

const candidate = {
  insertPath: [], outerHandle: 'A1', boreHandle: 'B1', outerDiameter: 240, boreDiameter: 60,
  ...group(1, 180, 18, 4), additionalGroups: [group(2, 110, 10, 3)],
}

beforeEach(() => {
  vi.stubGlobal('dshDesktop', { cadDrawing })
})

async function open(rebuild: object) {
  cadDrawing.mockResolvedValueOnce([{
    name: '多组.dwg', jobId, revision: 3, units: 'mm', rows: [], decisions: [], rebuild,
  }])
  render(<CadPrecisionReview sessionId="first" />)
  const target = await screen.findByRole('combobox', { name: targetLabel })
  expect(target.textContent).toBe('选择孔组')
  expect(button(submit)).toHaveProperty('disabled', true)
}

async function selectGroups() {
  await choose('孔组 2 首孔', '120° · 句柄 C21')
  await choose('孔组 2 编号方向', '逆时针')
  await choose('孔组 1 首孔', '90° · 句柄 C11')
  expect(button(submit)).toHaveProperty('disabled', true)
  expect(screen.queryByRole('button', { name: preview })).toBeNull()
  await choose('孔组 1 编号方向', '顺时针')
}

it('原意 G2 不预选，先选内圈仍按主组在前提交，失败重试复用请求号，改目标后重置', async () => {
  await open({ candidate, target: 'G2', change: { holeCount: 6 } })
  expect(screen.getByText(/用户原意「G2」/u)).toBeTruthy()
  await selectGroups()
  expect(button(submit)).toHaveProperty('disabled', true)
  await choose(targetLabel, inner)
  expect(screen.getByText('改动 · 孔数 3 → 6')).toBeTruthy()
  click(preview)
  const view = screen.getByRole('img', { name: preview })
  expect(view.querySelectorAll('circle[data-layer="HOLES_EXTRA"]')).toHaveLength(6)
  expect(view.querySelector('[data-feature-id="g2-pitch"]')?.getAttribute('stroke-width')).toBe('3')
  expect(view.querySelector('[data-hole-id="g2-hole-0-of-1"]')?.getAttribute('stroke-width')).toBe('3')
  cadDrawing.mockRejectedValueOnce(new Error('private')).mockRejectedValueOnce(new Error('private'))
    .mockResolvedValueOnce({ jobId: 'generated' })
  click(submit)
  await screen.findByRole('alert')
  const first = cadDrawing.mock.calls[1]?.[0] as { requestId: string }
  expect(first.requestId).toBeTruthy()
  expect(first).toEqual({
    action: 'precision-flange-draw', sessionId: 'first', jobId, revision: 3, requestId: first.requestId,
    targetIndex: 1, confirmThrough: true, selections: [
      { firstHandle: 'C11', direction: 'clockwise' },
      { firstHandle: 'C21', direction: 'counterclockwise' },
    ],
  })
  click(submit)
  await screen.findByRole('alert')
  expect(cadDrawing).toHaveBeenLastCalledWith(first)
  await choose(targetLabel, outer)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('改动 · 孔数 4 → 6')).toBeTruthy()
  expect(view.querySelectorAll('circle[data-layer="HOLES_EXTRA"]')).toHaveLength(3)
  expect(view.querySelector('[data-feature-id="g2-pitch"]')?.getAttribute('stroke-width')).toBe('1')
  expect(view.querySelector('[data-feature-id="pitch"]')?.getAttribute('stroke-width')).toBe('3')
  expect(view.querySelector('[data-hole-id="hole-0-of-1"]')?.getAttribute('stroke-width')).toBe('3')
  click(submit)
  await screen.findByText(/端视图已生成/u)
  const last = cadDrawing.mock.calls.at(-1)?.[0] as { requestId: string }
  expect(last.requestId).not.toBe(first.requestId)
  expect(last).toEqual({ ...first, targetIndex: 0, requestId: last.requestId })
})

it('原意第2组仍需手选，目标孔径无变化时阻止提交，改选后恢复', async () => {
  await open({ candidate, target: '第2组', change: { holeDiameter: 10 } })
  expect(screen.getByText(/用户原意「第2组」/u)).toBeTruthy()
  await choose(targetLabel, inner)
  await selectGroups()
  expect(screen.getByRole('alert').textContent).toBe('目标尺寸与所选孔组一致。')
  expect(screen.queryByRole('button', { name: preview })).toBeNull()
  expect(button(submit)).toHaveProperty('disabled', true)
  await choose(targetLabel, outer)
  expect(screen.getByText('改动 · 孔径 Ø18 → Ø10 mm')).toBeTruthy()
  expect(button(submit)).toHaveProperty('disabled', false)
  expect(cadDrawing).toHaveBeenCalledTimes(1)
})

it('预览异常只展示通用提示，阻止生成', async () => {
  const spy = vi.spyOn(groups, 'groupRecipe').mockImplementation(() => { throw new Error('private path') })
  onTestFinished(() => { spy.mockRestore() })
  await open({ candidate, change: { pitchDiameter: 120 } })
  await choose(targetLabel, inner)
  await selectGroups()
  const alert = screen.getByRole('alert')
  expect(alert.textContent).toContain('无法重建端视图')
  expect(alert.textContent).not.toContain('private path')
  expect(button(submit)).toHaveProperty('disabled', true)
})

it('分度圆大小反转后保留原图组号，高亮外圈 G2 的分度圆和非零首孔', async () => {
  await open({ candidate: { ...candidate, sourceOrder: [2, 1] }, target: 'G2', change: { holeCount: 6 } })
  expect(screen.getByText(/已按原图组号排列/u)).toBeTruthy()
  await choose(targetLabel, outer.replace('孔组 1', '孔组 2'))
  await choose('孔组 1 首孔', '120° · 句柄 C21')
  await choose('孔组 1 编号方向', '逆时针')
  await choose('孔组 2 首孔', '90° · 句柄 C11')
  await choose('孔组 2 编号方向', '顺时针')
  expect(screen.getByText('改动 · 孔数 4 → 6')).toBeTruthy()
  click(preview)
  const view = screen.getByRole('img', { name: preview })
  const pitch = view.querySelector('[data-feature-id="g2-pitch"]')
  expect(pitch?.getAttribute('r')).toBe('90')
  expect(pitch?.getAttribute('stroke-width')).toBe('3')
  expect(view.querySelector('[data-hole-id="g2-hole-0-of-1"]')?.getAttribute('stroke-width')).toBe('3')
  expect(screen.getByText('G2 · 顺时针 · 首孔（双圈）90° → 第 2 孔 30°')).toBeTruthy()
  await choose('孔组 2 编号方向', '逆时针')
  expect(screen.getByText('G2 · 逆时针 · 首孔（双圈）90° → 第 2 孔 150°')).toBeTruthy()
})

it('复用已核实的孔序仍需选组，手改后可恢复原序并重新提交', async () => {
  const reuse = '复用原图孔序'
  const primary = { firstHandle: 'C21', direction: 'counterclockwise' }
  const secondary = { firstHandle: 'C11', direction: 'clockwise' }
  await open({
    candidate: { ...candidate, sourceOrder: [2, 1], verifiedSelection: secondary,
      additionalGroups: [{ ...candidate.additionalGroups[0], verifiedSelection: primary }] },
    target: 'G2', change: { holeCount: 6 },
  })
  click(reuse)
  expect(button(submit)).toHaveProperty('disabled', true)
  expect(button(reuse)).toHaveProperty('disabled', true)
  await choose(targetLabel, outer.replace('孔组 1', '孔组 2'))
  await choose('孔组 2 编号方向', '逆时针')
  cadDrawing.mockRejectedValueOnce(new Error('failed')).mockResolvedValueOnce({ jobId: 'generated' })
  click(submit)
  await screen.findByRole('alert')
  const previous = cadDrawing.mock.calls.at(-1)?.[0] as { requestId: string; selections: unknown[] }
  expect(previous.selections).toEqual([primary, { ...secondary, direction: 'counterclockwise' }])
  click(reuse)
  expect(screen.queryByRole('alert')).toBeNull()
  click(submit)
  await screen.findByText('端视图已生成，请在「图纸」中查看。')
  const next = cadDrawing.mock.calls.at(-1)?.[0] as { requestId: string }
  expect(next.requestId).not.toBe(previous.requestId)
  expect(next).toEqual({ ...previous, requestId: next.requestId, selections: [primary, secondary] })
})

it('八组无原意时逐组显示首孔与方向，均无默认选择', async () => {
  const additionalGroups = Array.from({ length: 7 }, (_, i) => group(i + 2, 160 - i * 14, 6, 3))
  await open({ candidate: { ...candidate, additionalGroups }, change: { pitchDiameter: 190 } })
  expect(screen.getAllByRole('combobox')).toHaveLength(17)
  expect(screen.queryByRole('button', { name: '复用原图孔序' })).toBeNull()
  for (let i = 1; i <= 8; i++) {
    expect(screen.getByRole('combobox', { name: `孔组 ${i} 首孔` }).textContent).toBe('选择首孔')
    expect(screen.getByRole('combobox', { name: `孔组 ${i} 编号方向` }).textContent).toBe('选择编号方向')
  }
})
