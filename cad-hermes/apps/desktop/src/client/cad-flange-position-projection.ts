/** Position callouts and the diameter dimensions their datum triangles attach to. */
import type { BalloonBox, BalloonScene } from '../cad-balloon-contract.ts'
import { frameAnnotation } from '../cad-balloon-frame.ts'
import { datumAnnotation, dimensionGeometry, frameLeaderGeometry, noteLabel, textObstacle } from '../cad-balloon-geometry.ts'
import type { FlangeRecipe } from '../cad-flange.ts'
import { flangeDrawingViews } from '../cad-flange-manifest.ts'
import { entityBounds } from '../cad-sheet-bounds.ts'

type Views = ReturnType<typeof flangeDrawingViews>
type Label = BalloonScene['texts'][number]
type Mark = { id: string; d?: string; labels?: Label[]; targetId?: string }

/** @param groupId Stable pattern id. @returns The hole diameter feature shared by the end view and A-A. */
function positionHoles(groupId: string) {
  return groupId === 'g1' ? 'holes' : groupId + '-holes'
}

function datumDimensions(spec: NonNullable<FlangeRecipe['position']>) {
  const ids = new Set<string>()
  for (const { feature, groupId } of spec.datums) {
    if (feature === 'boreAxis') ids.add('bore-dimension')
    if (feature === 'outerAxis') ids.add('outer-dimension')
    if (groupId) ids.add(groupId === 'g1' ? 'hole-dimension' : groupId + '-hole-dimension')
  }
  return ids
}

/**
 * @param recipe Confirmed or validated draft parameters.
 * @param groupId Currently displayed pattern.
 * @param drawing Already projected draft, when available.
 * @returns CAD strokes and label centres, scoped to the selected controlled pattern.
 */
export function positionProjection(recipe: FlangeRecipe, groupId: string, drawing?: Views) {
  if (!recipe.position || recipe.position.groupId !== groupId) return
  const { position, entities, flatness } = drawing ?? flangeDrawingViews(recipe)
  const frame = position.find(item => item.type === 'feature_control_frame')
  if (!frame) return
  const marks: Mark[] = []
  const boxes: BalloonBox[] = []
  const ids = datumDimensions(recipe.position)
  const scale = recipe.outerDiameter / 200
  for (const entity of entities) {
    if (entity.type !== 'linear_dimension' || !ids.has(entity.id)) continue
    const id = entity.id.replace(/^g\d+-/u, '')
    const dimension: Parameters<typeof dimensionGeometry>[0] = {
      ...entity, id, start: [...entity.start], end: [...entity.end], base: [...entity.base],
    }
    const prefix = id === 'hole-dimension' ? '1×Ø' : 'Ø'
    const digits = entity.expected.toFixed(8).replace(/0+$/u, '').replace(/\.$/u, '')
    const { d, label, obstacles } = dimensionGeometry(dimension, {
      scale, stem: false, details: false, text: prefix + digits, anchor: undefined,
    })
    marks.push({ id: entity.id, d, labels: [label] })
    boxes.push(...obstacles)
  }
  for (const entity of position) {
    const { id } = entity
    switch (entity.type) {
      case 'feature_control_frame': {
        const { d, label, datums } = frameAnnotation(entity)
        marks.push({ id, d, labels: [label, ...datums] })
        break
      }
      case 'datum_feature': {
        const { d, label } = datumAnnotation(entity)
        marks.push({ id, d, labels: [label], targetId: entity.targetId })
        break
      }
      case 'leader':
        marks.push({ id, d: frameLeaderGeometry(entity, frame).d, targetId: entity.targetId })
        break
      case 'line':
        marks.push({ id, d: 'M' + entity.start.join(' ') + 'L' + entity.end.join(' ') })
        break
      case 'text':
        marks.push({ id, labels: [noteLabel(entity)] })
        break
    }
  }
  for (const entity of [...position, flatness?.frame, flatness?.leader]) {
    const extent = entityBounds(entity)
    if (!extent) continue
    const [left, bottom, right, top] = extent
    boxes.push({ left, bottom, right, top })
  }
  for (const { labels } of marks) {
    for (const label of labels ?? []) boxes.push(textObstacle(label))
  }
  return { marks, boxes, holes: positionHoles(groupId), targetId: position.find(item => item.type === 'leader')?.targetId }
}

type View = { top: number; height: number; position: ReturnType<typeof positionProjection> }

/**
 * @param diameter Actual flange diameter.
 * @param views Active and parent sections, aligned in the same CAD coordinates.
 * @returns Shared bounds including off-part callouts, rotated witness lines and section details.
 */
export function positionViewport(diameter: number, ...views: View[]) {
  if (!views.some(view => view.position)) return
  const radius = diameter * 0.56
  let left = -radius
  let right = radius
  let bottom = -radius
  let top = radius
  for (const view of views) {
    bottom = Math.min(bottom, view.top - view.height)
    for (const box of view.position?.boxes ?? []) {
      left = Math.min(left, box.left)
      right = Math.max(right, box.right)
      bottom = Math.min(bottom, box.bottom)
      top = Math.max(top, box.top)
    }
  }
  const pad = diameter * 0.025
  const width = right - left + 2 * pad
  const height = top - bottom + 2 * pad
  return { viewBox: [left - pad, -top - pad, width, height].join(' '), height, width }
}
