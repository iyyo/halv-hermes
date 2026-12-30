import { isDeepStrictEqual } from 'node:util'
import type { FlangeRecipe } from './cad-flange.ts'
import { orderedProjection } from './cad-flange-inspection-groups.ts'
import { flangeManifest } from './cad-flange-manifest.ts'
import { flangeSectionEntities, type flangeSection } from './cad-flange-section.ts'
import type { parseLocalDrawing } from './cad-local-drawing.ts'

type Drawing = ReturnType<typeof parseLocalDrawing>
type Entity = Drawing['entities'][number]
type Entities = ReadonlyMap<string | undefined, Entity>
type Section = NonNullable<ReturnType<typeof flangeSection>>

const counterboreIds = new Set([
  'hole-dimension', 'counterbore-diameter-dimension', 'counterbore-depth-dimension',
  'end-cross-axis', 'section-front', 'section-back', 'section-title', 'section-rotation',
])

// Match geometry independently of historical source metadata and signed zero on disk.
function placement(item: Entity | ReturnType<typeof flangeSectionEntities>[number]) {
  switch (item.type) {
    case 'linear_dimension': return [item.start, item.end, item.base, item.angle]
    case 'line': return [item.start, item.end]
    case 'polyline': return [item.points, item.closed]
    case 'text': return [item.insert, item.text, item.height, 'rotation' in item ? item.rotation ?? 0 : 0]
    default: throw new Error('无法核对剖视图元位置：' + (item.id ?? item.type))
  }
}

// 旧版端视直径竖标，剖面横向尺寸的基点在左侧界线上。只能整版匹配。
function checkLegacyCounterbore(recipe: FlangeRecipe, drawing: Drawing, entities: Entities) {
  if (!drawing.drawing_id) throw new Error('旧版圆柱沉孔缺少图号。')
  const expected = flangeManifest({ drawingId: drawing.drawing_id, recipe }, false)
  const scale = recipe.outerDiameter / 200
  const ordered = orderedProjection(expected.entities, entities)
  for (const [index, item] of expected.entities.entries()) {
    if (item.type === 'text' && (item.id === 'section-front' || item.id === 'section-back')) {
      item.insert[0] = -92 * scale
    }
    if (item.type === 'linear_dimension') {
      if (item.id === 'outer-dimension' || item.id === 'pitch-dimension') {
        const radius = item.expected / 2
        const offset = item.id === 'outer-dimension' ? 143 : -143
        item.start = [0, -radius]
        item.end = [0, radius]
        item.base = [offset * scale, -radius]
        item.angle = 90
      } else if (item.angle === 0) {
        item.base[0] = item.start[0]
      }
    }
    if (!isDeepStrictEqual(ordered[index], JSON.parse(JSON.stringify(item)))) {
      throw new Error('旧版圆柱沉孔图元与图版不匹配：' + item.id)
    }
  }
  const requirements = new Map(drawing.requirements?.map(item => [item.id, item]))
  if (drawing.entities.length !== expected.entities.length || !isDeepStrictEqual(drawing.layers, expected.layers) ||
      drawing.requirements?.length !== expected.requirements.length ||
      expected.requirements.some(item => !isDeepStrictEqual(requirements.get(item.id), item))) {
    throw new Error('旧版圆柱沉孔图元数量、图层或要求关联与图版不匹配。')
  }
}

export function checkSingleSection(recipe: FlangeRecipe, section: Section, drawing: Drawing, entities: Entities) {
  // These layouts already compare every entity, including hatches in group details.
  if (recipe.additionalGroups?.length || recipe.blindHole || recipe.taperPin) return
  if (drawing.entities.filter(item => item.type === 'hatch').length !== section.regions.length) {
    throw new Error('A-A 剖视填充数量与材料区域不匹配。')
  }
  if (!recipe.counterbore) return
  const outer = entities.get('outer-dimension')
  if (recipe.startAngleDegrees === 0 && recipe.counterbore.face === 'front' && !recipe.raisedFace &&
      recipe.kind !== 'blind' && outer?.type === 'linear_dimension' && outer.angle === 90) {
    checkLegacyCounterbore(recipe, drawing, entities)
    return
  }
  for (const expected of flangeSectionEntities(recipe, section)) {
    const { id } = expected
    if (!counterboreIds.has(id) && !id.startsWith('cut-') && !id.startsWith('section-axis')) continue
    const actual = entities.get(id)
    if (actual?.type !== expected.type || actual.layer !== expected.layer ||
        JSON.stringify(placement(actual)) !== JSON.stringify(placement(expected))) {
      throw new Error('圆柱沉孔尺寸、加工面或剖切位置与当前图版不匹配：' + id)
    }
  }
}
