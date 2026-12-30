import { flangeHoleName } from './cad-flange-inspection-groups.ts'
import type { FlangeVersion } from './cad-flange-manifest.ts'
import type { InspectionPosition } from './cad-inspection-contract.ts'
import type { Snapshot } from './cad-inspection-read.ts'

/** Keep the original hole numbering and labels independent of the selected projection. */
export function positionsOf(data: Snapshot, flange: FlangeVersion | undefined) {
  const instances = new Map(data.instances.map(row => [row.id, row]))
  const names = new Map<string, string>()
  const counts = new Map<string, number>()
  const numbers = new Map<string, number>()
  if (flange) {
    names.set('holes', flangeHoleName(flange.recipe))
    for (const group of flange.recipe.additionalGroups ?? []) {
      names.set(group.id + '-holes', group.id.toUpperCase() + ' ' + flangeHoleName(group))
    }
  }
  for (const { id, featureId } of data.instances) {
    if (!names.has(featureId)) continue
    const number = (counts.get(featureId) ?? 0) + 1
    counts.set(featureId, number)
    numbers.set(id, number)
  }
  return (point: Snapshot['characteristics'][number]['positions'][number], featureId: string, name: string): InspectionPosition => {
    const holeName = names.get(featureId)
    if (!point.instanceId) return { ...point, label: featureId === 'holes' ? '孔组' : name }
    const row = instances.get(point.instanceId)
    if (!row || row.featureId !== featureId) throw new Error('检验测点与零件特征不匹配。')
    const holeId = row.throughHoleId ?? (holeName ? row.id : undefined)
    if (holeId) {
      const number = numbers.get(holeId)
      if (!number) throw new Error('未找到对应的法兰孔。')
      const recess = featureId === 'counterbores' ? '沉孔' : name.replace(/组$/u, '')
      const label = (holeName ?? recess) + ' ' + String(number)
      return { ...point, label, holeId, center: row.center }
    }
    const label = point.angleDegrees === undefined ? name : '对边 ' + String(point.angleDegrees) + '°'
    return { ...point, label, center: row.center }
  }
}
