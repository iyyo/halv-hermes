import { useCallback, useMemo, useState, type ComponentProps } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tag.tsx'
import { ZoomControls } from '@deepseek-ai/dsh-client-ui-primitives/src/client/ZoomControls.tsx'
import { IconChevronLeftOutlineRegular, IconCompareSplitOutlineRegular, IconDownloadOutlineRegular,
  IconEyeOutlineRegular, IconEditOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import { DesktopSettingsSelect } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { keepVisible as keepZoomVisible, zoomLabels } from './cad-drawing-zoom.ts'
import { FlangeChanges, FlangeSketch } from './cad-flange-sketch.tsx'
import { FlangeDownloads, useFlangeDownloads } from './cad-flange-downloads.tsx'
import { FlangeHoleList } from './cad-flange-hole-list.tsx'
import type { HoleDiff } from './cad-flange-hole-diff.ts'
import { FlangeParameters } from './cad-flange-parameters.tsx'
import { flangeSectionViews } from './cad-flange-section-preview.tsx'
import { useFlangeInspection, useFlangeVersions, type TicketLocation } from './cad-flange-versions.ts'
import { FlangeEdit, useFlangeEdits } from './cad-flange-edit.tsx'
import { FlangeFeedback } from './cad-flange-feedback.tsx'
import { FlangeHistory } from './cad-flange-history.tsx'
import { InspectionPanel } from './cad-inspection-panel.tsx'
import { CadInspectionBrand } from './cad-inspection-brand.tsx'
import { FlangeRating, useFlangeRating } from './cad-flange-rating.tsx'
import { FlangeRegion, FlangeRegionBar } from './cad-flange-region.tsx'
import { flangeRegionCopy } from './cad-flange-region-copy.ts'
import { useFlangeRegion } from './cad-flange-region-state.ts'
import type { LocalCadApi, LocalCadResult } from './cad-local-progress.tsx'
import './cad-flange-workspace.css'

type Props = { api: LocalCadApi; sessionId: string; initial: LocalCadResult; versions: LocalCadResult[]; status?: string | undefined }

/** Display confirmed parameters alongside the selected revision's file actions. */
export function FlangeWorkspace({ api, sessionId, initial, versions, status }: Props) {
  const { current, parent, related, choices, recipe, holes, matchedBefore, selected, afterId, beforeId, pair, previous,
    rows, shown, earlier, changed, changesOnly, selectedRow, chooseRow, toggleChanges,
    matchedAfter, added, removed, toggleCompare, selectVersion, setSelectedHole, compareRepair } = useFlangeVersions(initial, versions)
  const [details, setDetails] = useState(false)
  const edits = useFlangeEdits()
  const { inspected, inspectionId, setInspectionId, setFeature, selectPattern } = useFlangeInspection(current)
  const [zoom, setZoom] = useState(1)
  const downloads = useFlangeDownloads(api, sessionId, current.jobId)
  const version = related.indexOf(current) + 1
  const region = useFlangeRegion({ jobId: current.jobId, featureId: selected.id, version, hole: selected.number, label: selected.label },
    sessionId, current.draftOwner)
  const rating = useFlangeRating(api, sessionId, current.jobId)
  const selecting = Boolean(region.selection)
  const original = pair && !selecting ? parent : undefined
  const flatness = inspected === 'flatness'
  const holeSelected = Boolean(afterId) && !flatness
  const groupId = (selectedRow?.before ?? selected).group?.id
  const sections = useMemo(() => flangeSectionViews(recipe, original?.flange.recipe, groupId), [recipe, original, groupId])
  const { dismiss, locate, cancel } = region
  const chooseHole = useCallback((id: string) => {
    dismiss()
    selectPattern(holes.find(hole => hole.id === id)?.group?.id)
    const row = rows.find(item => item.after?.id === id)
    if (row) {
      if (changesOnly && row.kind === 'kept') toggleChanges()
      chooseRow(row)
    } else setSelectedHole(id)
    setDetails(true)
  }, [holes, rows, chooseRow, changesOnly, toggleChanges, setSelectedHole, selectPattern, dismiss])
  const locateChange = useCallback((row?: HoleDiff) => {
    dismiss()
    const target = row ?? (selectedRow?.kind !== 'kept' ? selectedRow : undefined)
    if (target?.after && inspected === 'position') selectPattern(target.after.group?.id)
    else {
      setInspectionId(undefined)
      setFeature(undefined)
    }
    if (row) chooseRow(row)
    else toggleChanges()
    setZoom(1)
    setDetails(true)
  }, [dismiss, chooseRow, toggleChanges, inspected, selectedRow, selectPattern, setInspectionId, setFeature])
  const filterChanges = useCallback(() => { locateChange() }, [locateChange])
  const chooseOriginal = useCallback((id: string) => {
    const row = rows.find(item => item.before?.id === id)
    if (row?.after) chooseHole(row.after.id)
    else if (row) locateChange(row)
  }, [rows, chooseHole, locateChange])
  const locateTicket = useCallback((ticket: TicketLocation, repairId?: string) => {
    const { drawingId, featureId, region: box } = ticket
    if (repairId) {
      dismiss()
      compareRepair(ticket, repairId)
    } else if (featureId) {
      selectVersion(drawingId)
      setSelectedHole(featureId, drawingId)
      locate(featureId, box ?? undefined, drawingId)
    }
    setInspectionId(undefined)
    setZoom(1)
    setDetails(false)
  }, [compareRepair, dismiss, locate, selectVersion, setSelectedHole, setInspectionId])
  const blocked = downloads.downloading || Boolean(status)
  const replies = useState<Record<string, string>>({})
  const history = { choices, blocked, locateTicket, replies }
  const toggleDetails = useCallback(() => { setDetails(value => !value) }, [])
  const fit = useCallback(() => { setZoom(1) }, [])
  const onOpenChange = useCallback<NonNullable<ComponentProps<typeof Dialog.Root>['onOpenChange']>>((open, event) => {
    if (open) return
    if (selecting && event.reason === 'escape-key') {
      event.cancel()
      cancel()
    } else {
      setFeature(undefined)
      dismiss()
    }
  }, [selecting, cancel, dismiss, setFeature])
  return <Dialog.Root onOpenChange={onOpenChange}>
    {!status && <Dialog.Trigger render={<Button size="sm" variant="outline"
      icon={<IconEyeOutlineRegular size={16} />} />}>查看图纸</Dialog.Trigger>}
    <Dialog.Portal>
      <Dialog.Popup className={`${modal.dialog} halv-flange-workspace`} data-details={details} data-selecting={selecting} data-select-portal="">
        <header className={modal.header}>
          <CadInspectionBrand />
          <Dialog.Close render={<Button size="sm" icon={<IconChevronLeftOutlineRegular size={16} />} />}>返回会话</Dialog.Close>
          <Dialog.Title className={modal.title}>
            {recipe.kind === 'blind' ? '盲法兰端视图' : '法兰端视图'}{recipe.thickness ? '与 A-A 全剖' : ''}
          </Dialog.Title>
          {status && <span className={fields.head} role="status" aria-atomic="true">
            <StateDot state="ongoing" size={16} />{status}
          </span>}
          <FlangeRegionBar selection={region.selection} undo={region.undo} confirm={region.confirm} cancel={region.cancel} />
          {!selecting && <span className="halv-flange-toggle">
            <Button size="sm" variant="outline" aria-expanded={details} onClick={toggleDetails}>
              {details ? '收起详情' : '特征详情'}
            </Button>
          </span>}
          {!selecting && related.length > 1 && <DesktopSettingsSelect label="图纸版本" disabled={blocked}
            value={current.jobId} choices={choices} onChange={selectVersion} />}
          {!selecting && <div className={fields.head}>
            {parent && <Button size="sm" variant={pair ? 'outline' : 'ghost'}
              icon={<IconCompareSplitOutlineRegular size={16} />} aria-pressed={Boolean(pair)} onClick={toggleCompare}>
              {pair ? '退出对比' : '对比原版'}
            </Button>}
            {holeSelected && !region.draft?.ticket && <Button size="sm" disabled={region.draft?.sending}
              icon={<IconEditOutlineRegular size={16} />} onClick={region.select}>{flangeRegionCopy().start}</Button>}
            <Button size="sm" variant="primary" icon={<IconDownloadOutlineRegular size={16} />}
              disabled={downloads.downloading} onClick={downloads.downloadDwg}>
              {downloads.downloadFormat === 'dwg' ? '正在下载' : '下载 DWG'}
            </Button>
          </div>}
        </header>
        <div className="halv-flange-stage">
          <div className="halv-flange-views" data-compare={Boolean(original)} data-section={sections.current.height > 0}>
            {original?.flange && <FlangeSketch original recipe={original.flange.recipe} holes={earlier} selected={flatness ? '' : beforeId}
              feature={inspected ? undefined : changed}
              zoom={zoom} sectionView={sections.previous} onSelect={chooseOriginal} compareTo={matchedBefore} title={<>
                <span className={fields.label}>第 {related.indexOf(original) + 1} 版 · {previous.length} 孔</span>
                <FlangeHistory key={original.jobId} original api={api} sessionId={sessionId} jobId={original.jobId}
                  holes={previous} version={related.indexOf(original) + 1} workspace={history} />
              </>}>
              <FlangeRegion selection={undefined} marker={flatness ? undefined : pair?.region} draw={region.draw} />
            </FlangeSketch>}
            <FlangeSketch recipe={recipe} holes={selecting ? holes : shown} selected={flatness ? '' : afterId} selecting={selecting}
              feature={selecting ? undefined : inspected ?? changed}
              zoom={zoom} sectionView={sections.current} onSelect={chooseHole} compareTo={original ? matchedAfter : undefined}
              title={original && <span className={fields.label}>第 {version} 版 · {holes.length} 孔</span>}>
              <FlangeRegion selection={region.selection} marker={flatness ? undefined : region.marker} draw={region.draw} />
            </FlangeSketch>
          </div>
          <ZoomControls visible zoom={zoom} labels={zoomLabels} onZoom={setZoom} onActiveChange={keepZoomVisible}
            fit={{ label: '适合窗口', selected: zoom === 1, onSelect: fit }} />
        </div>
        <aside inert={selecting}>
          {original && <>
            <FlangeChanges before={original.flange.recipe} after={recipe} added={added} removed={removed} />
            <FlangeHoleList rows={rows} selected={flatness ? undefined : selectedRow} changesOnly={changesOnly}
              onToggle={filterChanges} onLocate={locateChange} />
          </>}
          {afterId && <FlangeEdit api={api} sessionId={sessionId} jobId={current.jobId} edits={edits} initialGroupId={selected.group?.id}
            recipe={recipe} drawing={Boolean(status)} editFlatness={flatness} editPosition={inspected === 'position'}
            heading={<div className={fields.labelGroup}>
              <h3 className={modal.title} aria-live="polite">
                {flatness ? '法兰基体' : `${selected.label} / ${(selected.group ?? recipe).holeCount}`}</h3>
              <Dialog.Description className={fields.hint}><Tag tone="quiet">待工程复核</Tag></Dialog.Description>
            </div>}>
            <InspectionPanel key={sessionId} api={api} sessionId={sessionId} jobId={current.jobId} drawingId={current.flange.drawingId}
              selected={inspectionId} onItem={setInspectionId}
              part="flange" holeId={selected.id} onHole={chooseHole} onFeature={setFeature}>
              <FlangeParameters recipe={recipe} center={selected.center} group={selected.group} />
            </InspectionPanel>
          </FlangeEdit>}
          <div className={fields.head}>
            {holeSelected && <FlangeFeedback api={api} sessionId={sessionId} region={region} ratingBusy={rating.status?.pending === 'change'}
              onIssueSubmitted={rating.issueSubmitted} />}
            <FlangeHistory key={'history-' + current.jobId} api={api} sessionId={sessionId} jobId={current.jobId}
              holes={holes} version={version} workspace={history} />
          </div>
          <FlangeDownloads downloads={downloads} current={current} />
        </aside>
        <footer className="halv-flange-footer" hidden={selecting}>
          {afterId && <FlangeRating rating={rating} region={region} holeSelected={holeSelected} />}
        </footer>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
