/** U07 阀杆图纸定位，SVG 坐标与 CAD 共用毫米比例。 */
import { useCallback, useId, useMemo, type MouseEvent } from 'react'
import { SectionHatch } from './cad-section-hatch.tsx'
import { Toolbar } from '@base-ui/react/toolbar'
import pill from '@deepseek-ai/dsh-client-ui-primitives/src/client/Pill.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { InspectionItem, InspectionPosition } from '../cad-inspection-contract.ts'
import type { StemPoint } from '../cad-stem-detail.ts'
import type { StemRecipe } from '../cad-stem-model.ts'
import { arcPath, inspectionFocus, inspectionProjection, stemFeaturePreview, type StemGeometry } from './cad-stem-inspection-geometry.ts'

type Props = {
  recipe: StemRecipe
  item: InspectionItem | undefined
  position: InspectionPosition | undefined
  onSegment: (index: number) => void
  zoom?: number
}

const primary = 'var(--dsw-alias-label-primary)'
const accent = 'var(--dsw-alias-state-business-primary)'
const secondary = 'var(--dsw-alias-label-secondary)'

function DrawingEntity({ entity, highlighted, hatch }: { entity: StemGeometry; highlighted?: boolean; hatch?: string }) {
  const { layer, id } = entity
  const stroke = {
    'data-entity-id': id,
    'data-layer': layer,
    vectorEffect: 'non-scaling-stroke',
    strokeDasharray: layer === 'HIDDEN' ? '4 2' : layer === 'CENTER' ? '6 3 1 3' : undefined,
    strokeWidth: layer === 'OUTLINE' || layer === 'SECTION' ? 1.8 : 1,
  }
  switch (entity.type) {
    case 'line':
      return <line {...stroke} x1={entity.start[0]} y1={entity.start[1]} x2={entity.end[0]} y2={entity.end[1]} />
    case 'arc':
      return <path {...stroke} stroke={highlighted ? accent : undefined} d={arcPath(entity)} />
    case 'circle':
      return <circle {...stroke} cx={entity.center[0]} cy={entity.center[1]} r={entity.radius} />
    case 'polyline':
      return entity.closed ? <polygon {...stroke} points={entity.points.join(' ')} />
        : <polyline {...stroke} points={entity.points.join(' ')} />
    case 'hatch':
      return <polygon data-entity-id={id} data-layer={layer} points={entity.points.join(' ')}
        stroke="none" fill={hatch ? 'url(#' + hatch + ')' : secondary} fillOpacity={hatch ? 1 : 0.14} />
  }
}

type PreviewProps = { recipe: StemRecipe; index: number }

export function CenterHolePreview({ recipe, index }: PreviewProps) {
  return recipe.segments[index]?.centerHole ? <StemFeaturePreview recipe={recipe} index={index} /> : null
}

/** 编辑预览直接绘制出图详图，不带检验选段和测点。 */
export function StemFeaturePreview({ recipe, index }: PreviewProps) {
  const hatch = useId()
  const detail = useMemo(() => stemFeaturePreview(recipe, index), [recipe, index])
  if (!detail) return null
  return <svg className={fields.label} width="100%" height={120} viewBox={detail.viewBox} role="img"
    aria-label={detail.label} fill="none">
    <SectionHatch id={hatch} spacing={detail.spacing} />
    <g transform="scale(1 -1)" stroke={primary}>
      {detail.entities.map(entity => <DrawingEntity key={entity.id} entity={entity} hatch={hatch} />)}
    </g>
  </svg>
}

function Measurement({ points, unit, endpoints = true }: { points: StemPoint[]; unit: number; endpoints?: boolean }) {
  const start = points[0]
  const end = points.at(-1)
  if (!start || !end) return null
  return <g stroke={accent}>
    <polyline points={points.join(' ')} strokeWidth={2} vectorEffect="non-scaling-stroke" />
    {endpoints && <>
      <circle cx={start[0]} cy={start[1]} r={unit * 0.4} fill={accent} stroke="none" />
      <circle cx={end[0]} cy={end[1]} r={unit * 0.4} fill={accent} stroke="none" />
    </>}
  </g>
}

