import { useCallback, useMemo, useState } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { ZoomControls } from '@deepseek-ai/dsh-client-ui-primitives/src/client/ZoomControls.tsx'
import { IconChevronLeftOutlineRegular, IconEyeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { FlangeRecipe } from '../cad-flange.ts'
import { keepVisible, zoomLabels } from './cad-drawing-zoom.ts'
import { FlangeSketch, holesOf } from './cad-flange-sketch.tsx'
import type { FlangeSectionView } from './cad-flange-section-preview.tsx'

type Props = { recipe: FlangeRecipe; view: FlangeSectionView; groupId: string; zh?: boolean }
const englishZoom = { ...zoomLabels, controls: 'Drawing zoom', out: 'Zoom out', into: 'Zoom in', menu: 'Zoom level' }

function DraftDrawing({ recipe, view, groupId, zh = true }: Props) {
  const [zoom, setZoom] = useState(1)
  const fit = useCallback(() => { setZoom(1) }, [])
  const holes = useMemo(() => holesOf(recipe), [recipe])
  const first = holes.find(hole => (hole.group?.id ?? 'g1') === groupId)
  const group = first?.group ?? recipe
  const direction = group.direction === 'clockwise' ? (zh ? '顺时针' : 'Clockwise') : (zh ? '逆时针' : 'Counterclockwise')
  return <Dialog.Popup className={`${modal.dialog} halv-flange-workspace`}>
    <header className={modal.header}>
      <Dialog.Close render={<Button type="button" size="sm" icon={<IconChevronLeftOutlineRegular size={16} />} />}>
        {zh ? '返回修改' : 'Back to editing'}
      </Dialog.Close>
      <Dialog.Title className={modal.title}>{zh ? '改图预览' : 'Drawing preview'}</Dialog.Title>
      <Dialog.Description className={fields.hint}>
        {groupId.toUpperCase()} · {group.holeCount} {zh ? '孔' : 'holes'} · {zh ? '首孔' : 'First hole'} {group.startAngleDegrees}° · {direction}
      </Dialog.Description>
    </header>
    <div className="halv-flange-stage halv-flange-footer">
      <div className="halv-flange-views" data-section={view.height > 0}>
        <FlangeSketch recipe={recipe} holes={holes} selected={first?.id ?? ''} zoom={zoom} sectionView={view}
          feature={view.position ? 'position' : undefined} />
      </div>
      <ZoomControls visible zoom={zoom} labels={zh ? zoomLabels : englishZoom} onZoom={setZoom} onActiveChange={keepVisible}
        fit={{ label: zh ? '适合窗口' : 'Fit to window', selected: zoom === 1, onSelect: fit }} />
    </div>
  </Dialog.Popup>
}

/** Only the saved drawing owns feedback targets and inspection data. */
export function FlangeDraftPreview({ pending, zh = true, ...props }: Props & { pending: boolean }) {
  return <Dialog.Root>
    <Dialog.Trigger disabled={pending} render={<Button type="button" size="sm" variant="outline"
      icon={<IconEyeOutlineRegular size={16} />} />}>{zh ? '放大预览' : 'Enlarge preview'}</Dialog.Trigger>
    <Dialog.Portal>
      <DraftDrawing {...props} zh={zh} />
    </Dialog.Portal>
  </Dialog.Root>
}
