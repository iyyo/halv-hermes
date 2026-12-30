/** A-A section in the same drawing coordinates as the exported material loops. */
import { useId } from 'react'
import { SectionHatch } from './cad-section-hatch.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { flangeSection } from '../cad-flange-section.ts'
import { flangeFlatness } from '../cad-flange-flatness.ts'
import { flatnessAnnotation, frameLeaderGeometry } from '../cad-balloon-geometry.ts'
import { blindDetail } from '../cad-flange-blind-section.ts'
import { groupEdges } from './cad-flange-group-edges.ts'
import { positionProjection, positionViewport } from './cad-flange-position-projection.ts'
import { taperSection } from '../cad-flange-taper-section.ts'
import type { FlangeRecipe } from '../cad-flange.ts'
import { ThroughPreview, throughNote, throughView } from './cad-flange-recess-preview.tsx'

/** Align the two base backs even when CAD moved one section to make room for its title. */
export function flangeSectionViews(recipe: FlangeRecipe, original?: FlangeRecipe, groupId = 'g1', current = flangeSection(recipe),
  drawing?: Parameters<typeof positionProjection>[2]) {
  const previous = original && flangeSection(original)
  const position = positionProjection(recipe, groupId, drawing)
  const priorPosition = original && positionProjection(original, groupId)
  const nextCallout = current && flangeFlatness(recipe, current)
  const priorCallout = original && previous && flangeFlatness(original, previous)
  function extent(section: typeof current, callout: typeof nextCallout, marks: typeof position) {
    if (!section) return { above: 0, below: 0 }
    const { maxY, minY, backY } = section
    const frame = callout?.frame
    const top = frame ? Math.max(maxY, frame.insert[1] + frame.height) : maxY
    let bottom = frame ? Math.min(minY, frame.insert[1]) : minY
    for (const box of marks?.boxes ?? []) bottom = Math.min(bottom, box.bottom)
    return { above: top - backY, below: backY - bottom }
  }
  const next = extent(current, nextCallout, position)
  const prior = extent(previous, priorCallout, priorPosition)
  const above = Math.max(next.above, prior.above)
  const below = Math.max(next.below, prior.below)
  const groups = [recipe, original].map(part => part?.additionalGroups?.find(group => group.id === groupId))
  const scale = recipe.outerDiameter / 200
  const taper = groups.some(group => group?.taperPin)
  const recess = groups.some(group => group?.counterbore || group?.countersink)
  const showDetail = taper || recess || groups.some(group => group?.blindHole)
  const gap = (recess ? 28 : 16) * scale
  const offset = taper ? (12 + 58) * scale : gap
  const detailDepth = position || priorPosition ? Math.max(current?.thickness ?? 0, previous?.thickness ?? 0) : below
  const detailHeight = offset + detailDepth + (taper ? 22 * scale : 0)
  const height = above + below + (showDetail ? detailHeight : 0)
  function detail(index: number, section: typeof current) {
    const group = groups[index]
    if (!section || !group) return
    const top = section.backY - below - offset
    if (!group.blindHole) return throughView(group, scale, top, section.thickness)
    const profile = blindDetail(group.blindHole, group.holeDiameter, scale, 0, top, section.thickness)
    return { ...profile, top, id: group.id, drill: group.blindHole }
  }
  const active = { section: current, height, top: (current?.backY ?? 0) + above, detail: detail(0, current),
    callout: nextCallout, position }
  const parent = { section: previous, height, top: (previous?.backY ?? 0) + above, detail: detail(1, previous),
    callout: priorCallout, position: priorPosition }
  const viewport = positionViewport(recipe.outerDiameter, active, parent)
  return { current: { ...active, viewport }, previous: { ...parent, viewport } }
}

export type FlangeSectionView = ReturnType<typeof flangeSectionViews>['current']

type Section = NonNullable<FlangeSectionView['section']>
type Point = Section['regions'][number]['points'][number]

