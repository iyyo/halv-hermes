import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ZoomControls } from '@deepseek-ai/dsh-client-ui-primitives/src/client/ZoomControls.tsx'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { IconChevronLeftOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { InspectionItem, InspectionPosition, InspectionSheet } from '../cad-inspection-contract.ts'
import { stemModel, type StemRecipe } from '../cad-stem-model.ts'
import type { LocalCadApi, LocalCadResult } from './cad-attachments.ts'
import { InspectionFields } from './cad-inspection-fields.tsx'
import { useInspection } from './cad-inspection-panel.tsx'
import { StemInspectionView } from './cad-stem-inspection-view.tsx'
import { frameSelection, keepVisible, zoomLabels } from './cad-drawing-zoom.ts'
import './cad-flange-workspace.css'

type Props = {
  api: LocalCadApi
  sessionId: string
  jobId: string
  stem: NonNullable<LocalCadResult['stem']>
  onOpenChange?: (open: boolean) => void
}

function StemTargets({ api, sessionId, recipe, sheet, reveal }: Pick<Props, 'api' | 'sessionId'> & {
  recipe: StemRecipe
  sheet: InspectionSheet
  reveal: () => void
}) {
  const [selected, setSelected] = useState<string>()
  const [zoom, setZoom] = useState(1)
  const fit = useCallback(() => { setZoom(1) }, [])
  const scroller = useRef<HTMLDivElement>(null)
  const [pointId, setPointId] = useState<string>()
  const { segments } = useMemo(() => stemModel(recipe), [recipe])
  const items = sheet.characteristics
  const item = items.find(row => row.id === selected) ?? items.find(row => row.designation && row.featureId.startsWith('segment-'))
    ?? items[0]
  const position = item?.positions.find(row => row.id === pointId) ?? item?.positions[0]
  const choose = useCallback((id: string) => {
    setSelected(id)
    setPointId(undefined)
  }, [])
  const onAdvance = useCallback((row: InspectionItem, point: InspectionPosition) => {
    setSelected(row.id)
    setPointId(point.id)
  }, [])
  const chooseSegment = useCallback((index: number) => {
    const segment = segments[index]
    if (!segment) return
    const diameter = items.find(row => row.dimensionId === segment.id + '-diameter')
    if (diameter) {
      choose(diameter.id)
      reveal()
    }
  }, [segments, items, choose, reveal])
  useLayoutEffect(() => {
    const viewport = scroller.current
    if (!viewport || zoom <= 1) return
    const locate = () => {
      const mark = viewport.querySelector('[data-inspection-focus]') ?? viewport.querySelector('[data-dimension-id]')
      if (mark) frameSelection(viewport, mark, false)
    }
    locate()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(locate)
    observer.observe(viewport)
    return () => { observer.disconnect() }
  }, [item, position, zoom])
  if (!item) return null
  return <>
    <div className="halv-flange-stage">
      <div className="halv-flange-views" data-section="true">
        <div ref={scroller} className="halv-flange-paper">
          <StemInspectionView recipe={recipe} item={item} position={position} onSegment={chooseSegment} zoom={zoom} />
        </div>
      </div>
      <ZoomControls visible zoom={zoom} labels={zoomLabels} onZoom={setZoom} onActiveChange={keepVisible}
        fit={{ label: '适合窗口', selected: zoom === 1, onSelect: fit }} />
    </div>
    <aside>
      <InspectionFields sheet={sheet} stem={recipe} item={item} position={position} onItem={choose} onPosition={setPointId}
        measurement={{ api, sessionId, onAdvance }} />
    </aside>
  </>
}

function StemWorkspace({ api, sessionId, jobId, stem }: Props) {
  const { sheet, notice } = useInspection({ api, sessionId, jobId, drawingId: stem.drawingId, part: 'stem' })
  const [details, setDetails] = useState(false)
  const reveal = useCallback(() => { setDetails(true) }, [])
  const toggle = useCallback(() => { setDetails(value => !value) }, [])
  return <Dialog.Popup className={`${modal.dialog} halv-flange-workspace`} data-details={details} data-selecting="false" data-select-portal="">
    <header className={modal.header}>
      <Dialog.Close render={<Button size="sm" icon={<IconChevronLeftOutlineRegular size={16} />} />}>返回图纸</Dialog.Close>
      <Dialog.Title className={modal.title}>阀杆检验特性</Dialog.Title>
      <Dialog.Description className={fields.hint}>待工程复核</Dialog.Description>
      {sheet && <span className="halv-flange-toggle">
        <Button size="sm" variant="outline" aria-expanded={details} onClick={toggle}>
          {details ? '收起详情' : '特征详情'}
        </Button>
      </span>}
    </header>
    {sheet ? <StemTargets api={api} sessionId={sessionId} recipe={stem.recipe} sheet={sheet} reveal={reveal} /> :
      <div className="halv-flange-footer halv-flange-paper">
        <div className="halv-flange-sheet">{notice}</div>
      </div>}
  </Dialog.Popup>
}

/** Inspect a single saved stem version without modifying its measurements or parameters. */
export function StemInspection({ onOpenChange, ...props }: Props) {
  return <Dialog.Root onOpenChange={onOpenChange}>
    <Dialog.Trigger render={<Button size="sm" variant="outline" />}>检验特性</Dialog.Trigger>
    <Dialog.Portal>
      <StemWorkspace key={props.jobId} {...props} />
    </Dialog.Portal>
  </Dialog.Root>
}
