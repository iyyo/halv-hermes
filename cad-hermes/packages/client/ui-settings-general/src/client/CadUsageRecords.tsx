import { useRef, useState } from 'react'
import {
  DesktopAccordion, DesktopSettingsButton, DesktopSettingsToggle, IconArchiveOutlineRegular,
  IconChevronDownOutlineRegular, IconLinkOutlineRegular, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  type Activity, type ActivityDetail, type ActivityFilter, type ActivityPage, type HistoryRead,
  type Page, type PointsEntry, usageTime, useHistory,
} from './cad-account-history.ts'
import { CadUsageDate } from './CadUsageDate.tsx'
import css from './CadUsageSection.module.css'

const labels = { all: '全部', chat: '聊天', skill: '技能', drawing: '图纸' } as const
const statuses: Record<string, string> = { success: '成功', failed: '失败', error: '失败', cancelled: '已取消', completed: '已完成', aborted: '已中止' }

function HistoryMessage({ error, unavailable, onRetry }: {
  error?: boolean | undefined; unavailable?: boolean | undefined; onRetry(): void
}) {
  if (error) return <div className={css.row}><p role="alert">记录加载失败。</p><DesktopSettingsButton onClick={onRetry}>重试</DesktopSettingsButton></div>
  if (unavailable) return <p className={css.secondary}>当前服务暂不支持用量明细。</p>
  return <p role="status" className={css.secondary}>正在加载…</p>
}

function Pager({ previous, next, onChange }: { previous: boolean; next: string | null; onChange(cursor: string | null): void }) {
  if (!previous && !next) return null
  return <div className={css.pager}>
    <DesktopSettingsButton disabled={!previous} onClick={() => onChange(null)}>上一页</DesktopSettingsButton>
    <DesktopSettingsButton disabled={!next} onClick={() => onChange(next)}>下一页</DesktopSettingsButton>
  </div>
}

function EntryDetails({ item, read, revision }: { item: Activity; read: HistoryRead | undefined; revision: number }) {
  const [retry, setRetry] = useState(0)
  const result = useHistory<ActivityDetail>(read, { view: 'detail', id: item.id, kind: item.kind }, revision + retry)
  const detail = result.value
  if (!detail) return <HistoryMessage {...result} onRetry={() => setRetry(value => value + 1)} />

  if (item.kind === 'chat') return <div className={css.detail}>
    <div className={css.toolbar}>
      {detail.model && <Tag tone="neutral">{detail.model}</Tag>}
      {detail.status && <Tag tone="neutral">{statuses[detail.status] ?? detail.status}</Tag>}
      {detail.durationMs !== undefined && <span className={css.secondary}>{(detail.durationMs / 1000).toFixed(1)} 秒</span>}
    </div>
    <div><strong>提问</strong><p>{detail.question || '暂无提问内容'}</p></div>
    <div><strong>回答</strong><p>{detail.answer || '暂无回答内容'}</p></div>
  </div>
  if (item.kind === 'skill') return <div className={css.detail}>
    <span>{detail.label ?? item.label}　{detail.version && `v${detail.version}`}</span>
    <span className={css.secondary}>此记录仅保存了技能与版本。</span>
  </div>
  return <div className={css.detail}><span>{detail.label ?? item.label}</span>
    {detail.formats && <span className={css.secondary}>归档格式 {detail.formats}</span>}
    <time dateTime={item.occurredAt}>{usageTime(item.occurredAt)}</time>
  </div>
}

