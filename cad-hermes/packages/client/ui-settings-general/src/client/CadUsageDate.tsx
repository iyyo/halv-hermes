import { useState } from 'react'
import {
  Calendar, CalendarButton, CalendarCell, CalendarGrid, CalendarHeading, CalendarLocale,
  DesktopPopover, parseCalendarDate,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { type HistoryRead, type MonthlyUsage, useHistory } from './cad-account-history.ts'
import css from './CadUsageSection.module.css'

export function CadUsageDate({ date, today, read, revision, label = date, onChange }: {
  date: string; today: string; read: HistoryRead | undefined; revision: number; label?: string; onChange(date: string): void
}) {
  const [open, setOpen] = useState(false)
  const [focus, setFocus] = useState(date)
  const [container, setContainer] = useState<HTMLElement | undefined>()
  const month = useHistory<MonthlyUsage>(read, open ? { view: 'month', month: focus.slice(0, 7) } : undefined, revision)
  const dayMap = new Map(month.value?.days.map(day => [day.date, day]))
  return <DesktopPopover.Root open={open} onOpenChange={next => { if (next) setFocus(date); setOpen(next) }}>
    <DesktopPopover.Trigger className={css.button} ref={(node: HTMLElement | null) => {
      if (node) setContainer(node.closest<HTMLElement>('[data-shortcut-modal="settings"]') ?? undefined)
    }}>{label} <span aria-hidden="true">⌄</span></DesktopPopover.Trigger>
    <DesktopPopover.Portal {...(container ? { container } : {})}>
      <DesktopPopover.Positioner sideOffset={6} align="start" className={css.positioner}>
        <DesktopPopover.Popup className={css.calendar} aria-label="选择日期">
          <CalendarLocale locale="zh-CN">
            <Calendar aria-label="用量日期" value={parseCalendarDate(date)} focusedValue={parseCalendarDate(focus)}
              maxValue={parseCalendarDate(today)} onFocusChange={next => setFocus(next.toString())} onChange={next => {
                onChange(next.toString())
                setOpen(false)
              }}>
              <header className={css.row}>
                <CalendarButton slot="previous" aria-label="上个月" className={css.button ?? ''}>‹</CalendarButton>
                <CalendarHeading className={css.heading ?? ''} />
                <CalendarButton slot="next" aria-label="下个月" className={css.button ?? ''}>›</CalendarButton>
              </header>
              <CalendarGrid weekdayStyle="narrow" className={css.calendarGrid ?? ''}>
                {day => {
                  const usage = dayMap.get(day.toString())
                  const active = Boolean(usage && usage.chat + usage.skill + usage.drawing > 0)
                  return <CalendarCell date={day} className={css.calendarDay ?? ''}>
                    {({ formattedDate }) => <>
                      {formattedDate}
                      {active && <span className={css.dayMarker}><span className={css.srOnly}>有用量</span></span>}
                      {usage?.checkedIn && <span className={css.dayCheck}><span className={css.srOnly}>已签到</span></span>}
                    </>}
                  </CalendarCell>
                }}
              </CalendarGrid>
            </Calendar>
          </CalendarLocale>
          <div className={css.calendarLegend}>● 有用量　✓ 已签到　北京时间</div>
          {month.error && <p role="status" className={css.secondary}>日期标记加载失败。</p>}
          {month.unavailable && <p role="status" className={css.secondary}>当前服务不提供日期标记。</p>}
        </DesktopPopover.Popup>
      </DesktopPopover.Positioner>
    </DesktopPopover.Portal>
  </DesktopPopover.Root>
}
