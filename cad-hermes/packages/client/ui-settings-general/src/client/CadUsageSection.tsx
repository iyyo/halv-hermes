import { useEffect, useState } from 'react'
import { Button, DesktopSettingsButton, DesktopTabs, IconRefreshOutlineRegular, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { CadActivity, CadPoints } from './CadUsageRecords.tsx'
import type { HistoryRead } from './cad-account-history.ts'
import css from './CadUsageSection.module.css'

interface Usage {
  checkin: { date: string; checkedIn: boolean; streak: number; balance: number }
  chatTurns: number
  skillInvocations: number
  drawingArchives: number
  pointsHistory: Array<{ id: number; description: string; delta: number; balanceAfter: number; createdAt: string }>
}

interface CadAccountBridge {
  read(): Promise<Usage>
  checkin(): Promise<Usage>
  history?: HistoryRead
}

export function cadAccountBridge(): CadAccountBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as Window & { halvCadAccount?: CadAccountBridge }).halvCadAccount
}

export function CadUsageSection() {
  const bridge = cadAccountBridge()
  return bridge ? <CadUsageCard bridge={bridge} /> : null
}

function CadUsageCard({ bridge }: { bridge: CadAccountBridge }) {
  const [usage, setUsage] = useState<Usage>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState(false)
  const [revision, setRevision] = useState(0)
  const [pointsVisited, setPointsVisited] = useState(false)

  useEffect(() => {
    let active = true
    void bridge.read().then(result => {
      if (active) setUsage(result)
    }).catch(() => {
      if (active) setError(true)
    }).finally(() => {
      if (active) setBusy(false)
    })
    return () => { active = false }
  }, [bridge])

  async function load(sign: boolean) {
    setBusy(true)
    setError(false)
    try {
      setUsage(await (sign ? bridge.checkin() : bridge.read()))
      setRevision(value => value + 1)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  const status = usage?.checkin
  return <section className={css.balanceCard} aria-label="CAD 个人用量" aria-busy={busy}>
    <div className={css.row}>
      <h2 className={css.title}>账号</h2>
      {usage && <DesktopSettingsButton disabled={busy} onClick={() => void load(false)}>
        <IconRefreshOutlineRegular size={14} />刷新
      </DesktopSettingsButton>}
    </div>
    {error && <div className={css.row}>
      <span role="alert">无法刷新 CAD 账号数据</span>
      <DesktopSettingsButton disabled={busy} onClick={() => void load(false)}>重试</DesktopSettingsButton>
    </div>}
    {!status && busy && <span role="status">正在加载…</span>}
    {usage && <>
      <div className={css.summary}>
        <dl className={css.metrics}>
          <div><dt>可用积分</dt><dd>{usage.checkin.balance}</dd></div>
          <div><dt>累计聊天</dt><dd>{usage.chatTurns}</dd></div>
          <div><dt>累计技能</dt><dd>{usage.skillInvocations}</dd></div>
          <div><dt>累计归档</dt><dd>{usage.drawingArchives}</dd></div>
        </dl>
        <div className={css.checkin}>
          <span className={css.secondary}>连续签到 {usage.checkin.streak} 天</span>
          {usage.checkin.checkedIn
            ? <Tag tone="success">今日已签到</Tag>
            : <Button size="sm" variant="primary" disabled={busy} onClick={() => void load(true)}>每日签到</Button>}
        </div>
      </div>
      <DesktopTabs.Root defaultValue="activity" className={css.group}
        onValueChange={value => { if (value === 'points') setPointsVisited(true) }}>
        <div className={css.tabBar}>
          <DesktopTabs.List className={css.tabs} aria-label="账号记录">
            <DesktopTabs.Tab className={css.tab} value="activity">用量</DesktopTabs.Tab>
            <DesktopTabs.Tab className={css.tab} value="points">积分明细</DesktopTabs.Tab>
            <DesktopTabs.Indicator className={css.tabIndicator} />
          </DesktopTabs.List>
          <span className={css.secondary}>北京时间</span>
        </div>
        <DesktopTabs.Panel value="activity" keepMounted render={<div />}>
          <CadActivity today={usage.checkin.date} read={bridge.history} revision={revision} />
        </DesktopTabs.Panel>
        <DesktopTabs.Panel value="points" keepMounted={pointsVisited} render={<div />}>
          <CadPoints today={usage.checkin.date} read={bridge.history} revision={revision}
            recent={usage.pointsHistory.map(entry => ({ ...entry, occurredAt: entry.createdAt }))} />
        </DesktopTabs.Panel>
      </DesktopTabs.Root>
    </>}
  </section>
}