function SurfaceMark({ surface }: { surface: NonNullable<ReturnType<typeof inspectionFocus>['surface']> }) {
  const { lines, circle, insert, text, height } = surface
  return <g data-inspection-focus="" stroke={accent} strokeWidth={1.5}>
    {lines.map(([start, end]) => <line key={start.join(',') + ':' + end.join(',')}
      x1={start[0]} y1={start[1]} x2={end[0]} y2={end[1]} vectorEffect="non-scaling-stroke" />)}
    {circle && <circle cx={circle.center[0]} cy={circle.center[1]} r={circle.radius} vectorEffect="non-scaling-stroke" />}
    <text transform="scale(1 -1)" x={insert[0]} y={-insert[1]} fontSize={height} fill={accent} stroke="none">{text}</text>
  </g>
}

/**
 * @param props 当前版本配方、所选检验特性与测点，以及从零开始的轴段选择回调。
 * @returns 可按轴段点击、键盘选取的主视投影和选中特征详图。
 */
export function StemInspectionView({ recipe, item, position, onSegment, zoom = 1 }: Props) {
  const model = useMemo(() => inspectionProjection(recipe), [recipe])
  const focus = inspectionFocus(model, item, position, Math.min(zoom, 1))
  const size = String(Math.max(1, zoom) * 100) + '%'
  const { detail, unit, center } = focus
  const note = detail?.note
  const showNote = note && !focus.label?.includes(note.text)
  const select = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    onSegment(Number(event.currentTarget.dataset['index']))
  }, [onSegment])
  return <svg width={size} height={size} viewBox={focus.viewBox} preserveAspectRatio="xMidYMid meet"
    aria-label="阀杆检验投影" role="group" fill="none">
    <g transform="scale(1 -1)">
      <g stroke={primary} aria-hidden="true" pointerEvents="none">
        <line x1={-unit} x2={model.totalLength + unit} stroke={secondary}
          strokeDasharray="6 3 1 3" vectorEffect="non-scaling-stroke" />
        <polygon data-entity-id="stem-profile" points={model.profile.join(' ')}
          strokeWidth={2} vectorEffect="non-scaling-stroke" />
        {model.targets.map(target => target.featureId && <g key={target.id} data-feature-id={target.featureId}
          stroke={focus.featureId === target.featureId ? accent : primary}>
          {target.edges.map(entity => <DrawingEntity key={entity.id} entity={entity} />)}
        </g>)}
      </g>
      <Toolbar.Root render={<g />} aria-label="阀杆轴段">
        {model.targets.map(({ id, name, points }, index) => {
          const selected = id === focus.segmentId
          return <Toolbar.Button key={id} nativeButton={false} data-index={index} data-segment-id={id}
            aria-label={name} aria-pressed={selected} onClick={select} className={pill.interactive}
            render={<polygon points={points} fill={accent} fillOpacity={selected && !focus.surface ? 0.14 : 0} />} />
        })}
      </Toolbar.Root>
      {focus.label && <g role="img" aria-label={showNote ? focus.label + ' · ' + note.text : focus.label} pointerEvents="none"
        data-position-id={focus.positionId} data-dimension-id={item?.dimensionId}>
        <Measurement points={focus.line} unit={unit} endpoints={!focus.surface} />
        {focus.surface && <SurfaceMark surface={focus.surface} />}
        {detail && <g data-inspection-focus="" stroke={primary} transform={`translate(${center - detail.center} ${focus.detailY})`}>
          {detail.entities.map(entity => <DrawingEntity key={entity.id} entity={entity}
            highlighted={entity.id === detail.radius?.targetId} />)}
          {showNote && <text data-entity-id={note.id} data-layer={note.layer} transform="scale(1 -1)"
            x={note.x} y={-note.y} fontSize={note.height} fill={accent} stroke="none">{note.text}</text>}
          <Measurement points={detail.line} unit={Math.min(unit, (detail.centerSize ?? detail.radius?.expected ?? Infinity) / 2)} />
        </g>}
      </g>}
    </g>
    {focus.label && !focus.surface && <text x={center} y={-focus.bottom + 2.5 * unit} fill={accent} fontSize={unit * 1.2}
      textAnchor="middle" aria-hidden="true">{focus.label}</text>}
  </svg>
}
