import { useCallback, useState, type MouseEvent, type ReactNode, type UIEvent } from 'react'
import { Toolbar } from '@base-ui/react/toolbar'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DisclosureRow.tsx'
import { IconEyeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import pill from '@deepseek-ai/dsh-client-ui-primitives/src/client/Pill.module.css'
import quote from '@deepseek-ai/dsh-client-ui-primitives/src/client/QuotePreview.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import { flangeInstanceId, type FlangeRecipe } from '../cad-flange.ts'
import { endViewFeature, holesOf } from './cad-flange-holes.ts'
import { PositionPreview } from './cad-flange-position-preview.tsx'
import { flangeOrder } from './cad-flange-order.ts'
import { FlangeSectionPreview, type FlangeSectionView } from './cad-flange-section-preview.tsx'

export { FlangeChanges } from './cad-flange-changes.tsx'

export { endViewFeature, holesOf }

type SketchProps = {
  recipe: FlangeRecipe
  holes: ReturnType<typeof holesOf>
  selected: string
  feature?: string | string[] | undefined
  zoom: number
  sectionView: FlangeSectionView
  onSelect?: (id: string) => void
  compareTo?: ReadonlySet<string> | undefined
  original?: boolean
  selecting?: boolean
  title?: ReactNode
  children?: ReactNode
}

function syncScroll(event: UIEvent<HTMLDivElement>) {
  const from = event.currentTarget
  const drawings = from.closest('.halv-flange-views')?.querySelectorAll('.halv-flange-paper')
  drawings?.forEach((other) => {
    if (other === from) return
    if (Math.abs(other.scrollLeft - from.scrollLeft) > 1) other.scrollLeft = from.scrollLeft
    if (Math.abs(other.scrollTop - from.scrollTop) > 1) other.scrollTop = from.scrollTop
  })
}

/** A pair uses one zoom and matching scroll offsets. Only the active version accepts a new feedback region. */
export function FlangeSketch(props: SketchProps) {
  const { recipe, zoom, sectionView, compareTo, title, children } = props
  const sectionHeight = sectionView.height
  const { viewport, position } = sectionView
  // The changes-only filter may hide the particular circle that anchors this drawing's leader.
  const view = position && !props.holes.some(hole => hole.id === position.targetId) ? { ...sectionView, position: undefined } : sectionView
  const ratio = viewport ? viewport.height / viewport.width : 1 + sectionHeight / recipe.outerDiameter
  const percent = (length: number) => String(100 * length / recipe.outerDiameter) + '%'
  const width = sectionHeight
    ? 'min(' + String(zoom * 78) + 'cqw, ' + String(zoom * 76 / ratio) + 'cqh)'
    : String(zoom * 78) + 'cqmin'
  const part = <div className="halv-flange-part" role={props.onSelect ? undefined : 'img'}
    aria-label={props.onSelect ? undefined : '改图预览 · 端视图'}>
    <EndView {...props} controlled={view.position?.holes} />
    {props.onSelect && <HoleTargets {...props} onSelect={props.onSelect} />}
    {children}
  </div>
  return <div className="halv-flange-view">
    {title && <div className={`halv-flange-caption ${modal.footer}`}>{title}</div>}
    <div className="halv-flange-paper" onScroll={compareTo ? syncScroll : undefined}>
      <div className="halv-flange-sheet" style={{ width }}>
        {viewport ? <PositionPreview recipe={recipe} view={view} feature={props.feature} selected={props.selected}>
          {part}
        </PositionPreview> : part}
        {!viewport && sectionHeight > 0 && <div className="halv-flange-cut" style={{ paddingBottom: percent(sectionHeight) }}>
          <FlangeSectionPreview recipe={recipe} view={sectionView} feature={props.feature} holeId={props.selected} />
        </div>}
      </div>
    </div>
  </div>
}

/**
 * @param props Valid draft before submission.
 * @returns A read-only end view. Selection and feedback belong to the saved version.
 */
export function FlangeEndPreview({ recipe, targetIndex, view, title: customTitle, defaultOpen = false }: {
  recipe: FlangeRecipe
  targetIndex?: number | null
  view?: FlangeSectionView
  title?: string
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const toggle = useCallback(() => { setOpen(value => !value) }, [])
  const lang = document.documentElement.lang
  const zh = !lang || lang.startsWith('zh')
  const title = customTitle ?? (zh ? '改图预览 · 端视图' : 'Preview · End view')
  if (view?.position) {
    const selected = view.position.targetId ?? ''
    return <PositionPreview recipe={recipe} view={view} feature="position" selected={selected}>
      <div className="halv-flange-part" role="img" aria-label={title}>
        <EndView recipe={recipe} holes={holesOf(recipe)} selected={selected} feature="position" controlled={view.position.holes} />
      </div>
    </PositionPreview>
  }
  const target = targetIndex == null ? undefined : targetIndex === 0 ? '' : recipe.additionalGroups?.[targetIndex - 1]?.id
  const prefix = target ? target + '-' : ''
  const feature = target === undefined ? undefined : [prefix + 'pitch', prefix + 'holes']
  const first = target === undefined ? '' : prefix + flangeInstanceId(0, 1)
  return <DisclosureRow title={title} icon={<IconEyeOutlineRegular size={14} />} expandable expandOnRowClick
    open={open} onToggle={toggle}>
    {open && targetIndex != null && <span className={fields.hint} role="status">
      {flangeOrder(recipe, targetIndex, zh)}
    </span>}
    {open && <div className="halv-flange-part" role="img" aria-label={title}>
      <EndView recipe={recipe} holes={holesOf(recipe)} selected={first} feature={feature} />
    </div>}
  </DisclosureRow>
}

/** Keep every projected circle in drawing space, independent of the button hit targets. */
function EndView({ recipe, holes, compareTo, original, selected, feature, controlled }:
Pick<SketchProps, 'recipe' | 'holes' | 'compareTo' | 'original' | 'selected' | 'feature'> & { controlled?: string | undefined }) {
  const { outerDiameter, raisedFace } = recipe
  const radius = outerDiameter / 2
  const plane = radius * 1.08
  const positioning = Array.isArray(feature) ? feature.includes('position') : feature === 'position'
  const showSelection = !feature || positioning || (Array.isArray(feature) && feature.some(id => id === 'pitch' || id.endsWith('-pitch')))
  function ring(id: string, width: number, holeId?: string, target = id) {
    const highlighted = Array.isArray(feature) ? feature.includes(target) : endViewFeature(feature) === target
    const active = (positioning && controlled === target) || (highlighted && (!holeId || holeId === selected))
    const pitch = id === 'pitch' || id.endsWith('-pitch')
    const stroke = pitch ? 'var(--dsw-alias-label-secondary)' : undefined
    return {
      'data-feature-id': id,
      'data-hole-id': holeId,
      stroke: active ? 'var(--dsw-alias-state-business-primary)' : stroke,
      strokeWidth: active ? 3 : width,
      vectorEffect: 'non-scaling-stroke',
    }
  }
  return <svg className={fields.label} aria-hidden="true" width="100%" height="100%" overflow="visible"
    viewBox={[-radius, -radius, outerDiameter, outerDiameter].join(' ')} fill="none" stroke="currentColor">
    <circle r={radius} {...ring(feature === 'body' ? 'body' : 'outer', 2)} />
    {recipe.kind !== 'blind' && <circle r={recipe.boreDiameter / 2} {...ring('bore', 2)} />}
    <circle r={recipe.pitchDiameter / 2} {...ring('pitch', 1)} data-entity-id="pitch-circle" strokeDasharray="6 3 1 3" />
    {recipe.additionalGroups?.map(group => <circle key={group.id} r={group.pitchDiameter / 2}
      {...ring(group.id + '-pitch', 1)} data-entity-id={group.id + '-pitch-circle'} strokeDasharray="6 3 1 3" />)}
    {recipe.thickness && <g transform={`rotate(${-recipe.startAngleDegrees})`}>
      <line x1={-plane} x2={plane} strokeDasharray="6 3 1 3" vectorEffect="non-scaling-stroke" />
      {[-plane, plane].map(x => <text key={x} x={x} y={-radius * 0.035} fontSize={radius * 0.08}
        fill="currentColor" stroke="none" textAnchor="middle">A</text>)}
    </g>}
    {/* Clear the pitch and cutting lines before drawing any front or rear hole edges. */}
    <g fill="var(--dsw-alias-bg-layer-1)" stroke="none">
      {holes.map(({ id, diameter, center: [x, y] }) =>
        <circle key={id} cx={x} cy={-y} r={diameter / 2} />)}
    </g>
    {compareTo && !original && <g fill="var(--dsw-alias-state-business-primary)" fillOpacity={0.2} stroke="none">
      {holes.map(({ id, diameter, center: [x, y] }) => !compareTo.has(id) &&
        <circle key={id} cx={x} cy={-y} r={diameter / 2} />)}
    </g>}
    {holes.map(({ id, group, diameter, innerRadius, center: [x, y] }) => {
      const holeRadius = diameter / 2
      const { blindHole, counterbore, countersink, taperPin: pin } = group ?? recipe
      const prefix = group ? group.id + '-' : ''
      const recess = countersink ?? counterbore
      const kind = countersink ? 'countersink' : 'counterbore'
      const back = (blindHole ?? pin ?? recess)?.face === 'back'
      const removed = original && compareTo && !compareTo.has(id)
      const holesId = prefix + 'holes'
      const other = prefix + 'taper-other'
      const holeLayer: string = blindHole?.face === 'back' ? 'HOLES_REAR' : 'HOLES_EXTRA'
      const hole = {
        ...ring(holesId, recess || pin ? 1.5 : 2, id, pin?.datum === 'large' ? other : holesId),
        'data-entity-id': group || pin || controlled ? id : undefined,
        'data-layer': group ? holeLayer : undefined,
      }
      let outline = hole
      if (recess || pin) {
        const layer = (pin ? 'TAPER' : 'RECESS') + (back ? '_REAR' : '_EXTRA')
        const mouth = pin ? 'taper-pin' : kind
        const circle = pin ? ring(holesId, 2, id, pin.datum === 'small' ? other : holesId) : ring(prefix + kind + 's', 1, id)
        outline = {
          ...circle,
          'data-entity-id': prefix + mouth + '-' + id.slice(prefix.length),
          'data-layer': group ? layer : undefined,
        }
      }
      return <g key={id} transform={`translate(${x} ${-y})`} stroke={removed ? 'var(--dsw-alias-state-error-primary)' : 'currentColor'}>
        <circle r={holeRadius} {...outline} strokeDasharray={removed || back ? '4 2' : undefined} />
        {(recess || pin) && <circle r={innerRadius} {...hole} />}
        {showSelection && selected === id && <circle r={holeRadius + radius * 0.024} stroke="var(--dsw-alias-state-business-primary)"
          strokeWidth={2.5} vectorEffect="non-scaling-stroke" />}
      </g>
    })}
    {raisedFace && <circle r={raisedFace.diameter / 2} {...ring('raised-face', raisedFace.face === 'front' ? 2 : 1)}
      strokeDasharray={raisedFace.face === 'back' ? '4 2' : undefined} />}
  </svg>
}

function HoleTargets({ recipe, holes, original, selecting, selected, onSelect }: SketchProps & Required<Pick<SketchProps, 'onSelect'>>) {
  const { outerDiameter } = recipe
  const select = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    onSelect(event.currentTarget.value)
  }, [onSelect])
  const percent = (length: number) => String(100 * length / outerDiameter) + '%'
  return <Toolbar.Root aria-label={original ? '原版孔组' : '孔组'} disabled={selecting}>
    {holes.map(({ id, label, diameter, center: [x, y] }) => <Toolbar.Button key={id} value={id}
      className={`${quote.remove} ${pill.interactive}`} focusableWhenDisabled={false}
      style={{ left: percent(outerDiameter / 2 + x), top: percent(outerDiameter / 2 - y),
        width: percent(diameter) }}
      aria-pressed={selected === id} aria-label={(original ? '原版' : '') + label}
      onClick={select} />)}
  </Toolbar.Root>
}
