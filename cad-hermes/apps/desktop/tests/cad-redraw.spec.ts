import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { reviseFlange } from '../src/cad-flange-revision.ts'
import type { LocalDrawingFiles } from '../src/cad-local-delivery.ts'
import { createLocalCadChannel } from '../src/cad-local-drawing.ts'

type ScriptArguments = [script: string, directory: string, stage: string, flag: string, name: string, ...options: string[]]
const run = vi.hoisted(() => vi.fn<(program: string, args: ScriptArguments) => Promise<void>>())
vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: run }),
}))

const sessionId = 'redraw-session'
const jobId = '6de31263-2a85-4d41-affc-2618259e944d'
const parentId = '58e8edd4-fd3a-4fa0-9138-05c2dab7104f'
const request = { action: 'local-redraw', sessionId, jobId } as const
const recipe = { units: 'mm', outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150,
  holeDiameter: 18, holeCount: 4, startAngleDegrees: 0, direction: 'counterclockwise' }
const input = JSON.stringify({ flange: recipe })
const diff = [{ label: '孔数', expected: 4, actual: 3, unit: '个' }]
let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'halv-redraw-test-'))
  vi.stubEnv('HALV_CAD_PYTHON', join(root, 'python'))
  vi.stubEnv('HALV_CAD_DXF2DWG', join(root, 'dxf2dwg'))
  vi.stubEnv('HALV_CAD_DWGREAD', join(root, 'dwgread'))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  run.mockReset()
  await rm(root, { recursive: true, force: true })
})

function setup() {
  const state = { owner: 'alice' as string | undefined, report: JSON.stringify(diff) as string | undefined }
  run.mockImplementation(async (_program, [, folder, stage, , name]) => {
    if (stage === 'convert') {
      if (state.report !== undefined) {
        await writeFile(join(folder, 'readback-diff.json'), state.report)
        throw new Error('DWG 回读失败')
      }
      await writeFile(join(folder, name + '.dwg'), 'AC1015'.padEnd(1200))
    }
    if (stage === 'render') await writeFile(join(folder, name + '.pdf'), '%PDF-1.7'.padEnd(1200))
  })
  const results = new Map<string, LocalDrawingFiles>()
  const progress = vi.fn<Parameters<typeof createLocalCadChannel>[2]>()
  const complete = vi.fn<Parameters<typeof createLocalCadChannel>[3]>((_session, id, files) => {
    results.set(id, files)
  })
  const channel = createLocalCadChannel(root, 'deliver_drawing.py', progress, complete,
    undefined, undefined, undefined, undefined, undefined, undefined,
    async (session, id) => session === sessionId ? results.get(id) : undefined, () => state.owner)
  return { state, channel, progress, complete, results }
}

it.each([
  ['JSON 损坏', '{'],
  ['非数组', JSON.stringify(diff[0])],
  ['空数组', '[]'],
  ['含非法字段', JSON.stringify([...diff, { ...diff[0], path: 'private.dwg' }])],
  ['数值类型错误', JSON.stringify([{ ...diff[0], actual: '3' }])],
  ['超过大小限制', JSON.stringify(diff).padEnd(32769)],
])('报告%s时仍可重绘，失败事件省略差异', async (_reason, report) => {
  const { state, channel, progress, complete } = setup()
  state.report = report
  await expect(channel.draw(input, sessionId, jobId)).rejects.toThrow()
  expect(progress).toHaveBeenLastCalledWith(sessionId, jobId, expect.any(String), true, { canRedraw: true })
  expect(complete).not.toHaveBeenCalled()
  state.report = undefined
  await expect(channel.redraw(request)).resolves.toEqual({ jobId })
  expect(complete).toHaveBeenCalledOnce()
})

