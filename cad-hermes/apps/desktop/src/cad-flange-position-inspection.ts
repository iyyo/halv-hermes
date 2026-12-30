import { positionSource, type FlangePosition } from './cad-flange-position.ts'
import type { parseLocalDrawing } from './cad-local-drawing.ts'

type Diameter = {
  requirementId: string
  instanceIds: string[]
  featureId: string
  viewIds?: string[] | undefined
}

/** 孔径与位置度共用孔位和跨视图投影，实测记录按各自的特性 ID 隔离。 */
export function positionInspection(drawingId: string, spec: FlangePosition,
  drawing: ReturnType<typeof parseLocalDrawing>, dimensions: Diameter[]) {
  const { groupId, tolerance, datums, original } = spec
  const group = groupId === 'g1' ? '' : groupId
  const diameter = dimensions.find(row => row.requirementId === (group ? group + '-hole' : 'hole'))
  const requirement = drawing.requirements?.find(row => row.id === 'position')
  if (!diameter || !requirement) throw new Error('位置度缺少受控孔组或标注要求。')
  const parameter = 'position.tolerance'
  const id = [drawingId, group, parameter].filter(Boolean).join('/')
  const viewIds = new Set(diameter.viewIds)
  if (datums.some(ref => ref.feature === 'front' || ref.feature === 'back')) viewIds.add('section-aa')
  return {
    id, name: groupId.toUpperCase() + ' 孔组位置度', featureId: diameter.featureId,
    requirementId: requirement.id, parameter, dimensionId: 'position-dimension',
    viewId: 'end-view', viewIds: [...viewIds], entityIds: requirement.entities,
    nominal: tolerance, unit: 'mm', statement: requirement.statement,
    source: { path: positionSource, original: original ?? null, status: '待核对原始要求' },
    lowerDeviation: null, upperDeviation: null, lowerLimit: null, upperLimit: null,
    method: null, review: '待工程复核', instanceIds: [...diameter.instanceIds],
    positions: diameter.instanceIds.map(instanceId => ({ id: id + '/' + instanceId, instanceId })),
  }
}