// Trace only the actual cut edges. In particular, two holes on a blind flange can share one material loop.
function highlightedEdges(recipe: FlangeRecipe, section: Section, feature: string, holeId?: string) {
  const { axes, frontY, backY, shoulderY, tipY, regions } = section
  if (feature === 'pitch' || feature.endsWith('-pitch')) {
    const prefix = feature.slice(0, -'pitch'.length) + 'hole-'
    return axes.filter(axis => axis.holeId.startsWith(prefix)).map(({ x }) => `M${x} ${frontY}V${backY}`).join(' ')
  }
  if (holeId && feature.startsWith('g')) return groupEdges(recipe, section, feature, holeId)
  const axis = axes.find(row => row.holeId === holeId)
  const taper = taperSection(recipe)
  function onWall(x: number, diameter: number) {
    return axis && (x === axis.x - diameter / 2 || x === axis.x + diameter / 2)
  }
  function matches([x, y]: Point, [endX, endY]: Point) {
    const vertical = x === endX
    const bore = vertical && recipe.kind !== 'blind' && Math.abs(x) === recipe.boreDiameter / 2
    switch (feature) {
      case 'outer': return vertical && Math.abs(x) === recipe.outerDiameter / 2
      case 'bore': return bore
      case 'body': return y === endY && (y === frontY || y === backY)
      case 'flatness': return recipe.flatness && y === endY && y === (recipe.flatness.face === 'front' ? frontY : backY)
      case 'raised-face': return !bore && (Math.min(y, endY) < frontY || Math.max(y, endY) > backY)
      case 'taper-other':
      case 'blind-depth':
      case 'blind-tip-depth':
      case 'holes': {
        if (taper) {
          const mouth = (px: number, py: number) => (py === frontY && onWall(px, taper.frontRadius * 2)) ||
            (py === backY && onWall(px, taper.backRadius * 2))
          return y !== endY && mouth(x, y) && mouth(endX, endY)
        }
        if (vertical) return feature !== 'blind-tip-depth' && onWall(x, recipe.holeDiameter) &&
          Math.min(y, endY) >= frontY && Math.max(y, endY) <= backY
        if (!recipe.blindHole || !axis || feature === 'blind-depth') return false
        const startWall = y === shoulderY && onWall(x, recipe.holeDiameter)
        const endWall = endY === shoulderY && onWall(endX, recipe.holeDiameter)
        if (!recipe.blindHole.tipDepth) return feature === 'holes' && startWall && endWall
        return (startWall && endX === axis.x && endY === tipY) || (endWall && x === axis.x && y === tipY)
      }
      case 'countersinks': {
        if (!recipe.countersink || vertical || y === endY) return false
        const { diameter, face } = recipe.countersink
        const faceY = face === 'front' ? frontY : backY
        return (y === faceY && endY === shoulderY && onWall(x, diameter) && onWall(endX, recipe.holeDiameter)) ||
          (endY === faceY && y === shoulderY && onWall(endX, diameter) && onWall(x, recipe.holeDiameter))
      }
      case 'counterbores': {
        if (!recipe.counterbore) return false
        const { diameter } = recipe.counterbore
        if (vertical) return onWall(x, diameter)
        return y === shoulderY && endY === shoulderY && (onWall(x, diameter) || onWall(endX, diameter))
      }
      default: return false
    }
  }
  const edges: string[] = []
  for (const { points } of regions) {
    let start = points.at(-1)
    for (const end of points) {
      if (start && matches(start, end)) edges.push(`M${start.join(' ')}L${end.join(' ')}`)
      start = end
    }
  }
  return edges.join(' ')
}

function FlatnessPreview({ callout, active }: { callout: NonNullable<FlangeSectionView['callout']>; active: boolean }) {
  const { frame, leader } = callout
  const { d, label } = flatnessAnnotation(frame)
  const line = frameLeaderGeometry(leader, frame)
  const ink = active ? 'var(--dsw-alias-state-business-primary)' : 'currentColor'
  return <g stroke={ink} fill="none">
    <path data-entity-id={leader.id} d={line.d} vectorEffect="non-scaling-stroke" />
    <path data-entity-id={frame.id} d={d} vectorEffect="non-scaling-stroke" />
    <text transform="scale(1 -1)" x={label.at[0]} y={-label.at[1]} fontSize={label.height * 1.3}
      textAnchor="middle" dominantBaseline="central" stroke="none" fill={ink}>{label.text}</text>
  </g>
}

/**
 * @param props Selected drawing recipe, with zoom and placement owned by the sketch.
 * @returns The section geometry or no additional view for a drawing without thickness.
 */