it('审阅出图失败只允许回确认面板重试，同号并发和成功重放只交付一次', async () => {
  const { state, channel, progress, complete, results } = setup()
  const confirm = () => channel.draw(input, sessionId, jobId, undefined, { retryFromReview: true })
  await expect(channel.draw(input, sessionId, parentId)).rejects.toThrow()
  await expect(confirm()).rejects.toThrow()
  expect(progress).toHaveBeenLastCalledWith(sessionId, jobId, '绘图失败，请返回原确认面板重试。', true)
  state.report = undefined
  await expect(channel.redraw(request)).rejects.toThrow('失效')
  await expect(channel.redraw({ ...request, jobId: parentId })).rejects.toThrow('失效')
  expect(complete).not.toHaveBeenCalled()
  const [first, second] = await Promise.all([confirm(), confirm()])
  expect(first.flange).toMatchObject({ drawingId: jobId, recipe })
  expect(second).toBe(first)
  expect(await confirm()).toBe(results.get(jobId))
  expect(complete).toHaveBeenCalledOnce()
  await expect(channel.redraw(request)).rejects.toThrow('失效')
})

it('拒绝跨会话、错误任务、切换账号和退出登录后的重绘', async () => {
  const { state, channel, complete } = setup()
  await expect(channel.draw(input, sessionId, jobId)).rejects.toThrow()
  state.report = undefined
  await expect(channel.redraw({ ...request, sessionId: 'other' })).rejects.toThrow('失效')
  await expect(channel.redraw({ ...request, jobId: parentId })).rejects.toThrow('失效')
  state.owner = 'bob'
  await expect(channel.redraw(request)).rejects.toThrow('失效')
  state.owner = undefined
  await expect(channel.redraw(request)).rejects.toThrow('失效')
  expect(run).toHaveBeenCalledTimes(2)
  expect(complete).not.toHaveBeenCalled()
  state.owner = 'alice'
  await expect(channel.redraw(request)).resolves.toEqual({ jobId })
})

it('并发重绘合并为一次交付，成功后原请求过期', async () => {
  const { state, channel, progress, complete, results } = setup()
  await expect(channel.draw(input, sessionId, jobId)).rejects.toThrow()
  expect(progress).toHaveBeenLastCalledWith(sessionId, jobId, expect.any(String), true,
    { canRedraw: true, readbackDiff: diff })
  expect(complete).not.toHaveBeenCalled()
  state.report = undefined
  await expect(Promise.all([channel.redraw(request), channel.redraw(request)]))
    .resolves.toEqual([{ jobId }, { jobId }])
  expect(results.get(jobId)?.flange).toMatchObject({ drawingId: jobId, recipe })
  await expect(channel.redraw(request)).rejects.toThrow('失效')
  expect(complete).toHaveBeenCalledOnce()
  expect(run.mock.calls.map(([, args]) => args[2])).toEqual(['build', 'convert', 'build', 'convert', 'render'])
})

it('改版重绘复用已确认的父版参数和改动，即使父版已无法读取', async () => {
  const { state, channel, results } = setup()
  state.report = undefined
  await channel.draw(JSON.stringify({ flange: { ...recipe, holeCount: 8 } }), sessionId, parentId)
  const parent = results.get(parentId)
  state.report = JSON.stringify(diff)
  const edit = { action: 'flange-revise', sessionId, jobId: parentId, requestId: jobId, holeCount: 4 }
  const skills = [{ skillId: 'omnicad-drafting', name: '制图', description: '', enabled: true }]
  await expect(reviseFlange(edit, channel, skills)).rejects.toThrow()
  expect(results.has(jobId)).toBe(false)
  results.delete(parentId)
  state.report = undefined
  await expect(channel.redraw(request)).resolves.toEqual({ jobId })
  expect(results.get(jobId)?.flange).toMatchObject({ drawingId: parentId, parentId, recipe })
  expect(parent?.flange?.recipe.holeCount).toBe(8)
})

it('重绘再次失败时更新差异，允许继续重绘直到成功', async () => {
  const { state, channel, progress, complete } = setup()
  await expect(channel.draw(input, sessionId, jobId)).rejects.toThrow()
  const nextDiff = [{ ...diff[0], actual: 2 }]
  state.report = JSON.stringify(nextDiff)
  progress.mockClear()
  await expect(channel.redraw(request)).rejects.toThrow()
  expect(progress).toHaveBeenLastCalledWith(sessionId, jobId, expect.any(String), true,
    { canRedraw: true, readbackDiff: nextDiff })
  expect(complete).not.toHaveBeenCalled()
  state.report = undefined
  await expect(channel.redraw(request)).resolves.toEqual({ jobId })
  await expect(channel.redraw(request)).rejects.toThrow('失效')
  expect(complete).toHaveBeenCalledOnce()
})
