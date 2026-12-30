/**
 * C05 · 脱敏法兰样本与本地重放命令。
 * @author wwj
 */
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { replayCadRegression } from '../scripts/cad-regression.ts'
import * as inspection from '../src/cad-flange-inspection.ts'
import * as manifest from '../src/cad-flange-manifest.ts'
import * as parts from '../src/cad-part-version.ts'

const four = ['hole-0-of-1', 'hole-1-of-4', 'hole-1-of-2', 'hole-3-of-4']
const eight = [
  'hole-0-of-1', 'hole-1-of-8', 'hole-1-of-4', 'hole-3-of-8',
  'hole-1-of-2', 'hole-5-of-8', 'hole-3-of-4', 'hole-7-of-8',
]
const sample = {
  schemaVersion: 1, kind: 'FLANGE_HOLE_COUNT', ruleVersion: 'flange-end-view/1', units: 'mm',
  outerDiameter: 200, boreDiameter: 100, pitchDiameter: 150, holeDiameter: 18,
  before: { holeCount: 4, cadValue: 18, positions: four },
  after: { holeCount: 8, cadValue: 18, positions: eight },
}
const measured = {
  ...sample, holeDiameter: 20,
  before: { ...sample.before, cadValue: 19.999999999999996 },
  after: { ...sample.after, cadValue: 20 },
}

afterEach(() => { vi.restoreAllMocks() })

it('只改父版孔数，按完整测点 ID 将原第 2 孔对应到新版第 3 孔', async () => {
  const resolvePart = vi.spyOn(parts, 'resolvePart')
  const build = vi.spyOn(manifest, 'flangeManifest')
  const inspect = vi.spyOn(inspection, 'flangeInspection')
  expect(await replayCadRegression(sample)).toEqual({
    before: 4, after: 8, retained: [{ from: 1, to: 1 }, { from: 2, to: 3 }, { from: 3, to: 5 }, { from: 4, to: 7 }],
  })
  const parentId = resolvePart.mock.calls[0]?.[2]
  expect(resolvePart.mock.calls[1]?.[0]).toEqual({ flange: { parentId, holeCount: 8 } })
  expect(build.mock.calls.map(([version]) => version.recipe)).toMatchObject([
    { holeCount: 4, startAngleDegrees: 0, direction: 'counterclockwise' },
    { holeCount: 8, startAngleDegrees: 0, direction: 'counterclockwise' },
  ])
  expect(inspect).toHaveBeenCalledTimes(2)
})

it('减孔时只保留同一相对周向的测点，支持小数孔径', async () => {
  const six = ['hole-0-of-1', 'hole-1-of-6', 'hole-1-of-3', 'hole-1-of-2', 'hole-2-of-3', 'hole-5-of-6']
  expect(await replayCadRegression({
    ...sample, holeDiameter: 17.3, before: { ...sample.after, cadValue: 17.3 },
    after: { holeCount: 6, cadValue: 17.3, positions: six },
  })).toEqual({ before: 8, after: 6, retained: [{ from: 1, to: 1 }, { from: 5, to: 4 }] })
})

it('保留 Ø20 原生回读的浮点尾差，两版均按设计孔径重放', async () => {
  const build = vi.spyOn(manifest, 'flangeManifest')
  const input = { ...measured, after: { ...measured.after, cadValue: 20 + 9e-10 } }
  const result = await replayCadRegression(input)
  expect(result.retained[1]).toEqual({ from: 2, to: 3 })
  expect(build.mock.calls.map(([version]) => version.recipe.holeDiameter)).toEqual([20, 20])
  expect(input.before.cadValue).toBe(19.999999999999996)
  expect(input.after.cadValue).toBe(20 + 9e-10)
})

it.each([
  { before: { ...measured.before, cadValue: 20 - 1.1e-9 } },
  { after: { ...measured.after, cadValue: 20 + 1.1e-9 } },
  { holeDiameter: 20.000000002 },
])('任一版回读与设计孔径相差超过 1e-9 mm 时拒绝 %#', async (change) => {
  await expect(replayCadRegression({ ...measured, ...change })).rejects.toThrow('原生孔径回读')
})

it('重放孔径即使等于带尾差的原始读数，也必须严格匹配设计值', async () => {
  const inspect = inspection.flangeInspection
  vi.spyOn(inspection, 'flangeInspection').mockImplementationOnce((...args) => {
    const sheet = inspect(...args)
    const hole = sheet.instances.find(row => row.featureId === 'holes')
    if (!hole) throw new Error('缺少通孔')
    hole.radius = measured.before.cadValue / 2
    return sheet
  })
  await expect(replayCadRegression(measured)).rejects.toThrow('重放孔径')
})

it.each([
  { schemaVersion: 2 }, { kind: 'STEM' }, { ruleVersion: 'flange-section/1' }, { units: 'in' },
  { drawingId: 'private' }, { startAngleDegrees: 0 }, { direction: 'clockwise' }, { additionalGroups: [] },
  { thickness: 10 }, { blindHole: null }, { boreDiameter: 0 }, { holeDiameter: '18' },
  { before: { holeCount: 4, positions: four } }, { after: { holeCount: 8, positions: eight } },
  { before: { ...sample.before, cadValue: null } }, { after: { ...sample.after, cadValue: '18' } },
  { before: { ...sample.before, cadValue: 0 } }, { after: { ...sample.after, cadValue: -1 } },
  { before: { ...sample.before, cadValue: Number.NaN } }, { after: { ...sample.after, cadValue: Infinity } },
  { after: { ...sample.after, handle: '70' } }, { before: { ...sample.before, note: 'private' } },
])('拒绝白名单外字段、缺失回读或类型不符的样本 %#', async (change) => {
  await expect(replayCadRegression({ ...sample, ...change })).rejects.toThrow('白名单')
})

