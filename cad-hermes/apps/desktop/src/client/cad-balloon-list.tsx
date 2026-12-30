/** U08: a shared selection drives the drawing, inspection list and measurement entry. */
import { memo, useCallback, useEffect, useMemo, useRef, type MouseEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import { DesktopSettingsSelect, DesktopSettingsToggle } from '@deepseek-ai/dsh-client-ui-primitives/src/client/DesktopSettingsControls.tsx'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tag.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import menu from '@deepseek-ai/dsh-client-ui-primitives/src/client/Menu.module.css'
import detail from '@deepseek-ai/dsh-client-ui-primitives/src/client/DetailDocument.module.css'
import type { BalloonCandidate, BalloonPoint } from '../cad-balloon-contract.ts'
import type { MeasurementScope } from '../cad-measurement-contract.ts'
import { BalloonFeedback } from './cad-balloon-feedback.tsx'
import type { BalloonDraft, BalloonSession } from './cad-balloon-draft.ts'
import { useBalloonFilter } from './cad-balloon-filter.ts'
import { MeasurementEntry } from './cad-measurement-entry.tsx'

type Props = BalloonSession & {
  draft: BalloonDraft
  selected: string
  pointId: string | undefined
  onSelect: (key: string, point?: string) => void
  onLocate?: (key: string) => void
  editable: boolean
  dirty: boolean
  onWorkpiece: (scope: MeasurementScope) => void
  onPlace: (key: string, center: BalloonPoint, locked: boolean) => void
}

function label(row: BalloonCandidate) {
  const point = row.positions.length === 1 ? row.positions[0] : undefined
  const number = String(row.number).padStart(2, '0') + '　'
  const name = row.item.name
  if (!point?.holeId) return number + name
  // 先显示孔号，窄窗截断时仍能区分同组各孔，如“G2 锥形沉孔 3 · 大端直径”。
  const feature = point.label.replace(/ \d+$/u, '')
  const dimension = name.startsWith(feature) ? name.slice(feature.length).trim() : name
  return number + point.label + (dimension ? ' · ' + dimension : '')
}

// Candidates already merge repeated views and preserve inherited balloon numbers.
function followingBalloon(rows: BalloonCandidate[], row: BalloonCandidate, pointIndex: number) {
  const point = row.positions[pointIndex + 1]
  if (point) return { key: row.key, item: row.item, position: point, sameRow: true }
  const next = rows.find(candidate => candidate.number > row.number && candidate.positions.length > 0)
  const position = next?.positions[0]
  if (next && position) return { key: next.key, item: next.item, position, sameRow: false }
}

function ChangeTag({ change }: { change: BalloonCandidate['change'] }) {
  if (change === 'new') return <Tag tone="info">新增</Tag>
  if (change === 'recheck') return <Tag tone="warning">待复验</Tag>
  return null
}

function SelectedPoint({ draft, row, rows, api, sessionId, editable, pointId, onSelect, onLocate, onPlace,
  dirty, onWorkpiece }: Props & { row: BalloonCandidate; rows: BalloonCandidate[] }) {
  const setPointId = useCallback((id: string) => { onSelect(row.key, id) }, [row.key, onSelect])
  const pointIndex = Math.max(0, row.positions.findIndex(p => p.id === pointId))
  const point = row.positions[pointIndex]
  const next = useMemo(() => followingBalloon(rows, row, pointIndex), [rows, row, pointIndex])
  const mark = draft.marks.find(m => m.key === row.key)
  const lock = useCallback(() => {
    if (mark?.center) onPlace(mark.key, mark.center, !mark.locked)
  }, [mark, onPlace])
  const advance = useCallback(() => {
    if (next) onSelect(next.key, next.position.id)
  }, [next, onSelect])
  return <div className={fields.field}>
    <div className={fields.head}>
      <span className={fields.label}>{label(row)}</span>
      {!draft.parentUnavailable && <ChangeTag change={row.change} />}
    </div>
    <p className={fields.hint}>{row.item.statement}</p>
    {mark?.issue && <p className={fields.invalid} role="alert">{mark.issue}</p>}
    {editable && row.anchor && !mark?.center &&
      <p className={fields.hint}>点击图内空白处放置气泡，拖动可调整。</p>}
    {row.positions.length > 1 && <div className={fields.head}>
      <span className={fields.label}>实测位置</span>
      <DesktopSettingsSelect label="实测位置" value={point?.id ?? null} onChange={setPointId}
        choices={row.positions.map(p => ({ value: p.id, label: p.label }))} />
    </div>}
    {draft.current && <div className={fields.head}>
      <Button size="sm" variant="outline" disabled={!editable || !mark?.center} onClick={lock}>
        {mark?.locked ? '解除锁定' : '锁定位置'}
      </Button>
      {point && <MeasurementEntry key={draft.current.operation} api={api} sessionId={sessionId} disabled={!editable}
        operation={draft.current.operation} balloonNumber={row.number} onWorkpiece={onWorkpiece}
        sheet={draft.source.sheet} item={row.item} position={point} balloonNext={next} onAdvance={advance} />}
      {draft.current.revision > 0 && <BalloonFeedback api={api} sessionId={sessionId} jobId={draft.current.jobId}
        plan={draft.current} candidate={row} disabled={!editable || dirty} onLocate={onLocate ?? onSelect} />}
    </div>}
  </div>
}

type RowProps = {
  row: BalloonCandidate
  active: boolean
  issue: boolean
  locked: boolean
  showChange: boolean
  onClick: (event: MouseEvent<HTMLButtonElement>) => void
}

const CandidateRow = memo(function CandidateRow({ row, active, issue, locked, showChange, onClick }: RowProps) {
  return <Button data-key={row.key} onClick={onClick} aria-pressed={active}
    className={active ? `${menu.item} ${menu.selectedFill}` : menu.item}>
    <span className={menu.itemLabel}>{label(row)}</span>
    {showChange && <ChangeTag change={row.change} />}
    {issue && <Tag tone="warning">待调整</Tag>}
    {!issue && locked && <Tag tone="neutral">已锁定</Tag>}
  </Button>
})

/** @param props Selection scoped to the visible drawing and operation. */
export function BalloonList(props: Props) {
  const { draft, selected, onSelect } = props
  const list = useRef<HTMLDivElement>(null)
  const { marks, rows, choices, filter, changeFilter } = useBalloonFilter(draft, selected, onSelect)
  const click = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const key = event.currentTarget.dataset['key']
    if (key) onSelect(key)
  }, [onSelect])
  const current = rows.find(row => row.key === selected)
  useEffect(() => {
    const viewport = list.current
    const panel = viewport?.closest('aside')
    const button = viewport?.querySelector('[aria-pressed="true"]')
    if (!viewport || !panel || typeof button?.scrollIntoView !== 'function') return
    const reveal = () => {
      if (!panel.clientHeight) return
      // 窄窗展开时先滚动清单，尽量让工序和当前测点的操作同时可见。
      const clipped = button.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom
      if (clipped > 0) viewport.scrollTop += Math.ceil(clipped)
      button.scrollIntoView({ block: 'nearest' })
    }
    reveal()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(reveal)
    observer.observe(panel)
    return () => { observer.disconnect() }
  }, [selected, filter, rows, choices.length])
  return <>
    {draft.parentUnavailable && <p role="status" className={fields.hint}>上版归档不可用，暂时无法核对改版差异。</p>}
    {current && <SelectedPoint {...props} row={current} rows={rows} />}
    <div className={fields.field}>
      <span className={fields.label}>{draft.itemIds ? '气泡清单' : '检验特性'} · {draft.candidates.length}</span>
      {choices.length > 1 && <DesktopSettingsToggle label="检验特性筛选" choices={choices}
        value={filter} onChange={changeFilter} />}
      {draft.issues.map((issue, index) => <p role="alert" className={fields.invalid} key={index}>{issue}</p>)}
      <div ref={list} className={detail.document}>
        {rows.map((row) => {
          const mark = marks.get(row.key)
          return <CandidateRow key={row.key} row={row} active={selected === row.key} onClick={click}
            issue={Boolean(mark?.issue)} locked={Boolean(mark?.locked)}
            showChange={!draft.parentUnavailable && (selected === row.key || filter !== row.change)} />
        })}
      </div>
    </div>
    {!draft.parentUnavailable && draft.retired.length > 0 && <div className={fields.field}>
      <span className={fields.label}>已停用 · {draft.retired.length}</span>
      <p className={fields.hint}>{draft.retired.map(row => String(row.number).padStart(2, '0')).join('、')}</p>
    </div>}
  </>
}