export function FlangeSectionPreview({ recipe, view = flangeSectionViews(recipe).current, feature, holeId, nested }: {
  recipe: FlangeRecipe
  nested?: boolean
  view?: FlangeSectionView
  feature?: string | string[] | undefined
  holeId?: string | undefined
}) {
  const hatch = useId()
  const { section, top, height, detail } = view
  if (!section) return null
  const { outerDiameter } = recipe
  const { backY, frontY, regions, axes } = section
  const drillPath = detail && 'drill' in detail && feature === detail.id + '-blind-tip-depth'
    ? `M${-detail.radius} ${detail.shoulder}L0 ${detail.tip}L${detail.radius} ${detail.shoulder}` : undefined
  const ids = Array.isArray(feature) ? feature : feature ? [feature] : []
  const features = [...new Set(ids.map(id => id === 'position' ? view.position?.holes ?? id : id))]
  const viewBox = [-outerDiameter / 2, -top, outerDiameter, height].join(' ')
  const spacing = outerDiameter / 48
  const lang = document.documentElement.lang
  const chinese = !lang || lang.startsWith('zh')
  const label = chinese ? 'A-A 全剖' : 'Section A-A'
  const faces = chinese ? { back: '背面', front: '正面' } : { back: 'Back', front: 'Front' }
  const local = detail && ('group' in detail ? throughNote(detail, chinese) : [detail.id.toUpperCase(), faces[detail.drill.face],
    (chinese ? '圆柱深 ' : 'Cylindrical depth ') + String(detail.drill.depth) + ' mm'].join(' · '))
  const flatness = recipe.flatness && faces[recipe.flatness.face] + (chinese ? '基体平面度 ' : ' body flatness ') +
    String(recipe.flatness.tolerance) + ' mm'
  const placement = nested ? { x: -outerDiameter / 2, y: -top, width: outerDiameter, height } : { width: '100%' }
  return <svg role="img" className={fields.label} aria-label={label} aria-description={[local, flatness].filter(Boolean).join(' · ') || undefined}
    {...placement} viewBox={viewBox} overflow="visible">
    <SectionHatch id={hatch} spacing={spacing} />
    <g transform="scale(1 -1)" stroke="currentColor">
      {regions.map(region => <polygon key={region.id} points={region.points.map(point => point.join(',')).join(' ')}
        fill={'url(#' + hatch + ')'} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />)}
      {detail && 'group' in detail && <ThroughPreview detail={detail} features={features} spacing={spacing} hatch={hatch} chinese={chinese} />}
      {detail && 'drill' in detail && <g data-entity-id={detail.id + '-detail-section'}>
        <polygon points={detail.points.map(point => point.join(',')).join(' ')}
          fill={'url(#' + hatch + ')'} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        <line x1={0} x2={0} y1={detail.top + spacing} y2={detail.bottom - spacing}
          strokeDasharray="6 3 1 3" vectorEffect="non-scaling-stroke" />
        <path d={drillPath ?? `M${detail.radius} ${detail.entry}V${detail.shoulder}`}
          fill="none" stroke="var(--dsw-alias-state-business-primary)" strokeWidth={3} vectorEffect="non-scaling-stroke" />
        <text transform="scale(1 -1)" x={0} y={-detail.top - 1.5 * spacing} fontSize={1.5 * spacing}
          textAnchor="middle" stroke="none" fill="currentColor">{local}</text>
      </g>}
      <g strokeDasharray="6 3 1 3">
        <line x1={0} x2={0} y1={section.minY} y2={section.maxY} vectorEffect="non-scaling-stroke" />
        {axes.map(axis => <line key={axis.holeId} x1={axis.x} x2={axis.x} y1={frontY} y2={backY}
          vectorEffect="non-scaling-stroke" />)}
      </g>
      {view.callout && <FlatnessPreview callout={view.callout} active={features.includes('flatness')} />}
      {features.map((id) => {
        const edges = highlightedEdges(recipe, section, id, holeId)
        const wallFeature = id.replace(/taper-other$/u, 'holes')
        return edges && <path key={id} data-feature-id={wallFeature} d={edges} fill="none" pointerEvents="none"
          stroke="var(--dsw-alias-state-business-primary)" strokeWidth={3} vectorEffect="non-scaling-stroke"
          strokeDasharray={wallFeature === 'pitch' || wallFeature.endsWith('-pitch') ? '6 3 1 3' : undefined} />
      })}
    </g>
  </svg>
}