it.each([
  { after: sample.before }, { before: { ...sample.before, holeCount: 5 } },
  { after: { ...sample.after, positions: [...eight, 'hole-1-of-9'] } },
  { before: { ...sample.before, positions: four.slice(1) } },
  { after: { ...sample.after, positions: eight.toReversed() } },
  { after: { ...sample.after, positions: eight.with(3, 'hole-1-of-4') } },
  { before: { ...sample.before, positions: four.with(2, 'hole-2-of-4') } },
  { before: { ...sample.before, positions: four.with(1, 'drawing/holeDiameter/hole-1-of-4') } },
  { after: { ...sample.after, positions: eight.with(0, 'g2-hole-0-of-1') } },
  { holeDiameter: 19 }, { before: { ...sample.before, cadValue: 18.1 } }, { after: { ...sample.after, cadValue: 17 } },
])('拦截错孔数、错孔径、重复或非规范测点 %#', async (change) => {
  const resolvePart = vi.spyOn(parts, 'resolvePart')
  await expect(replayCadRegression({ ...sample, ...change })).rejects.toThrow()
  expect(resolvePart).not.toHaveBeenCalled()
})

it('新版孔数导致相邻孔干涉时沿用桌面几何校验', async () => {
  const resolvePart = vi.spyOn(parts, 'resolvePart')
  await expect(replayCadRegression({
    ...sample, outerDiameter: 240, boreDiameter: 60, holeDiameter: 60,
    before: { ...sample.before, cadValue: 60 }, after: { ...sample.after, cadValue: 60 },
  })).rejects.toThrow()
  expect(resolvePart).toHaveBeenCalledTimes(2)
})

it.each(['额外孔', '孔径错误'])('样本有效但生成的端视图出现%s时拒绝', async (change) => {
  const build = manifest.flangeManifest
  vi.spyOn(manifest, 'flangeManifest').mockImplementationOnce((version) => {
    const drawing = build(version)
    const hole = drawing.entities.find(row => row.id === 'hole-0-of-1')
    if (hole?.type !== 'circle') throw new Error('缺少通孔')
    if (change === '额外孔') drawing.entities.push({ ...hole, id: 'hole-1-of-8' })
    else hole.radius += 1
    return drawing
  })
  await expect(replayCadRegression(sample)).rejects.toThrow(/额外的圆|直径或中心/)
})

it.each(['计数', '测点', '标称值', '额外尺寸', '分度圆测点'])('新版检验清单的%s回归能被检出', async (change) => {
  const inspect = inspection.flangeInspection
  vi.spyOn(inspection, 'flangeInspection').mockImplementation((...args) => {
    const sheet = inspect(...args)
    if (!sheet.parentId) return sheet
    const group = sheet.features.find(row => row.id === 'holes')
    const hole = sheet.characteristics.find(row => row.dimensionId === 'hole-dimension')
    const pitch = sheet.characteristics.find(row => row.dimensionId === 'pitch-dimension')
    const point = hole?.positions[2]
    if (!group || !('count' in group) || !hole || !point || !pitch) throw new Error('缺少通孔或测点')
    if (change === '计数') group.count = 9
    if (change === '测点') point.id = hole.id + '/hole-1-of-8'
    if (change === '标称值') hole.nominal = 19
    if (change === '额外尺寸') sheet.characteristics.push(hole)
    if (change === '分度圆测点') pitch.positions = hole.positions
    return sheet
  })
  await expect(replayCadRegression(sample)).rejects.toThrow(/数量与样本|稳定测点|检验特性|四项直径|分度圆的检验测点/)
})

it('本地命令读取 JSON 并返回退出码，输出仅含重放结果或固定提示', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'cad-regression-'))
  const path = join(folder, 'private-name.json')
  const run = () => spawnSync(process.execPath, ['--import', 'tsx/esm', 'apps/desktop/scripts/cad-regression.ts', path], {
    cwd: resolve(import.meta.dirname, '../../..'), encoding: 'utf8', windowsHide: true, timeout: 15_000,
  })
  try {
    await writeFile(path, JSON.stringify(sample))
    const valid = run()
    expect(valid.status).toBe(0)
    expect(valid.stdout).toContain('原第2孔→新版第3孔')
    expect(valid.stdout).toContain('0° 逆时针独立等分')
    expect(valid.stdout + valid.stderr).not.toMatch(/private-name|holeDiameter|[a-f\d]{8}-[a-f\d]{4}-/iu)
    await writeFile(path, JSON.stringify(sample).replace('"cadValue":18', '"cadValue":"private-value","cadValue":18'))
    const invalid = run()
    expect(invalid.status).toBe(1)
    expect(invalid.stderr).toContain('白名单')
    expect(invalid.stdout + invalid.stderr).not.toMatch(/private|\.ts:\d+/iu)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}, 35_000)
