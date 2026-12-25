import { useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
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
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  const status = usage?.checkin
  const completeDays = status && status.streak > 0 ? (status.streak - 1) % 7 + 1 : 0
  return <section className={css.balanceCard} aria-label="CAD 个人用量" aria-busy={busy}>
    <div className={css.row}>
      <strong>CAD 个人用量</strong>
      {status && <Button variant="outline" disabled={busy || status.checkedIn} onClick={() => void load(true)}>
        {status.checkedIn ? '今日已签到' : '每日签到'}
      </Button>}
    </div>
    {error && <div className={css.row}>
      <span role="alert">无法刷新 CAD 账号数据</span>
      <Button variant="outline" disabled={busy} onClick={() => void load(false)}>重试</Button>
    </div>}
    {!status && busy && <span role="status">正在加载…</span>}
    {usage && <>
      <div className={css.row}><span>可用积分</span><strong>{usage.checkin.balance}</strong></div>
      <div className={css.row}><span>累计聊天轮次</span><span>{usage.chatTurns}</span></div>
      <div className={css.row}><span>累计技能调用</span><span>{usage.skillInvocations}</span></div>
      <div className={css.row}><span>累计归档图纸</span><span>{usage.drawingArchives}</span></div>
      <div className={css.divider} />
      <div className={css.row}><span>连续签到 {usage.checkin.streak} 天</span><span>{usage.checkin.date} · 北京时间</span></div>
      <ol className={css.checkinDays} aria-label="签到周期">
        {Array.from({ length: 7 }, (_, index) => <li key={index}>
          第{index + 1}天 {index < completeDays ? '已签' : index === 6 ? '+10' : '+5'}
        </li>)}
      </ol>
      <div className={css.divider} />
      <div className={css.row}>
        <strong>积分明细</strong>
        <Button variant="outline" disabled={busy} onClick={() => void load(false)}>刷新</Button>
      </div>
      {usage.pointsHistory.length === 0 && <div>暂无积分记录</div>}
      {usage.pointsHistory.map(entry => <div className={css.row} key={entry.id}>
        <span>{entry.description} <small>{entry.createdAt}</small></span>
        <span>{entry.delta > 0 ? '+' : ''}{entry.delta} · 余额 {entry.balanceAfter}</span>
      </div>)}
    </>}
  </section>
}
