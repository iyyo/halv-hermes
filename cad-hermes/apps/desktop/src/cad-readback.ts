/** Bind the converter's native DIMENSION observations to the exact DWG and drawing manifest. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import type { ReadbackDiff } from './cad-readback-diff.ts'
import { frameCells } from './cad-frame-cells.ts'
import { z } from 'zod'

export class ReadbackMismatch extends Error {
  constructor(message: string, readonly diff: ReadbackDiff[]) {
    super(message)
  }
}

const reading = z.strictObject({
  dimensionId: z.string().max(128).regex(/\S/u),
  handle: z.string().regex(/^(?!0+$)[0-9A-Fa-f]{1,16}$/u),
  value: z.number().positive(),
  anchor: z.tuple([z.number(), z.number()]),
})

export const readbackSchema = z.strictObject({
  schemaVersion: z.literal(1),
  dwgSha256: z.string().regex(/^[0-9A-Fa-f]{64}$/u),
  dimensions: z.array(reading).max(2000),
}).superRefine(({ dimensions }, context) => {
  const ids = new Set<string>()
  const handles = new Set<string>()
  for (const { dimensionId, handle } of dimensions) {
    // Handles are hexadecimal integers. Preserve the converter's spelling in the report.
    const key = handle.toUpperCase().replace(/^0+/u, '')
    if (ids.has(dimensionId) || handles.has(key)) {
      context.addIssue({ code: 'custom', message: 'DWG 回读尺寸 ID 或句柄重复。' })
      return
    }
    ids.add(dimensionId)
    handles.add(key)
  }
})

/** Keep the value cell and its location until the converter observation has been checked. */
export const readbackEntity = z.object({
  type: z.string().min(1), id: z.string().optional(), expected: z.number().optional(), value: z.number().optional(),
  insert: z.unknown().optional(), height: z.unknown().optional(), cells: z.unknown().optional(),
})
type Entity = z.infer<typeof readbackEntity>
const width = z.number().positive()
const controlFrame = z.object({
  type: z.literal('feature_control_frame'), insert: z.tuple([z.number(), z.number()]), height: width,
  cells: frameCells(width, true),
})

function controlTarget(item: Entity) {
  const position = item.id === 'position-dimension'
  const parsed = controlFrame.safeParse(item)
  const error = position ? '孔组位置度须使用带基准的形位框。' : '基体平面度须使用无基准的两格形位框。'
  if (!parsed.success) throw new Error(error)
  const { insert, height, cells: [symbol, tolerance, ...refs] } = parsed.data
  const labels = refs.map(ref => ref.datum)
  if (position ? symbol.symbol !== 'position' || !labels.length || labels.some(label => !/^[A-Z]{1,2}$/u.test(label)) ||
      new Set(labels).size !== labels.length : symbol.symbol !== 'flatness' || labels.length) throw new Error(error)
  const value = Number(position ? tolerance.value.slice(1) : tolerance.value)
  if (!(value > 0) || !Number.isFinite(value) || (position ? 'Ø' : '') + String(value) !== tolerance.value) {
    throw new Error(position ? '位置度公差带直径无效。' : '平面度公差值无效。')
  }
  const anchor = [insert[0] + symbol.width + tolerance.width / 2, insert[1] + height / 2] as const
  return { value, unit: 'mm' as const, anchor }
}

/**
 * Match by stable dimension ID, independent of DWG entity order and repeated measurement values.
 * @param report Converter output or the stored cadReadback field.
 * @param dwgPath DWG bytes to authenticate against the report.
 * @param entities Drawing entities from the same version of the feature sheet.
 * @param isFlange Only flange recipes bind a control frame to a DWG text observation.
 * @returns Validated raw observations, retaining the original measured precision.
 */
export async function verifyReadback(report: unknown, dwgPath: string, entities: readonly Entity[], isFlange = false,
  allowUncalibrated = false) {
  const parsed = readbackSchema.safeParse(report)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const message = issue?.code === 'custom' ? issue.message : 'DWG 回读报告格式无效，请核对尺寸 ID、句柄、读数和定位点。'
    throw new Error(message, { cause: parsed.error })
  }
  const expected = new Map<string, { value?: number; unit: ReadbackDiff['unit']; anchor?: readonly [number, number] }>()
  for (const item of entities) {
    const finish = item.type === 'surface_finish'
    const control = isFlange && (item.id === 'flatness-dimension' || item.id === 'position-dimension')
    if (!finish && !control && item.type !== 'linear_dimension' && item.type !== 'diameter_dimension' &&
        item.type !== 'angular_dimension' && item.type !== 'radius_dimension') continue
    if (!item.id?.trim() || expected.has(item.id)) throw new Error('图纸特性清单中的尺寸 ID 为空或重复。')
    if (control) {
      expected.set(item.id, controlTarget(item))
      continue
    }
    const value = finish ? item.value : item.expected
    if (allowUncalibrated && value === undefined &&
        (item.type === 'linear_dimension' || item.type === 'diameter_dimension')) {
      expected.set(item.id, { unit: 'mm' })
      continue
    }
    if (value === undefined || !Number.isFinite(value) || value <= 0) {
      throw new Error(`图纸特性清单中的尺寸 ${item.id} 缺少有效标注值。`)
    }
    const angular = item.type === 'angular_dimension'
    if (angular && value >= 180) throw new Error('角度标注须小于 180°。')
    expected.set(item.id, { value, unit: finish ? 'μm' : angular ? '°' : 'mm' })
  }
  const { dimensions, dwgSha256 } = parsed.data
  if (dimensions.length !== expected.size) {
    throw new ReadbackMismatch('DWG 回读尺寸数量与图纸特性清单不一致。', [
      { label: '尺寸数量', expected: expected.size, actual: dimensions.length, unit: '个' },
    ])
  }
  const differences: ReadbackDiff[] = []
  let message = ''
  for (const { dimensionId, value, anchor } of dimensions) {
    const target = expected.get(dimensionId)
    if (target === undefined) throw new Error(`DWG 回读尺寸 ID 与图纸特性清单不一致：${dimensionId}。`)
    if (target.anchor && Math.hypot(anchor[0] - target.anchor[0], anchor[1] - target.anchor[1]) > 1e-6) {
      const name = dimensionId === 'position-dimension' ? '位置度' : '平面度'
      throw new Error('DWG ' + name + '回读位置与公差数值格不匹配。')
    }
    // Lengths use millimetres, angles use degrees, surface labels use micrometres.
    // A decimal copied from the frame is exact. Native geometry can carry floating point noise.
    if (target.value !== undefined && Math.abs(value - target.value) > (target.anchor ? 0 : 1e-9)) {
      const unit = target.unit === '°' ? '°' : ' ' + target.unit
      message ||= `DWG 尺寸 ${dimensionId} 回读值 ${value}${unit} 与标注值 ${target.value}${unit} 不一致。`
      if (differences.length < 20) differences.push({
        label: ('尺寸 ' + dimensionId).slice(0, 80), expected: target.value, actual: value, unit: target.unit,
      })
    }
  }
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(dwgPath) as AsyncIterable<Buffer>) hash.update(chunk)
  if (hash.digest('hex') !== dwgSha256.toLowerCase()) throw new Error('DWG 文件摘要与回读报告不一致。')
  if (differences.length) throw new ReadbackMismatch(message, differences)
  return parsed.data
}
