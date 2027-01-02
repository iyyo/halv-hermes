/** File operations on one drawing revision. */
import { useCallback, useRef, useState, type ComponentProps } from 'react'
import { createPortal } from 'react-dom'
import { Menu } from '@animate-ui/react/primitives/base-ui/menu'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DesktopSettingsButton } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import menu from '@deepseek-ai/dsh-client-ui-primitives/src/client/Menu.module.css'
import modal from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.module.css'
import confirmation from '@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.module.css'
import {
  IconChevronUpOutlineRegular,
  IconChevronDownOutlineRegular, IconDownloadOutlineRegular, IconEyeOutlineRegular, IconFolderOpenOutlineRegular, IconRefreshOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import type { LocalCadApi, LocalCadResult } from './cad-attachments.ts'
import { CadAuditDialog } from './cad-audit-dialog.tsx'
import { photoCopy } from './cad-source-balloon-delivery.ts'
import { SourceBalloonWorkspace } from './cad-source-balloon-workspace.tsx'
import { useCadWorkbench } from './cad-workbench.tsx'

export function AttachmentNavigation({ index, count, step }: { index: number; count: number; step: (delta: number) => void }) {
  const previous = useCallback(() => { step(-1) }, [step])
  const next = useCallback(() => { step(1) }, [step])
  return <>
    <Button size="sm" disabled={index === 0} onClick={previous} aria-label="上一个附件" title="上一个附件">
      <IconChevronUpOutlineRegular size={16} />
    </Button>
    <span className={fields.hint} aria-live="polite">{index + 1} / {count}</span>
    <Button size="sm" disabled={index === count - 1} onClick={next} aria-label="下一个附件" title="下一个附件">
      <IconChevronDownOutlineRegular size={16} />
    </Button>
  </>
}

type SourceProps = ComponentProps<typeof SourceBalloonWorkspace> & {
  host: HTMLElement | undefined
  photoPreview: boolean
  label: string | undefined
}

/**
 * @param props Original files and preview status for this conversation.
 * @returns Photo actions in the composer or source controls in the open workbench.
 */
export function SourceActions({ host, photoPreview, label, ...source }: SourceProps) {
  const layout = useCadWorkbench()
  const single = layout?.active === false
  const copy = photoPreview ? photoCopy() : undefined
  const showDock = single && Boolean(source.upload || source.choices.length || copy)
  const hint = copy && <>
    <span className={fields.hint} role="status">{copy.previewOnly}</span>
    {layout && <DesktopSettingsButton onClick={layout.attachDrawing}>{copy.attach}</DesktopSettingsButton>}
  </>
  return <>
    {!single && <>{hint}<SourceBalloonWorkspace {...source} /></>}
    {layout && host && createPortal(
      <div className="halv-cad-dock" hidden={!showDock}>
        <div className="halv-cad-result halv-cad-workbench-result" data-halv-drawing-result={showDock || undefined}>
          {single && (source.upload || copy) && <div className="halv-cad-result-meta">
            <strong className={fields.label} title={label}>{label}</strong>
          </div>}
          {single && hint}
          {/* An incoming drawing job must not discard an open photo draft. */}
          <SourceBalloonWorkspace api={source.api} sessionId={source.sessionId}
            upload={single ? source.upload : undefined} choices={single ? source.choices : []} />
        </div>
      </div>, host.querySelector('[data-composer-seat]') ?? host)}
  </>
}

function BalloonRequirements() {
  const layout = useCadWorkbench()
  return <Dialog.Root>
    <Dialog.Trigger render={<Button size="sm" variant="outline" />}>气泡图 · 待补特性</Dialog.Trigger>
    <Dialog.Portal container={document.body} className={modal.root}>
      <Dialog.Backdrop forceRender className={modal.mask} />
      <Dialog.Popup className={`${modal.dialog} ${confirmation.confirmation}`}>
        <div className={modal.content}>
          <div className={modal.header}>
            <Dialog.Title className={modal.title}>生成气泡图前需核对检验特性</Dialog.Title>
          </div>
          <Dialog.Description className={modal.description}>
            这版图纸缺少可标泡的检验特性。请添加同版 DWG 或 DXF 原图和配套 PDF，发送「核对这两份图纸的图号、版次和尺寸」。
          </Dialog.Description>
          <p className={modal.description}>识别到跨视图候选后，核对源圆和尺寸，在「外图检验特性」中加入检验表，即可预览气泡图。</p>
          <p className={modal.description}>{photoCopy().entry}</p>
        </div>
        <div className={modal.footer}>
          <Dialog.Close render={<Button size="sm" />}>返回图纸</Dialog.Close>
          {layout && <Dialog.Close render={<Button size="sm" variant="primary" />} onClick={layout.attachDrawing}>
            添加原图
          </Dialog.Close>}
        </div>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}

/**
 * @param props Current revision and its session-owned PDF retry state.
 * @returns Download and preview controls that remain independent of PDF generation.
 */
export function DrawingActions({ api, sessionId, drawing, preview, retryPdf, retrying, retryError, compact = false, hasSourceAction }: {
  api: LocalCadApi
  sessionId: string
  drawing: LocalCadResult
  retryPdf: () => void
  retrying: boolean
  retryError: string | undefined
  preview?: (() => void) | undefined
  compact?: boolean
  hasSourceAction?: boolean
}) {
  const { jobId, hasPdf } = drawing
  const hasFeatures = Boolean(drawing.stem || drawing.flange)
  const canRetry = !hasPdf && drawing.canRetryPdf === true
  const [pending, setPending] = useState<string>()
  const [error, setError] = useState<string>()
  const busy = useRef(false)
  const actions = useRef<HTMLDivElement>(null)
  const run = useCallback(async (format: 'folder' | 'dwg' | 'pdf' | 'preview' | 'features') => {
    if (busy.current) return
    busy.current = true
    setPending(format)
    setError(undefined)
    try {
      if (format === 'preview') {
        const path = await api.cadDrawing({ action: 'local-open', sessionId, jobId, format: 'pdf' })
        if (!actions.current) return
        if (typeof path !== 'string' || !/\.pdf$/iu.test(path)) throw new Error('PDF 文件不可用')
        const event = new CustomEvent('halv-cad-preview-pdf', {
          bubbles: true, cancelable: true, detail: { sessionId, path },
        })
        if (actions.current.dispatchEvent(event)) setError('预览面板暂不可用，请稍后重试。')
        return
      }
      const action = format === 'folder' ? 'local-open' : 'local-download'
      await api.cadDrawing({ action, sessionId, jobId, format })
    } catch {
      if (format === 'preview') setError('无法预览 PDF，请检查文件是否已移动或损坏。')
      else if (format === 'folder') setError('无法定位图纸，请检查文件是否已移动。')
      else if (format === 'features') setError('特性清单下载失败，请核对图纸版本和清单文件。')
      else setError(`${format.toUpperCase()} 下载失败，请检查原文件和下载目录。`)
    } finally {
      busy.current = false
      setPending(undefined)
    }
  }, [api, sessionId, jobId])
  const previewPdf = useCallback(() => { void run('preview') }, [run])
  const downloadPdf = useCallback(() => { void run('pdf') }, [run])
  const downloadDwg = useCallback(() => { void run('dwg') }, [run])
  const downloadFeatures = useCallback(() => { void run('features') }, [run])
  const openFolder = useCallback(() => { void run('folder') }, [run])
  return <>
    <div className="halv-cad-result-actions" ref={actions}>
      {!hasFeatures && !hasSourceAction && <BalloonRequirements />}
      {canRetry && <DesktopSettingsButton disabled={retrying} onClick={retryPdf}>
        {retrying ? <StateDot state="ongoing" size={16} /> : <IconRefreshOutlineRegular size={16} />}
        <span aria-live="polite" aria-atomic="true">{retrying ? '正在生成 PDF' : '重试 PDF'}</span>
      </DesktopSettingsButton>}
      {hasPdf && <>
        <DesktopSettingsButton disabled={!!pending} onClick={preview ?? previewPdf}>
          <IconEyeOutlineRegular size={16} />
          {pending === 'preview' ? '正在打开' : '预览 PDF'}
        </DesktopSettingsButton>
        {!compact && <DesktopSettingsButton disabled={!!pending} onClick={downloadPdf}>
          <IconDownloadOutlineRegular size={16} />
          {pending === 'pdf' ? '正在下载 PDF' : '下载 PDF'}
        </DesktopSettingsButton>}
      </>}
      {compact ? <Menu.Root>
        <Menu.Trigger render={<Button size="sm" variant="primary" />} disabled={!!pending}>
          <IconDownloadOutlineRegular size={16} />
          {pending ? '处理中' : '下载图纸'}
          <IconChevronDownOutlineRegular size={14} />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner className="halv-drawing-download-menu" sideOffset={4} align="end">
            <Menu.Popup>
              <Menu.Item className={menu.item} onClick={downloadDwg}>下载 DWG 源文件</Menu.Item>
              {hasPdf && <Menu.Item className={menu.item} onClick={downloadPdf}>下载 PDF</Menu.Item>}
              {hasFeatures && <Menu.Item className={menu.item} onClick={downloadFeatures}>下载特性清单</Menu.Item>}
              <Menu.Item className={menu.item} onClick={openFolder}>打开所在文件夹</Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root> : <DesktopSettingsButton disabled={!!pending} onClick={downloadDwg}>
        <IconDownloadOutlineRegular size={16} />
        {pending === 'dwg' ? '正在下载 DWG' : '下载 DWG 源文件'}
      </DesktopSettingsButton>}
      {hasFeatures && drawing.hasAudit === true &&
        <CadAuditDialog key={sessionId + '/' + jobId} api={api} sessionId={sessionId} jobId={jobId} />}
      {!compact && hasFeatures && <DesktopSettingsButton disabled={!!pending} onClick={downloadFeatures}>
        <IconDownloadOutlineRegular size={16} />
        {pending === 'features' ? '正在下载清单' : '下载特性清单'}
      </DesktopSettingsButton>}
      {!compact && <DesktopSettingsButton disabled={!!pending} onClick={openFolder}>
        <IconFolderOpenOutlineRegular size={16} />
        {pending === 'folder' ? '正在定位' : '打开所在文件夹'}
      </DesktopSettingsButton>}
    </div>
    {canRetry && retryError && <p className={fields.invalid} role="alert">{retryError}</p>}
    {error && <p className={fields.invalid} role="alert">{error}</p>}
  </>
}
