import { useCallback, useMemo } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import { sourceLayout, type SourcePage } from '../cad-source-balloon-contract.ts'
import { MissingQuantity, PartPicker, PartStatus, PartTargets, usePartLocation } from './cad-precision-parts.tsx'
import { SourceSheetViewport } from './cad-source-balloon-canvas.tsx'

type Props = { sheet: SourcePage; evidence: NonNullable<SourcePage['partEvidence']> }
type Part = NonNullable<ReturnType<typeof usePartLocation>>

/** CAD anchors are text centers, PDF anchors are glyph origins. Size the frame to the local row pitch. */
function assemblyFrame(sheet: SourcePage, layout: ReturnType<typeof sourceLayout>, part: Part) {
  const { row, target, focus } = part
  if (!focus) return
  const toPixel = ([x, y]: [number, number]) => layout.pixel({ x, y })
  const { x, y } = toPixel(focus)
  const rows = sheet.partEvidence?.partRows ?? [row]
  const anchors = rows.map(item => item.tokens.find(token => token.text === item.serial))
  const centers = anchors.flatMap(token => token ? [toPixel(token.originRatio)] : [])
  const cells = row.tokens.map(token => toPixel(token.originRatio))
  const span = (axis: 'x' | 'y') => Math.max(...cells.map(p => p[axis])) - Math.min(...cells.map(p => p[axis]))
  const vertical = span('x') < span('y')
  const across = vertical ? 'y' : 'x'
  const down = vertical ? 'x' : 'y'
  const origin = cells.find((_, index) => row.tokens[index]?.text === row.serial)
  if (!origin) return
  const distances = centers.map(point => Math.abs(point[down] - origin[down])).filter(gap => gap > 1)
  const pitch = Math.min(layout.radius * 1.8, ...distances)
  const center = sheet.method === 'cad'
  const size = pitch * (target === 'row' ? .48 : .38)
  const baseline = (vertical ? x : y) - (center ? 0 : pitch * .22)
  const start = vertical ? y : x
  // Keep empty quantity cells visible by using the full table's column extents.
  const columns = target === 'row' ? rows.flatMap(item => item.tokens.map(token => toPixel(token.originRatio)[across])) : []
  const left = Math.max(0, Math.min(start, ...columns) - pitch * (center ? .66 : .34))
  const padding = target === 'row' ? (center ? 3.6 : 1.35) : (center ? .66 : 1)
  const right = Math.min(vertical ? layout.height : layout.width, Math.max(start, ...columns) + pitch * padding)
  const rect = vertical
    ? { x: baseline - size, y: left, width: size * 2, height: right - left }
    : { x: left, y: baseline - size, width: right - left, height: size * 2 }
  return { x, y, rect, pitch }
}

function PartCanvas({ sheet, part }: { sheet: SourcePage; part: Part }) {
  const layout = useMemo(() => sourceLayout({ ...sheet, marks: [] }), [sheet])
  const frame = assemblyFrame(sheet, layout, part)
  if (!frame || !part.target) return null
  const { x, y, rect, pitch } = frame
  const path = part.target === 'row' ? undefined : part.leaderPath?.map(([u, v]) => {
    const point = layout.pixel({ x: u, y: v })
    return `${point.x},${point.y}`
  }).join(' ')
  return <SourceSheetViewport fullWidth image={sheet.image} layout={layout} label="装配明细原图"
    focusKey={part.row.evidenceFingerprint + part.target} initialZoom={sheet.method === 'cad' ? 'selection' : 2}
    selectionRadius={pitch * .45} placing={false} disabled={false}>
    <g role="img" aria-label={part.description} fill="none" stroke="var(--dsw-alias-state-business-primary)" strokeWidth="2">
      {path && <polyline points={path} strokeLinejoin="round" strokeOpacity=".8" vectorEffect="non-scaling-stroke" />}
      {part.target === 'arrow'
        ? <circle data-reading-focus="" cx={x} cy={y} r={pitch * .38} vectorEffect="non-scaling-stroke" />
        : <rect data-reading-focus="" {...rect} vectorEffect="non-scaling-stroke" />}
    </g>
  </SourceSheetViewport>
}

function AssemblyReview({ sheet, evidence }: Props) {
  const part = usePartLocation(evidence, true, true)
  const index = part?.index ?? 0
  const select = part?.setSelected
  const previous = useCallback(() => { select?.(evidence.partRows[index - 1]?.evidenceFingerprint) }, [index, evidence, select])
  const next = useCallback(() => { select?.(evidence.partRows[index + 1]?.evidenceFingerprint) }, [index, evidence, select])
  if (!part) return null
  return <Dialog.Popup className={`${modal.dialog} halv-flange-workspace`}>
    <header className={modal.header} data-select-portal="">
      <Dialog.Close render={<Button size="sm" />}>返回气泡</Dialog.Close>
      <Dialog.Title className={modal.title}>{part.title}</Dialog.Title>
      <Dialog.Description className={fields.hint}>第 {sheet.page} 页</Dialog.Description>
      <MissingQuantity part={part} />
      <div className="halv-restore-toolbar">
        <Button size="sm" disabled={index === 0} onClick={previous}>上一项</Button>
        <PartPicker part={part} />
        <Button size="sm" disabled={index === evidence.partRows.length - 1} onClick={next}>下一项</Button>
      </div>
    </header>
    <PartCanvas sheet={sheet} part={part} />
    <footer className="halv-flange-footer">
      <div className={`${modal.header} halv-restore-toolbar`}>
        <PartTargets part={part} />
        <PartStatus part={part} />
      </div>
    </footer>
  </Dialog.Popup>
}

/** Assembly evidence is read-only and stays outside the inspection draft and numbering. */
export function SourceAssemblyDialog({ sheet }: { sheet: SourcePage }) {
  const evidence = sheet.partEvidence
  if (!evidence || evidence.page !== sheet.page) return null
  return <Dialog.Root>
    <Dialog.Trigger render={<Button size="sm" variant="outline" />}>装配明细 · {evidence.partRows.length} 项</Dialog.Trigger>
    <Dialog.Portal><AssemblyReview sheet={sheet} evidence={evidence} /></Dialog.Portal>
  </Dialog.Root>
}
