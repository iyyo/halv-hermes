/**
 * C05 · node --import tsx/esm apps/desktop/scripts/cad-regression.ts <样本.json>
 * @author wwj
 */
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { flangeInstanceId } from '../src/cad-flange-groups.ts'
import { flangeInspection } from '../src/cad-flange-inspection.ts'
import { flangeManifest, flangeRecipe, type FlangeVersion } from '../src/cad-flange-manifest.ts'
import { parseLocalDrawing } from '../src/cad-local-drawing.ts'
import { resolvePart } from '../src/cad-part-version.ts'

const fields = flangeRecipe.shape
const revision = z.strictObject({
  holeCount: fields.holeCount,
  cadValue: fields.holeDiameter,
  positions: z.array(z.string()),
})
const payload = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('FLANGE_HOLE_COUNT'),
  ruleVersion: z.literal('flange-end-view/1'),
  units: fields.units,
  outerDiameter: fields.outerDiameter,
  boreDiameter: fields.boreDiameter.positive(),
  pitchDiameter: fields.pitchDiameter,
  holeDiameter: fields.holeDiameter,
  before: revision,
  after: revision,
})
type Sample = z.infer<typeof payload>
type Revision = z.infer<typeof revision>

const diameters = [
  { key: 'outer', parameter: 'outerDiameter', feature: 'outer', position: 'outer' },
  { key: 'bore', parameter: 'boreDiameter', feature: 'bore', position: 'bore' },
  { key: 'pitch', parameter: 'pitchDiameter', feature: 'holes', position: 'group' },
  { key: 'hole', parameter: 'holeDiameter', feature: 'holes', position: null },
] as const
const session = 'cad-regression'

// 只有本脚本的固定提示可显示。文件路径、解析器错误和原始字段可能含私有信息。
class RegressionError extends Error {}

function parseSample(input: unknown) {
  const parsed = payload.safeParse(input)
  if (!parsed.success) throw new RegressionError('请核对脱敏样本 v1 的必填字段、类型及白名单。')
  const { before, after, holeDiameter } = parsed.data
  if (before.holeCount === after.holeCount) throw new RegressionError('修改前后孔数相同。')
  for (const { holeCount, cadValue, positions } of [before, after]) {
    // 与 verifyReadback 一致，仅对原生读数容许浮点尾差，重放几何仍按设计孔径核对。
    if (Math.abs(cadValue - holeDiameter) > 1e-9) throw new RegressionError('原生孔径回读与样本孔径不一致。')
    if (positions.length !== holeCount || positions.some((id, i) => id !== flangeInstanceId(i, holeCount))) {
      throw new RegressionError('逐孔测点数量、顺序或约分后的周向 ID 不匹配。')
    }
  }
  return parsed.data
}

function inspect(sample: Sample, expected: Revision, version: FlangeVersion, versionId: string) {
  const drawing = parseLocalDrawing(JSON.stringify(flangeManifest(version)))
  const sheet = flangeInspection(versionId, version, drawing)
  const dimensions = drawing.entities.filter(item => item.type === 'linear_dimension')
  if (sheet.ruleVersion !== sample.ruleVersion || sheet.unit !== sample.units ||
      sheet.views.length !== 1 || sheet.views[0]?.id !== 'end-view' ||
      dimensions.length !== 4 || drawing.requirements?.length !== 4 || sheet.characteristics.length !== 4) {
    throw new RegressionError('重放图版须为含四项直径的普通通孔法兰端视图。')
  }
  for (const { key, parameter, feature, position } of diameters) {
    const item = sheet.characteristics.find(row => row.requirementId === key)
    const dimension = dimensions.find(row => row.id === key + '-dimension')
    if (!item || item.featureId !== feature || item.id !== version.drawingId + '/' + parameter ||
        item.unit !== sample.units || item.nominal !== sample[parameter] || dimension?.expected === undefined ||
        item.dimensionId !== dimension.id || Math.abs(dimension.expected - item.nominal) > 1e-9) {
      throw new RegressionError('重放直径标注或检验特性与样本不一致。')
    }
    if (position && (item.positions.length !== 1 || item.positions[0]?.id !== item.id + '/' + position)) {
      throw new RegressionError('外径、内孔或分度圆的检验测点不匹配。')
    }
  }

  const { holeCount, positions } = expected
  const group = sheet.features.find(item => item.id === 'holes')
  const holes = sheet.instances.filter(item => item.featureId === 'holes')
  const diameter = sheet.characteristics.find(item => item.requirementId === 'hole')
  if (!group || !('count' in group) || group.count !== holeCount || holes.length !== holeCount ||
      !diameter || diameter.positions.length !== holeCount || diameter.instanceIds.length !== holeCount) {
    throw new RegressionError('通孔组、孔实例或孔径测点数量与样本不一致。')
  }
  return diameter.positions.map((point, index) => {
    const hole = holes[index]
    const relative = positions[index]
    if (!hole || !relative || hole.id !== relative || hole.entityId !== relative ||
        diameter.instanceIds[index] !== relative || point.instanceId !== relative || point.id !== diameter.id + '/' + relative) {
      throw new RegressionError('通孔图元、检验实例和稳定测点的关联不一致。')
    }
    const angle = 2 * Math.PI * index / holeCount
    const x = sample.pitchDiameter / 2 * Math.cos(angle)
    const y = sample.pitchDiameter / 2 * Math.sin(angle)
    if (hole.radius * 2 !== sample.holeDiameter || Math.hypot(hole.center[0] - x, hole.center[1] - y) > 1e-9) {
      throw new RegressionError('重放孔径或分度圆上的相对孔位不匹配。')
    }
    return point.id
  })
}

