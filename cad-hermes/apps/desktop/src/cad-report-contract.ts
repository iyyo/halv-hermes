/** D04 检验草稿按图版、工序、编号方式和已保存的气泡修订留档。 */
import { z } from 'zod'
import { balloonPlan, balloonTarget } from './cad-balloon-contract.ts'
import { measurementScope } from './cad-measurement-contract.ts'

const selection = balloonTarget.extend({
  revision: z.int().positive(),
  batch: measurementScope.shape.batch,
  piece: measurementScope.shape.piece,
  requestId: z.uuid(),
})
const sessionId = z.string().max(256).regex(/\S/u)

/** 测点数包含未测项。同一气泡可以对应多个测点。 */
export const reportMeta = selection.extend({
  id: z.uuid(),
  createdAt: z.iso.datetime(),
  pointCount: z.int().min(1).max(8192),
  measuredCount: z.int().nonnegative(),
}).refine(meta => meta.measuredCount <= meta.pointCount)

/** 同工序和编号方式的全部修订、批次与件号，每页最多十份。 */
export const reportHistory = z.strictObject({
  rows: z.array(reportMeta).max(10),
  total: z.int().nonnegative(),
})

/** 渲染进程仅选择报告范围，测点、设计和保存路径由主进程确定。 */
export const reportRequest = z.discriminatedUnion('action', [
  selection.extend({
    action: z.literal('report-create'), sessionId,
    hasParentPlan: z.boolean().optional(), parentItemIds: balloonPlan.shape.itemIds,
  }),
  balloonTarget.extend({ action: z.literal('report-history'), sessionId, page: z.int().min(1).max(2147483647) }),
  balloonTarget.extend({ action: z.literal('report-download'), sessionId, id: z.uuid(), format: z.enum(['xlsx', 'svg']) }),
])

/** 单份已冻结的检验草稿回执。 */
export type ReportMeta = z.infer<typeof reportMeta>
