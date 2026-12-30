import type { InspectionItem } from './cad-inspection-contract.ts'

type ThreadPoint = Pick<InspectionItem, 'featureId' | 'dimensionId' | 'name' | 'nominal' | 'unit' | 'statement'> & {
  part?: string
  designation?: string | null
  source?: { path: string }
}

/** 当前清单和历史快照均以该版螺距注法为准，原始修改指令可能只包含等级。 */
export function threadGauge(item: ThreadPoint) {
  if (item.name !== '螺距' || item.unit !== 'mm' || (item.part && item.part !== 'stem')) return
  const feature = /^stem-detail-([1-9]\d*)-thread-(internal|external)$/u.exec(item.featureId)
  if (!feature || item.dimensionId !== `stem-detail-${feature[1]}-thread-note-1`) return
  if (item.source && item.source.path !== `stem.segments[${Number(feature[1]) - 1}].thread.pitch`) return

  const parts = item.statement.split(' · ')
  if (parts.length !== 3 || !parts[0] || !parts[1] || /[\r\n]/u.test(item.statement)) return
  const note = /^[左右]端([内外])螺纹 (M(\d+(?:\.\d+)?)×(\d+(?:\.\d+)?)-((?:[1-9][A-Za-z]){1,2}) [左右]旋)$/u.exec(parts[1])
  if (!note) return
  const [, side, specification, diameter, pitch, grade] = note
  if (!specification || !pitch || !grade) return
  const internal = feature[2] === 'internal'
  if (side !== (internal ? '内' : '外') || grade !== (internal ? grade.toUpperCase() : grade.toLowerCase())) return
  if (item.designation != null && grade !== item.designation) return
  if (!(Number(diameter) > 0 && item.nominal > 0) || Number(pitch) !== item.nominal || parts[2] !== '螺距 ' + pitch + ' mm') return
  const kind = internal ? '螺纹塞规' : '螺纹环规'
  const instrument = `${kind} ${specification}`
  if (instrument.length <= 64) return { instrument, kind, specification } as const
}

/** 仅移除旧版独立尺寸中与等级一致的重复螺纹代号，保留端位和尺寸要求。 */
export function independentThreadStatement(item: InspectionItem) {
  if (!item.designation || !/-thread-(?:internal|external)$/u.test(item.featureId) ||
      !/^stem\.segments\[\d+\]\.thread\./u.test(item.source.path) || item.source.path.endsWith('.pitch')) return item.statement
  return item.statement.replace(
    / M\d+(?:\.\d+)?×\d+(?:\.\d+)?-((?:[1-9][A-Za-z]){1,2}) [左右]旋(?= · )/u,
    (code, actual: string) => actual === item.designation ? '' : code,
  )
}