/**
 * @param input 仅含四项直径、孔数变化、原生孔径读数和相对测点的脱敏样本。
 * @returns 两版孔数和按完整测点 ID 匹配的孔序，孔序从 1 开始。
 */
export async function replayCadRegression(input: unknown) {
  const sample = parseSample(input)
  const { units, outerDiameter, boreDiameter, pitchDiameter, holeDiameter, before, after } = sample
  const parentId = randomUUID()
  const versionId = randomUUID()
  // 样本只保留相对周向位置，重放时独立指定零位和方向。
  const original = await resolvePart({ flange: {
    units, outerDiameter, boreDiameter, pitchDiameter, holeDiameter,
    holeCount: before.holeCount, startAngleDegrees: 0, direction: 'counterclockwise',
  } }, session, parentId)
  if (original.flange?.drawingId !== parentId) throw new RegressionError('原版法兰生成失败。')
  const previous = inspect(sample, before, original.flange, parentId)
  const revised = await resolvePart({ flange: { parentId, holeCount: after.holeCount } }, session, versionId,
    (owner, id) => Promise.resolve(owner === session && id === parentId ? original : undefined))
  if (revised.flange?.drawingId !== parentId || revised.flange.parentId !== parentId) {
    throw new RegressionError('孔组改图未关联同一法兰父版。')
  }
  const current = inspect(sample, after, revised.flange, versionId)
  const numbers = new Map(current.map((id, index) => [id, index + 1]))
  const retained: { from: number; to: number }[] = []
  for (const [index, id] of previous.entries()) {
    const to = numbers.get(id)
    if (to !== undefined) retained.push({ from: index + 1, to })
  }
  return { before: previous.length, after: current.length, retained }
}

async function main(args: string[]) {
  const [path] = args
  if (!path || args.length !== 1) {
    throw new RegressionError('用法：node --import tsx/esm apps/desktop/scripts/cad-regression.ts <样本.json>')
  }
  const text = await readFile(path, 'utf8')
  const input: unknown = JSON.parse(text.replace(/^\uFEFF/u, ''))
  // v1 白名单字符串均不含冒号。核对原文成员数，防止 JSON.parse 静默覆盖重名字段。
  const members = Object.keys(payload.shape).length + 2 * Object.keys(revision.shape).length
  if (text.match(/"\s*:/gu)?.length !== members) throw new RegressionError('请核对样本白名单，字段须完整且唯一。')
  const { before, after, retained } = await replayCadRegression(input)
  const example = retained.find(row => row.from !== row.to) ?? retained[0]
  if (!example) throw new RegressionError('未找到同一周向的稳定测点。')
  console.log(`C05 重放通过。孔数 ${before}→${after}，两版四项直径一致，孔径与两次样本回读相符。`)
  console.log(`按 0° 逆时针独立等分，仅核对相对孔位。保留 ${retained.length} 个测点，原第${example.from}孔→新版第${example.to}孔。`)
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof RegressionError ? error.message : '重放失败，请核对样本文件、JSON 格式和法兰几何。')
    process.exitCode = 1
  }
}
