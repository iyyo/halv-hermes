// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { PrecisionReview } from '../src/cad-precision-contract.ts'
import * as groups from '../src/cad-precision-groups.ts'
import { CadPrecisionReview } from '../src/client/cad-precision-review.tsx'
import { choose, fill } from './cad-flange-group-controls.fixture.ts'
import { button, click, workspaceApi } from './cad-flange-workspace.fixture.ts'

const cadDrawing = workspaceApi()
const jobId = 'a'.repeat(64)
const submit = '确认通孔并生成端视图与 A-A 全剖'
const section = 'A-A 全剖'
const thickness = '法兰厚度 (mm)'
const primary = { firstHandle: 'D2', direction: 'counterclockwise' as const }
const secondary = { firstHandle: 'C1', direction: 'clockwise' as const }
const candidate = {
  insertPath: [], outerHandle: 'A1', boreHandle: 'B1', outerDiameter: 240, boreDiameter: 60,
  pitchDiameter: 180, holeDiameter: 18,
  holes: [15, 105, 195, 285].map((angleDegrees, i) => ({ handle: `C${i}`, angleDegrees })),
}
const multiple = {
  ...candidate, sourceOrder: [2, 1], verifiedSelection: secondary,
  additionalGroups: [{
    pitchDiameter: 110, holeDiameter: 10, verifiedSelection: primary,
    holes: [10, 130, 250].map((angleDegrees, i) => ({ handle: `D${i}`, angleDegrees })),
  }],
}

async function open(source: NonNullable<PrecisionReview['rebuild']>['candidate'], manual = false) {
  vi.stubGlobal('dshDesktop', { cadDrawing })
  cadDrawing.mockResolvedValueOnce([{
    name: '端视.dxf', jobId, revision: 2, units: 'mm', rows: [], decisions: [],
    rebuild: { candidate: source, change: manual ? { fullSection: true } : { thickness: 24.5 } },
  }])
  render(<CadPrecisionReview sessionId="external" />)
  await screen.findByText(manual ? '改动 · 补充法兰厚度并生成 A-A 全剖' : '改动 · 法兰厚度 24.5 mm')
  if (!manual) expect(screen.queryByRole('spinbutton', { name: thickness })).toBeNull()
  expect(screen.getByText('A-A 全剖沿主组（G1）首孔中心与法兰中心的连线剖切。')).toBeTruthy()
  expect(screen.getByText(/按均布通孔重建独立端视图与 A-A 全剖/u)).toBeTruthy()
  expect(screen.queryByRole('combobox', { name: '要修改的孔组' })).toBeNull()
  expect(screen.queryByRole('img', { name: section })).toBeNull()
  expect(button(submit)).toHaveProperty('disabled', true)
}

function checkPreview() {
  expect(screen.getByText('改图预览 · A-A 全剖')).toBeTruthy()
  expect(screen.getByRole('img', { name: section }).querySelectorAll('polygon').length).toBeGreaterThan(0)
  click('改图预览 · 端视图')
  expect(screen.getByRole('img', { name: '改图预览 · 端视图' })).toBeTruthy()
  expect(button(submit)).toHaveProperty('disabled', false)
  expect(cadDrawing).toHaveBeenCalledOnce()
}

async function confirm() {
  cadDrawing.mockResolvedValueOnce({ jobId: 'generated' })
  click(submit)
  await screen.findByText('端视图与 A-A 全剖已生成，请在「图纸」中查看。')
  const request = cadDrawing.mock.calls.at(-1)?.[0] as { requestId: string }
  expect(request.requestId).toBeTruthy()
  expect(request).toMatchObject({
    action: 'precision-flange-draw', sessionId: 'external', jobId, revision: 2, confirmThrough: true,
  })
  expect(request).not.toHaveProperty('targetIndex')
  if (!screen.queryByRole('spinbutton', { name: thickness })) expect(request).not.toHaveProperty('thickness')
  expect(button(submit)).toHaveProperty('disabled', true)
  return request
}

it('单组手填厚度校验原始精度和范围，修改后重置确认并保留孔序', async () => {
  await open({ ...candidate, verifiedSelection: secondary }, true)
  click('复用原图孔序')
  expect(button(submit)).toHaveProperty('disabled', true)
  for (const value of ['0', '-1', '1000001', '24.00000000000000001', '1e-9']) {
    fill(thickness, value)
    expect(screen.getByRole('alert').textContent).toContain(value === '1e-9' || value.includes('.') ? '8 位小数' : '大于 0')
    expect(button(submit)).toHaveProperty('disabled', true)
    expect(screen.queryByRole('button', { name: '放大预览' })).toBeNull()
  }
  fill(thickness, '24.12345678')
  checkPreview()
  const request = await confirm()
  expect(request).toMatchObject({ ...secondary, thickness: 24.12345678 })
  expect(request).not.toHaveProperty('selections')
  fill(thickness, '')
  expect(screen.queryByRole('img', { name: section })).toBeNull()
  expect(button(submit)).toHaveProperty('disabled', true)
  fill(thickness, '25')
  const next = await confirm()
  expect(next).toMatchObject({ ...secondary, thickness: 25 })
  expect(next.requestId).not.toBe(request.requestId)
})

