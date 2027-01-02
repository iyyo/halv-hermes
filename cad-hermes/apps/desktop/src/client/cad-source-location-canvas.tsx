import { useCallback, useMemo, type MouseEvent } from 'react'
import { Toolbar } from '@base-ui/react/toolbar'
import pill from '@deepseek-ai/dsh-client-ui-primitives/src/client/Pill.module.css'
import { sourceLayout, type SourcePage } from '../cad-source-balloon-contract.ts'
import { SourceSheetViewport } from './cad-source-balloon-canvas.tsx'
import { useSourceBalloonDrag } from './cad-source-balloon-canvas-drag.ts'
import type { LocationEditor } from './cad-source-location-state.ts'

const ink = 'var(--dsw-alias-state-business-primary)'
const paper = 'var(--dsw-alias-bg-layer-1)'

/** Before the first hole is chosen, the rings are unnumbered geometry candidates. */
export function SourceLocationCanvas({ sheet, editor }: { sheet: SourcePage; editor: LocationEditor }) {
  const { draft, ring, placing, place, select, prompt } = editor
  const disabled = Boolean(prompt)
  const layout = useMemo(() => sourceLayout({ ...sheet, marks: [] }), [sheet])
  const { gesture, handlers } = useSourceBalloonDrag({ layout, placing, disabled, place })
  const choose = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    select(Number(event.currentTarget.dataset.location))
  }, [select])
  if (!draft) return null
  const { selected, locations } = draft
  const candidate = !locations.length && Boolean(ring)
  const points = candidate && ring ? ring : locations
  const xs = points.map(p => p.x)
  const ys = points.map(p => p.y)
  const compact = points.length > 1 && Math.max(...xs) - Math.min(...xs) < .4 && Math.max(...ys) - Math.min(...ys) < .4
  const focus = locations[selected]
  const focusKey = focus ? `${focus.x},${focus.y}` : candidate ? draft.method : undefined
  return <SourceSheetViewport image={sheet.image} layout={layout} label="原图测点预览"
    focusKey={focusKey} initialZoom={compact ? 2 : 1} placing={placing} disabled={disabled} gesture={gesture} handlers={handlers}>
    {points.length > 0 && <Toolbar.Root render={<g />} disabled={disabled} aria-label={candidate ? '候选孔位' : '测点位置'}
      data-hole-ring={ring || editor.complete ? '' : undefined}>
      {points.map((point, index) => {
        const { x, y } = layout.pixel(point)
        const active = !candidate && selected === index
        const label = candidate ? `设孔位 ${index + 1} 为首孔` : `图上测点 ${index + 1}`
        return <Toolbar.Button key={`${point.x},${point.y}`} nativeButton={false} aria-label={label} aria-pressed={active}
          className={pill.interactive} data-location={index} onClick={choose}
          render={<g transform={`translate(${x} ${y}) scale(${layout.radius / 16})`} />}>
          <title>{label}</title>
          <circle r="13" stroke={paper} fill="transparent" strokeWidth="4" />
          <circle r="13" stroke={ink} strokeWidth={active ? 3 : 2} fill={active ? ink : 'transparent'} />
          <circle r="2.5" fill={active ? paper : ink} />
          {!candidate && <text x="0" y={y < layout.radius * 2 ? 29 : -18} fontSize="15" fontWeight="600"
            textAnchor="middle" stroke={paper} strokeWidth="3" paintOrder="stroke" fill={ink}>{index + 1}</text>}
        </Toolbar.Button>
      })}
    </Toolbar.Root>}
  </SourceSheetViewport>
}
