/** 从工单返回当前工序已保存的气泡。 */
import { useCallback } from 'react'
import { Dialog } from '@animate-ui/react/primitives/base-ui/dialog'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
import fields from '@deepseek-ai/dsh-client-ui-primitives/src/client/settings-form/fields.module.css'
import type { BalloonLine, BalloonPlan } from '../cad-balloon-contract.ts'
import type { feedbackTicket } from '../cad-feedback-contract.ts'

/** 反馈表单与记录弹窗共享定位和关闭时的焦点处理。 */
export type BalloonNavigation = {
  plan: BalloonPlan
  sending: boolean
  unsent: boolean
  finalFocus: () => boolean
  onLocate: ((key: string) => void) | undefined
}

type Props = {
  navigation: BalloonNavigation
  ticket: ReturnType<typeof feedbackTicket.parse>
  replies: Record<string, string>
  disabled: boolean
}

/**
 * @param plan 当前图版、工序和编号方式的已存草稿。
 * @param target 清单候选或工单中的气泡。
 * @returns 编号和签名均匹配的活动行，未保存或已停用时无结果。
 */
export function savedBalloon(plan: BalloonPlan, target: Pick<BalloonLine, 'key' | 'number' | 'signature'>) {
  if (plan.revision <= 0) return
  return plan.rows.find(row => !row.retired && row.key === target.key &&
    row.number === target.number && row.signature === target.signature)
}

function targetRow(plan: BalloonPlan, ticket: Props['ticket']) {
  const target = ticket.balloon
  if (!target || ticket.category !== '气泡' || ticket.drawingId !== plan.jobId || ticket.region) return
  if (target.operation !== plan.operation || target.mode !== plan.mode || target.revision !== plan.revision) return
  // 与 DrawingFeedbackBalloon.requireLocation 一致，逐孔下的非孔特性也允许空孔位。
  if (target.mode === 'group' && ticket.featureId != null) return
  if (target.key !== JSON.stringify([target.itemId, ticket.featureId ?? null])) return
  return savedBalloon(plan, target)
}

/**
 * @param props 已读取的工单、当前草稿和两层弹窗的输入状态。
 * @returns 同一修订的活动项可返回图面或未放置项清单，未发送的说明和回复阻止切换。
 */
export function LocateFeedbackBalloon({ navigation, ticket, replies, disabled }: Props) {
  const { plan, onLocate, unsent } = navigation
  const row = targetRow(plan, ticket)
  const pending = Object.values(replies).some(note => note.trim())
  const blocked = disabled || unsent || pending
  const locate = useCallback(() => {
    if (row && !blocked) onLocate?.(row.key)
  }, [row, blocked, onLocate])
  if (!onLocate || !row) return null
  const zh = !document.documentElement.lang || document.documentElement.lang.startsWith('zh')
  const input = unsent ? '问题说明' : '工单回复'
  const field = unsent ? 'description' : 'reply'
  return <div className={fields.field}>
    <Dialog.Close disabled={blocked} onClick={locate}
      render={<Button size="sm" variant="outline" />}>
      {zh ? '定位气泡' : 'Locate balloon'} {String(row.number).padStart(2, '0')}
    </Dialog.Close>
    {(unsent || pending) && <span className={fields.hint} role="status">
      {zh ? `请先提交或清空${input}，再定位气泡` : `Submit or clear your ${field} before locating the balloon.`}
    </span>}
  </div>
}
