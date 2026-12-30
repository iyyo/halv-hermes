import { z } from 'zod'
import { balloonCandidate, balloonTarget } from './cad-balloon-contract.ts'
import { flangeInstanceId } from './cad-flange-groups.ts'

/** A canonical angular fraction identifies a hole within one feedback group. */
export function feedbackHole(value: string) {
  const match = /^(?:(g[1-9]\d{0,5})-)?(hole-(\d{1,4})-of-(\d{1,4}))$/u.exec(value)
  if (!match || match[1] === 'g1') return undefined
  const index = Number(match[3])
  const denominator = Number(match[4])
  if (index >= denominator || denominator > 1994 || flangeInstanceId(index, denominator) !== match[2]) return undefined
  return { groupId: match[1], denominator }
}

export const ticketStates = {
  NEW: '待认领', ACTIVE: '处理中', NEED_INFO: '待补充', REVIEW: '待复核', RESOLVED: '已解决', CLOSED: '已关闭',
}
export const ticketActions = {
  CLAIM: '已认领', REQUEST_INFO: '请补充资料', SUPPLY: '已补充', SUBMIT: '提交复核',
  ACCEPT: '复核通过', RETURN: '复核退回', CLOSE: '已关闭', REOPEN: '重新打开',
}

export const feedbackRegion = z.strictObject({
  viewId: z.literal('end-view'), page: z.literal(1),
  x: z.number().min(0).lt(1), y: z.number().min(0).lt(1),
  width: z.number().positive().max(1), height: z.number().positive().max(1),
}).refine(({ x, y, width, height }) => x + width <= 1 && y + height <= 1, '选区超出图纸范围')
export type FeedbackRegion = z.infer<typeof feedbackRegion>

const attachmentName = z.string().min(1).max(100)
  .refine(name => name === name.trim() && !/[\\/:*?"<>|]/u.test(name) && name !== '.' && name !== '..'
    && !/\p{Cc}/u.test(name))
const maxImageBytes = 1024 * 1024
export const feedbackAttachment = z.strictObject({
  name: attachmentName,
  mime: z.enum(['image/png', 'image/jpeg']),
  base64: z.string().min(12).max(4 * Math.ceil(maxImageBytes / 3)).pipe(z.base64()),
}).refine(({ mime, base64 }) => {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return base64.length / 4 * 3 - padding <= maxImageBytes &&
    base64.startsWith(mime === 'image/png' ? 'iVBORw0KGgo' : '/9j/')
}, '请添加 1 MiB 以内的 PNG 或 JPEG 图片。')
export type FeedbackAttachment = z.infer<typeof feedbackAttachment>

export const feedbackBalloon = balloonTarget.omit({ jobId: true }).extend({
  ...balloonCandidate.pick({ key: true, number: true, signature: true }).shape,
  revision: z.int().positive(),
  itemId: z.string().min(1).max(512),
  problem: z.enum(['重复', '错误']),
})
export type FeedbackBalloon = z.infer<typeof feedbackBalloon>

/** @param balloon Saved process and characteristic location displayed on a ticket. */
export function balloonLocation(balloon: FeedbackBalloon) {
  const mode = balloon.mode === 'group' ? '按组' : '逐孔'
  return [balloon.operation, mode, '修订 ' + String(balloon.revision),
    '气泡 ' + String(balloon.number).padStart(2, '0') + ' ' + balloon.problem].join(' · ')
}

export const feedbackTicket = z.object({
  id: z.uuid(), drawingId: z.uuid(), featureId: z.string().nullish(), category: z.string(),
  balloon: feedbackBalloon.nullish(),
  attachmentName: attachmentName.nullish(),
  region: feedbackRegion.nullish(), expected: z.string().max(500).nullish(),
  rating: z.literal('ISSUE').nullish(),
  state: z.enum(Object.keys(ticketStates) as (keyof typeof ticketStates)[]),
  description: z.string(), revision: z.int().positive(), createdAt: z.string(),
})

export const feedbackPage = z.object({ rows: z.array(feedbackTicket), total: z.int().nonnegative() })
const repairSnapshot = z.object({
  jobId: z.uuid(), createdAt: z.string().min(1), regression: z.string().min(1).max(1000),
  changes: z.array(z.object({ name: z.string().min(1), before: z.string().min(1), after: z.string().min(1) })),
})

export const feedbackDetail = z.object({
  ticket: feedbackTicket,
  attachment: feedbackAttachment.nullish(),
  events: z.array(z.object({
    revision: z.int().positive(), action: z.enum(Object.keys(ticketActions) as (keyof typeof ticketActions)[]),
    note: z.string(), createdAt: z.string(), repair: repairSnapshot.nullish(),
  })),
}).refine(({ ticket, attachment }) => (ticket.attachmentName ?? undefined) === attachment?.name,
  '附件与原工单不匹配')
  .refine(({ ticket, events }) => events.every(event => !event.repair ||
    (event.action === 'SUBMIT' && event.repair.jobId !== ticket.drawingId)), '修复记录与原工单不匹配')