export function CadActivity({ today, read, revision }: { today: string; read: HistoryRead | undefined; revision: number }) {
  const [selectedDate, setSelectedDate] = useState<string>()
  const [kind, setKind] = useState<ActivityFilter>('all')
  const [cursors, setCursors] = useState<string[]>([])
  const [expanded, setExpanded] = useState<string[]>([])
  const list = useRef<HTMLDivElement>(null)
  const [retry, setRetry] = useState(0)
  const date = selectedDate ?? today
  const cursor = cursors.at(-1)
  const result = useHistory<ActivityPage>(read, { view: 'events', date, kind, ...(cursor ? { cursor } : {}) }, revision + retry, date)
  const counts = (result.value ?? result.previousValue)?.counts
  function selectDate(next: string) { setCursors([]); setExpanded([]); setSelectedDate(next === today ? undefined : next) }
  const totals = counts && { ...counts, all: counts.chat + counts.skill + counts.drawing }
  const choices = (Object.keys(labels) as ActivityFilter[]).map(value => ({
    value,
    label: <>
      {labels[value]}{' '}
      {totals && <Tag className={css.filterCount} tone={value === kind ? 'info' : 'neutral'}>{totals[value]}</Tag>}
    </>,
  }))
  return <div className={css.group}>
    <div className={`${css.row} ${css.filters}`}>
      <DesktopSettingsToggle label="用量类型" value={kind} choices={choices} onChange={next => {
        setKind(next); setCursors([]); setExpanded([])
      }} />
      <div className={css.dateActions}>
        {date !== today && <DesktopSettingsButton onClick={() => selectDate(today)}>今天</DesktopSettingsButton>}
        <CadUsageDate date={date} today={today} read={read} revision={revision} onChange={selectDate} />
      </div>
    </div>
    {!result.value ? <HistoryMessage {...result} onRetry={() => setRetry(value => value + 1)} /> : <>
      {!result.value.items.length && <div className={css.emptyHistory}>
        <span aria-hidden="true"><IconArchiveOutlineRegular size={20} /></span>
        <p className={css.secondary}>{kind === 'all' ? '当天暂无用量。' : `当天暂无${labels[kind]}记录。`}</p>
      </div>}
      <DesktopAccordion.Root<string> ref={list} value={expanded} className={css.recordList} onValueChange={next => {
        if (next.length && list.current) {
          list.current.style.setProperty('--previous-list-height', `${list.current.offsetHeight}px`)
        }
        setExpanded(next)
      }}>
        {result.value.items.map(item => {
          const id = `${item.kind}:${item.id}`
          return <DesktopAccordion.Item key={id} value={id}>
            <DesktopAccordion.Header className={css.recordHeading}>
              <DesktopAccordion.Trigger className={css.recordTrigger}>
                <Tag tone={item.kind === 'drawing' ? 'info' : 'neutral'}>{labels[item.kind]}</Tag>
                <span className={css.recordTitle}>{item.label.trim() || '无摘要'}</span>
                <time dateTime={item.occurredAt}>{usageTime(item.occurredAt).slice(11)}</time>
                <span className={css.chevron} aria-hidden="true"><IconChevronDownOutlineRegular size={14} /></span>
              </DesktopAccordion.Trigger>
            </DesktopAccordion.Header>
            <DesktopAccordion.Panel className={css.recordPanel} transition={{ duration: 0 }}>
              {expanded.includes(id) && <EntryDetails item={item} read={read} revision={revision} />}
            </DesktopAccordion.Panel>
          </DesktopAccordion.Item>
        })}
      </DesktopAccordion.Root>
      <Pager previous={!!cursor} next={result.value.nextCursor} onChange={next => {
        setExpanded([]); setCursors(previous => next ? [...previous, next] : previous.slice(0, -1))
      }} />
    </>}
  </div>
}

export function CadPoints({ today, read, revision, recent }: {
  today: string; read: HistoryRead | undefined; revision: number; recent: readonly PointsEntry[]
}) {
  const [date, setDate] = useState<string>()
  const [cursors, setCursors] = useState<string[]>([])
  const [retry, setRetry] = useState(0)
  const cursor = cursors.at(-1)
  const result = useHistory<Page<PointsEntry>>(read, { view: 'points', ...(date ? { date } : {}), ...(cursor ? { cursor } : {}) }, revision + retry)
  const entries = result.value?.items ?? (result.unavailable && !date ? recent : undefined)
  return <div className={css.group}>
    <div className={css.row}>
      <p className={css.secondary}>每 7 天为一轮，前 6 天每天 +5，第 7 天 +10。</p>
      <div className={css.dateActions}>
        <DesktopSettingsButton disabled={!date} onClick={() => { setDate(undefined); setCursors([]) }}>全部日期</DesktopSettingsButton>
        <CadUsageDate date={date} today={today} read={read} revision={revision}
          onChange={next => { setDate(next); setCursors([]) }} />
      </div>
    </div>
    {entries === undefined ? <HistoryMessage {...result} onRetry={() => setRetry(value => value + 1)} /> : <>
      {result.unavailable && <p className={css.secondary}>显示最近积分记录。</p>}
      {!entries.length && <div className={css.emptyHistory}>
        <span aria-hidden="true"><IconLinkOutlineRegular size={20} /></span>
        <p className={css.secondary}>暂无积分记录。</p>
      </div>}
      <ul className={css.pointsList}>
        {entries.map(entry => <li className={css.historyRow} key={entry.id}>
          <div><div>{entry.description}</div><time dateTime={entry.occurredAt}>{usageTime(entry.occurredAt)}</time></div>
          <div className={css.pointsAmount}>
            <strong className={entry.delta > 0 ? css.credit : undefined}>{entry.delta > 0 ? '+' : ''}{entry.delta}</strong>
            <span>余额 {entry.balanceAfter}</span>
          </div>
        </li>)}
      </ul>
      <Pager previous={!!cursor} next={result.value?.nextCursor ?? null} onChange={next => {
        setCursors(previous => next ? [...previous, next] : previous.slice(0, -1))
      }} />
    </>}
  </div>
}
