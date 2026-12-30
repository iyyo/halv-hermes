import type { FlangeHoleGroup } from '../cad-flange.ts'
import { recessDetail } from '../cad-flange-recess-detail.ts'
import { taperDetail, taperLabels } from '../cad-flange-taper-section.ts'

/** Use the exported axial profile even when the main cutting plane misses the hole. */
export function throughView(group: FlangeHoleGroup, scale: number, top: number, thickness: number) {
  const taper = taperDetail(group, scale, 0, top, thickness)
  if (taper && group.taperPin) {
    return { ...taper, top, group, scale, thickness, kind: 'taper-pin' as const, id: group.id, back: group.taperPin.face === 'back' }
  }
  const profile = recessDetail(group, scale, 0, top, thickness)
  const { counterbore, countersink, holeDiameter } = group
  const recess = countersink ?? counterbore
  if (!profile || !recess) return
  const back = recess.face === 'back'
  const kind: 'countersink' | 'counterbore' = countersink ? 'countersink' : 'counterbore'
  return { ...profile, top, group, kind, id: group.id, bore: holeDiameter / 2, back }
}

type View = NonNullable<ReturnType<typeof throughView>>

/** Keep the two spaces after the group number in the CAD callout. */
export function throughNote(detail: View, chinese: boolean) {
  const { group, back } = detail
  const { holeCount, holeDiameter, countersink, counterbore, taperPin } = group
  const face = chinese ? (back ? '背面' : '正面') : (back ? 'Back ' : 'Front ')
  const name = group.id.toUpperCase() + '  '
  if (taperPin && detail.kind === 'taper-pin') {
    if (chinese) return name + taperLabels({ ...group, thickness: detail.thickness }, taperPin).note
    return `${name}${holeCount}×Taper pin hole ${face}large end, ${taperPin.datum} end Ø${holeDiameter}, 1:${taperPin.ratio} ${taperPin.specification}`
  }
  const prefix = name + String(holeCount) + (chinese ? '×通孔 Ø' : '×Through Ø')
  const label = prefix + String(holeDiameter) + ' ' + face
  if (countersink) return label + (chinese ? '锥形沉孔 Ø' : 'Countersink Ø') +
    String(countersink.diameter) + '×' + String(countersink.angleDegrees) + '°'
  if (counterbore) return label + (chinese ? '圆柱沉孔 Ø' : 'Counterbore Ø') +
    String(counterbore.diameter) + (chinese ? ' 深' : ' depth ') + String(counterbore.depth)
  return ''
}

/** Render both material loops and highlight the selected hole's axial walls. */
export function ThroughPreview({ detail, features, spacing, hatch, chinese }: {
  detail: View
  features: string[]
  spacing: number
  hatch: string
  chinese: boolean
}) {
  const { id, top, bottom, kind, group, back } = detail
  const clockwise = group.direction === 'clockwise'
  const pattern = chinese
    ? `分度圆 Ø${group.pitchDiameter}，首孔 ${group.startAngleDegrees}°，${clockwise ? '顺时针' : '逆时针'}均布`
    : `PCD Ø${group.pitchDiameter}, ${group.startAngleDegrees}°, ${clockwise ? 'clockwise' : 'counterclockwise'}`
  const prefix = id + '-detail-'
  const taper = detail.kind === 'taper-pin' ? detail : undefined
  const active = features.filter(feature => feature === id + '-holes' || feature === id + (taper ? '-taper-other' : '-' + kind + 's'))
  const note = throughNote(detail, chinese)
  const extension = taper ? 5 * taper.scale : spacing
  const noteY = top + (taper ? 58 * taper.scale : 3.6 * spacing)
  const patternY = top + (taper ? 46 * taper.scale : 1.5 * spacing)
  const noteSize = taper ? Math.min(1.5 * spacing, 200 * taper.scale / Array.from(note).length) : 1.5 * spacing
  function wall(sign: number, through: boolean) {
    if (detail.kind === 'taper-pin') return `M${sign * detail.frontRadius} ${bottom}L${sign * detail.backRadius} ${top}`
    const { bore, radius, entry, shoulder } = detail
    const inner = sign * bore
    const outer = sign * radius
    if (through) return `M${inner} ${shoulder}V${back ? bottom : top}`
    const step = kind === 'counterbore' ? 'V' + String(shoulder) : ''
    return `M${outer} ${entry}${step}L${inner} ${shoulder}`
  }
  function diameter(nominal: boolean, radius: number, y: number) {
    const dimension = id + (nominal ? '-hole-dimension' : '-taper-other-dimension')
    const highlight = active.includes(id + (nominal ? '-holes' : '-taper-other'))
    return <text data-entity-id={dimension} x={0} y={-y} dominantBaseline="central" fontSize={1.5 * spacing}
      fill={highlight ? 'var(--dsw-alias-state-business-primary)' : 'currentColor'}>Ø{Number((radius * 2).toPrecision(12))}</text>
  }
  return <g data-entity-id={id + '-detail'}>
    {(['left', 'right'] as const).map(side => <g key={side} data-entity-id={prefix + side + '-hatch'}>
      <polygon data-entity-id={prefix + side + '-section'} points={detail[side].map(point => point.join(' ')).join(' ')}
        fill={'url(#' + hatch + ')'} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </g>)}
    <line data-entity-id={prefix + 'axis'} x1={0} x2={0} y1={top + extension} y2={bottom - extension}
      strokeDasharray="6 3 1 3" vectorEffect="non-scaling-stroke" />
    {active.map((feature) => {
      const through = feature === id + '-holes'
      return <path key={feature} data-feature-id={taper ? id + '-holes' : feature}
        d={wall(-1, through) + ' ' + wall(1, through)} fill="none"
        stroke="var(--dsw-alias-state-business-primary)" strokeWidth={3} vectorEffect="non-scaling-stroke" />
    })}
    <g transform="scale(1 -1)" textAnchor="middle" stroke="none" fill="currentColor">
      <text data-entity-id={id + '-' + kind + '-note'} x={0} y={-noteY} fontSize={noteSize} xmlSpace="preserve">{note}</text>
      <text data-entity-id={id + '-pattern-note'} x={0} y={-patternY} fontSize={1.3 * spacing}>{pattern}</text>
      {taper && <>
        {diameter(taper.nominalFront, taper.frontRadius, bottom - 16 * taper.scale)}
        {diameter(!taper.nominalFront, taper.backRadius, top + 16 * taper.scale)}
      </>}
    </g>
  </g>
}
