/** Resolve the actual views of one hole position, independently of the group dimension. */
import { isDeepStrictEqual } from 'node:util'
import { sectionCenters, taperPinDiameters } from './cad-flange-groups.ts'
import { groupDetails } from './cad-flange-inspection-groups.ts'
import { flangeSectionAxisId } from './cad-flange-section.ts'
import type { FlangeRecipe } from './cad-flange.ts'
import type { flangeInspection } from './cad-flange-inspection.ts'
import type { InspectionSheet, InspectionPosition } from './cad-inspection-contract.ts'

type Canonical = ReturnType<typeof flangeInspection>
type Projection = NonNullable<InspectionPosition['projections']>[number]

function cutIndex(recipe: FlangeRecipe) {
  const sections = new Map<string, Map<string, boolean>>()
  for (const group of recipe.additionalGroups ?? []) {
    const { small, large } = taperPinDiameters({ ...group, thickness: recipe.thickness })
    const outer = group.counterbore?.diameter ?? group.countersink?.diameter ?? large
    for (const [kind, diameter] of [['inner', small], ['outer', outer]] as const) {
      // A shallow eccentric cut can show the recess while missing the pilot completely.
      const hits = sectionCenters({ ...group, holeDiameter: diameter }, recipe.startAngleDegrees)
      sections.set(group.id + '-' + kind, new Map(hits.map(hit => [hit.holeId, hit.centered])))
    }
  }
  return sections
}

/** Build a serializable index for the exported feature sheet and historical drawings. */
export function projectionIndex(recipe: FlangeRecipe, canonical: Canonical, entities: ReadonlySet<string | undefined>) {
  const views = new Map(canonical.views.map(view => [view.id, view.name]))
  const instances = new Map(canonical.instances.map(instance => [instance.id, instance]))
  const index: Record<string, { projections: Projection[]; sectionMissed?: boolean }> = {}
  const groups = new Map(recipe.additionalGroups?.map(group => [group.id, group]))
  const cuts = cutIndex(recipe)

  function projection(viewId: string, kind: Projection['kind'], entityIds: string[]): Projection {
    const name = views.get(viewId)
    if (!name || !entityIds.length || entityIds.some(id => !entities.has(id))) {
      throw new Error('法兰测点缺少对应视图或图元，请核对当前图版。')
    }
    return { viewId, name, kind, entityIds }
  }

  for (const item of canonical.characteristics) {
    for (const { id, instanceId } of item.positions) {
      if (!instanceId) continue
      const instance = instances.get(instanceId)
      if (!instance) throw new Error('法兰测点与端视图孔位不匹配。')
      const holeId = instance.throughHoleId ?? instance.id
      if (!/^(g\d+-)?hole-/u.test(holeId)) continue
      const group = groups.get(holeId.split('-')[0] ?? '')
      const pin = (group ?? recipe).taperPin
      const otherEnd = item.dimensionId.endsWith('taper-other-dimension')
      const largeEnd = pin && (pin.datum === 'small') === otherEnd
      const outer = largeEnd || instance.throughHoleId !== undefined
      const circle = largeEnd ? holeId.replace('hole-', 'taper-pin-hole-') : instance.entityId
      const links = [projection('end-view', 'end', [circle])]
      const axis = flangeSectionAxisId(holeId)
      const detailIds = group ? groupDetails(group) : []
      const loops = (instance.sectionEntityIds ?? []).filter(id => !detailIds.includes(id) && id !== axis)
      const centered = group ? cuts.get(group.id + (outer ? '-outer' : '-inner'))?.get(holeId)
        : loops.length ? true : undefined
      if (centered !== undefined) {
        if (!loops.length) throw new Error('法兰剖切孔缺少轮廓。')
        if (centered) loops.push(axis)
        links.push(projection('section-aa', centered ? 'axis' : 'offset', loops))
      }
      if (group && detailIds.length) links.push(projection(group.id + '-detail', 'detail', detailIds))
      index[id] = { projections: links, ...(centered === undefined && { sectionMissed: true }) }
    }
  }
  return index
}

/** Restore links only after matching the stored measurements against the same version. */
export function flangeProjections(sheet: InspectionSheet, recipe: FlangeRecipe, canonical: Canonical,
  entities: ReadonlySet<string | undefined>, stored: unknown) {
  const index = projectionIndex(recipe, canonical, entities)
  if (stored !== undefined && !isDeepStrictEqual(stored, index)) throw new Error('法兰跨视图关联与图版不匹配。')
  const items = new Map(canonical.characteristics.map(item => [item.id, item]))
  if (items.size !== sheet.characteristics.length) throw new Error('法兰检验特性数量与当前图版不匹配，测点关联无效。')
  const instances = new Map(canonical.instances.map(instance => [instance.id, instance]))
  for (const item of sheet.characteristics) {
    const expected = items.get(item.id)
    if (!expected || expected.featureId !== item.featureId || expected.dimensionId !== item.dimensionId ||
        !isDeepStrictEqual(expected.positions, item.positions.map(({ id, instanceId }) => ({ id, instanceId })))) {
      throw new Error('法兰检验特性、孔位或测点与当前图版不匹配，测点关联无效。')
    }
    for (const point of item.positions) {
      if (!point.instanceId || !index[point.id]) continue
      const instance = instances.get(point.instanceId)
      if (!instance || (instance.throughHoleId ?? instance.id) !== point.holeId ||
          !isDeepStrictEqual(instance.center, point.center)) throw new Error('法兰测点与端视图孔位不匹配。')
      Object.assign(point, index[point.id])
    }
  }
}
