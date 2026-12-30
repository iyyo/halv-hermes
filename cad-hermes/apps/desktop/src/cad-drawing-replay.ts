import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { readFeatureSheet } from './cad-feature-sheet.ts'
import { flangeInspection } from './cad-flange-inspection.ts'
import { groupInspectionLayout, orderedProjection } from './cad-flange-inspection-groups.ts'
import { flangeManifest, type FlangeVersion } from './cad-flange-manifest.ts'
import type { LocalDrawingFiles } from './cad-local-delivery.ts'
import type { resolvePart } from './cad-part-version.ts'
import type { parseLocalDrawing } from './cad-local-drawing.ts'

type Drawing = ReturnType<typeof parseLocalDrawing>
type DrawingParts = Awaited<ReturnType<typeof resolvePart>>

export function drawingInputHash(drawing: unknown, parts: DrawingParts) {
  return createHash('sha256').update(JSON.stringify({ drawing, ...parts })).digest('hex')
}

/**
 * @param archived Parsed drawing from the selected feature sheet.
 * @param current Drawing regenerated from the same stem recipe.
 * @returns Whether the whole drawing matches the current or pre-shoulder projection.
 */
export function matchesStemDrawing(archived: Drawing, current: Drawing) {
  // 旧版完全没有轴肩分界线。仅从当前设计移除整组，拒绝旧图中残缺、偏移或额外的线。
  const entities = archived.entities.length === current.entities.length
    ? current.entities.slice()
    : current.entities.filter(item => !/^stem-shoulder-[1-9]\d*$/u.test(item.id ?? ''))
  if (entities.length !== archived.entities.length) return false
  // 不同 V8 版本采样键槽剖面圆弧时有浮点尾差，仅对该填充的顶点使用 CAD 精度。
  for (const [i, item] of entities.entries()) {
    const old = archived.entities[i]
    if (item.type !== 'hatch' || old?.type !== 'hatch' || !/^stem-detail-\d+-slot-material$/u.test(item.id ?? '')) continue
    if (old.points.length !== item.points.length) return false
    for (const [j, [x, y]] of item.points.entries()) {
      const point = old.points[j]
      if (!point || Math.hypot(x - point[0], y - point[1]) > 1e-9) return false
    }
    entities[i] = { ...item, points: old.points }
  }
  return isDeepStrictEqual(archived, { ...current, entities })
}

function matchesLegacyFlange(version: FlangeVersion, archived: Drawing, patterns: boolean, parse: typeof parseLocalDrawing) {
  const entities = new Map(archived.entities.map(item => [item.id, item]))
  // 端视主分度圆晚于首孔角示意。按归档版本重建整图，保留附加组自己的分度圆和关联。
  const hasPitch = entities.has('pitch-circle')
  const manifest = flangeManifest(version, patterns, hasPitch)
  if (hasPitch && !version.recipe.thickness) {
    const hole = manifest.entities.find(item => item.id === 'hole-dimension')
    if (hole?.type !== 'linear_dimension' || version.recipe.additionalGroups?.length) return false
    const oldOffset = hole.start[1] + version.recipe.holeDiameter
    if (oldOffset === hole.base[1]) return false
    hole.base[1] = oldOffset
  }
  const layout = patterns ? manifest : groupInspectionLayout(version.recipe, entities, manifest)
  const expected = parse(JSON.stringify(layout))
  const requirements = new Map(archived.requirements?.map(item => [item.id, item]))
  if (entities.size !== layout.entities.length || requirements.size !== layout.requirements.length) return false
  // 圆心按旧版布局复核后，将 -0 还原为清单序列化后的 0。
  const ordered: unknown = JSON.parse(JSON.stringify(orderedProjection(layout.entities, entities)))
  return isDeepStrictEqual(expected, {
    ...archived, entities: ordered,
    requirements: layout.requirements.map(item => requirements.get(item.id)),
  })
}

/** Accept only a verified historical representation of the same resolved request. */
export async function matchesLegacyDrawing(prior: LocalDrawingFiles, requestId: string, parts: DrawingParts,
  current: Drawing, parse: typeof parseLocalDrawing) {
  if (!prior.inputHash || !prior.featureHash || ('jobId' in prior && prior.jobId !== requestId)) return false
  const stem = prior.stem && parts.stem
  const endView = parts.flange && prior.flange && parts.flange.recipe.thickness === undefined
  const patterned = parts.flange && prior.flange && current.entities.some(item => item.id?.startsWith('pattern-'))
  if (!stem && !endView && !patterned && !(prior.flange?.recipe.countersink && parts.flange?.recipe.countersink)) return false
  const { drawing, sheet, readback } = await readFeatureSheet({ ...prior, jobId: requestId })
  if (drawingInputHash(drawing, parts) !== prior.inputHash) return false
  if (stem) {
    // The earliest stem exports predate cadReadback. Keep their original empty readings.
    if (JSON.stringify(sheet.stem) !== JSON.stringify(stem)) return false
    if (!readback && (sheet.cadReadback !== undefined || stem.recipe.segments.some(item => item.chamfer))) return false
    const archived = parse(JSON.stringify(drawing))
    // 轴向基准晚于原生槽端半径。只有更早的无半径旧图可按旧版清单重放。
    if (!stem.recipe.datums && stem.recipe.segments.some(item => item.slot) &&
        !archived.entities.some(item => item.type === 'radius_dimension')) {
      const entities = current.entities.filter(item => item.type !== 'radius_dimension')
      const requirements = current.requirements?.filter(item => !/^req-stem-detail-\d+-slot-radius$/u.test(item.id))
      return matchesStemDrawing(archived, { ...current, entities, requirements })
    }
    return matchesStemDrawing(archived, current)
  }
  if (!readback || !parts.flange || JSON.stringify(sheet.flange) !== JSON.stringify(parts.flange)) return false
  const { entities } = sheet.drawing
  const patterns = entities.some(item => item.id?.startsWith('pattern-'))
  if (endView) {
    return matchesLegacyFlange(parts.flange, parse(JSON.stringify(drawing)), patterns, parse)
  }
  if (patterns) return false
  const archived = parse(JSON.stringify(drawing))
  if (patterned && matchesLegacyFlange(parts.flange, archived, false, parse)) return true
  if (!parts.flange.recipe.countersink || entities.some(item => item.id === 'countersink-note' || item.type === 'angular_dimension') ||
      !entities.some(item => item.id === 'countersink-angle-dimension' && item.type === 'text')) return false
  flangeInspection(requestId, parts.flange, archived)
  return true
}