it('多组手填厚度按 G1 放大预览，返回保留输入，提交防重，失败改厚度换请求号', async () => {
  const spy = vi.spyOn(groups, 'groupRecipe')
  onTestFinished(() => { spy.mockRestore() })
  await open(multiple, true)
  fill(thickness, '20')
  expect(button(submit)).toHaveProperty('disabled', true)
  click('复用原图孔序')
  expect(spy).toHaveBeenCalledWith({ candidate: multiple, change: { thickness: 20 } }, undefined, [primary, secondary])
  checkPreview()
  click('放大预览')
  const dialog = await screen.findByRole('dialog', { name: '改图预览' })
  expect(within(dialog).getByText('G1 · 3 孔 · 首孔 250° · 逆时针')).toBeTruthy()
  expect(within(dialog).getByRole('img', { name: section })).toBeTruthy()
  expect(within(dialog).getByRole('img', { name: '改图预览 · 端视图' })).toBeTruthy()
  click('返回修改')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  const input = screen.getByRole('spinbutton', { name: thickness })
  expect(input).toHaveProperty('value', '20')
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(pending.promise)
  click(submit)
  click(submit)
  expect(input).toHaveProperty('disabled', true)
  expect(cadDrawing).toHaveBeenCalledTimes(2)
  const previous = cadDrawing.mock.calls.at(-1)?.[0] as { requestId: string }
  expect(previous.requestId).toBeTruthy()
  pending.reject(new Error('private'))
  await screen.findByText('端视图与 A-A 全剖生成失败，请重试。')
  fill(thickness, '21')
  expect(screen.queryByRole('alert')).toBeNull()
  const request = await confirm()
  expect(request).toMatchObject({ thickness: 21, selections: [primary, secondary] })
  expect(request.requestId).not.toBe(previous.requestId)
})

it('单组补厚度手选首孔和编号方向后预览全剖，沿用单组请求', async () => {
  await open(candidate)
  expect(screen.queryByRole('button', { name: '复用原图孔序' })).toBeNull()
  await choose('首孔', '105° · 句柄 C1')
  expect(button(submit)).toHaveProperty('disabled', true)
  await choose('编号方向', '顺时针')
  checkPreview()
  const request = await confirm()
  expect(request).toMatchObject(secondary)
  expect(request).not.toHaveProperty('selections')
})

it('单组有方向示意时主动复用，手改首孔和方向后可恢复再确认', async () => {
  const reuse = '复用原图孔序'
  await open({ ...candidate, verifiedSelection: secondary })
  const first = screen.getByRole('combobox', { name: '首孔' })
  const direction = screen.getByRole('combobox', { name: '编号方向' })
  expect(first.textContent).toBe('选择首孔')
  expect(direction.textContent).toBe('选择编号方向')
  click(reuse)
  expect(first.textContent).toBe('105° · 句柄 C1')
  expect(direction.textContent).toBe('顺时针')
  expect(button(reuse)).toHaveProperty('disabled', true)
  checkPreview()
  await choose('首孔', '195° · 句柄 C2')
  await choose('编号方向', '逆时针')
  expect(button(reuse)).toHaveProperty('disabled', false)
  click(reuse)
  expect(first.textContent).toBe('105° · 句柄 C1')
  expect(direction.textContent).toBe('顺时针')
  const request = await confirm()
  expect(request).toMatchObject(secondary)
  expect(request).not.toHaveProperty('selections')
})

it('全局厚度免选目标，复用反序原图孔序并允许逐组调整', async () => {
  const spy = vi.spyOn(groups, 'groupRecipe')
  onTestFinished(() => { spy.mockRestore() })
  await open(multiple)
  click('复用原图孔序')
  expect(spy).toHaveBeenCalledWith({ candidate: multiple, change: { thickness: 24.5 } }, undefined, [primary, secondary])
  checkPreview()
  await choose('孔组 2 编号方向', '逆时针')
  const request = await confirm()
  expect(request).toHaveProperty('selections', [primary, { ...secondary, direction: 'counterclockwise' }])
  expect(request).not.toHaveProperty('firstHandle')
  expect(request).not.toHaveProperty('direction')
})

it('全剖等待与失败均说明生成内容，原样重试复用请求号', async () => {
  await open(multiple)
  click('复用原图孔序')
  const pending = Promise.withResolvers<unknown>()
  cadDrawing.mockReturnValueOnce(pending.promise)
  click(submit)
  expect(screen.getByText('正在生成端视图与 A-A 全剖…')).toBeTruthy()
  expect(button(submit)).toHaveProperty('disabled', true)
  const previous = cadDrawing.mock.calls.at(-1)?.[0]
  pending.reject(new Error('private'))
  await screen.findByText('端视图与 A-A 全剖生成失败，请重试。')
  expect(await confirm()).toEqual(previous)
})

it('多组手选不完整时禁止生成，预览异常不暴露技术信息', async () => {
  const spy = vi.spyOn(groups, 'groupRecipe').mockImplementation(() => { throw new Error('private path') })
  onTestFinished(() => { spy.mockRestore() })
  await open(multiple)
  await choose('孔组 1 首孔', '250° · 句柄 D2')
  await choose('孔组 1 编号方向', '逆时针')
  expect(button(submit)).toHaveProperty('disabled', true)
  expect(spy).not.toHaveBeenCalled()
  click('复用原图孔序')
  expect(screen.getByRole('alert').textContent).toBe('无法生成 A-A 全剖，请核对法兰厚度和孔组参数。')
  expect(screen.queryByRole('img', { name: section })).toBeNull()
  expect(button(submit)).toHaveProperty('disabled', true)
})
