import { useState } from 'react'
import {
  Calendar, CalendarButton, CalendarCell, CalendarGrid, CalendarHeading, CalendarLocale,
  DesktopDatePicker, IconCheckOutlineMedium, IconChevronDownOutlineRegular,
  IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, parseCalendarDate,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { type HistoryRead, type MonthlyUsage, useHistory } from './cad-account-history.ts'
import css from './CadUsageDate.module.css'

interface UsageDateProps {
  date: string | undefined
  today: string
  read: HistoryRead | undefined
  revision: number
  onChange(date: string): void
}

/**
 * Pick a Beijing calendar day and load markers only for the month being viewed.
 * @param props - selected day (absent for all dates), account day and history access.
 * @returns A single-date picker shared by activity and points.
 */
export function CadUsageDate({ date, today, read, revision, onChange }: UsageDateProps) {
  const [month, setMonth] = useState<string>()
  const history = useHistory<MonthlyUsage>(read, month ? { view: 'month', month } : undefined, revision)
  const days = new Map(history.value?.days.map(day => [day.date, day]))
  const latest = parseCalendarDate(today)
  const label = date ?? '选择日期'

  return <CalendarLocale locale="zh-CN">
    <DesktopDatePicker.Root aria-label="选择日期" value={date ? parseCalendarDate(date) : null}
      placeholderValue={latest} maxValue={latest} firstDayOfWeek="mon"
      onOpenChange={open => setMonth(open ? (date ?? today).slice(0, 7) : undefined)}
      onChange={next => { if (next) onChange(next.toString()) }}>
      <DesktopDatePicker.Group>
        <CalendarButton aria-label={label} className={css.trigger ?? ''}>
          {label}<IconChevronDownOutlineRegular size={14} />
        </CalendarButton>
      </DesktopDatePicker.Group>
      <DesktopDatePicker.Popover placement="bottom end" offset={6} className={css.popup ?? ''}>
        <DesktopDatePicker.Dialog className={css.dialog ?? ''}>
          <Calendar aria-label="用量日期" onFocusChange={next => setMonth(next.toString().slice(0, 7))}>
            <header className={css.header}>
              <CalendarHeading className={css.heading ?? ''} />
              <CalendarButton slot="previous" aria-label="上个月" className={css.nav ?? ''}>
                <IconChevronLeftOutlineRegular size={16} />
              </CalendarButton>
              <CalendarButton slot="next" aria-label="下个月" className={css.nav ?? ''}>
                <IconChevronRightOutlineRegular size={16} />
              </CalendarButton>
            </header>
            <CalendarGrid weekdayStyle="narrow" className={css.grid ?? ''}>
              {day => {
                const usage = days.get(day.toString())
                const active = usage && usage.chat + usage.skill + usage.drawing > 0
                return <CalendarCell date={day} className={css.day ?? ''}>
                  {({ formattedDate }) => <>
                    {formattedDate}
                    {(active || usage?.checkedIn) && <span className={css.marks}>
                      {active && <span className={css.dot}><span className={css.srOnly}>有用量</span></span>}
                      {usage?.checkedIn && <span className={css.check}>
                        <IconCheckOutlineMedium size={10} /><span className={css.srOnly}>已签到</span>
                      </span>}
                    </span>}
                  </>}
                </CalendarCell>
              }}
            </CalendarGrid>
          </Calendar>
          <ul className={css.legend}>
            <li><i className={css.dot} />有用量</li>
            <li><i className={css.check}><IconCheckOutlineMedium size={12} /></i>已签到</li>
            <li>北京时间</li>
          </ul>
          {history.error && <p role="status" className={css.notice}>日期标记加载失败。</p>}
          {history.unavailable && <p role="status" className={css.notice}>当前服务不提供日期标记。</p>}
        </DesktopDatePicker.Dialog>
      </DesktopDatePicker.Popover>
    </DesktopDatePicker.Root>
  </CalendarLocale>
}
