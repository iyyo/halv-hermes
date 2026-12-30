/** Bind each observation and retest to the inspection loaded by desktop Main. */
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { readInspection } from './cad-inspection-read.ts'
import type { CadLocalResultStore } from './cad-local-result-store.ts'
import { CadActivationRejected, requestCadManagement } from './cad-management.ts'
import {
  measurementDesignOf, measurementPage, measurementRecord, measurementRequest,
  type MeasurementDesign, type MeasurementPage, type MeasurementRecord, type MeasurementSubmission, type MeasurementTarget,
} from './cad-measurement-contract.ts'

const endpoint = '/cad/desktop/measurements'
const envelope = z.object({ code: z.int(), data: z.unknown().optional() })
const pageSize = 10

async function localDesign(sessionId: string, target: MeasurementTarget, store: Pick<CadLocalResultStore, 'read'>) {
  const { jobId, itemId, positionId } = target
  const sheet = await readInspection({ action: 'inspection-read', sessionId, jobId }, store).catch((cause: unknown) => {
    throw new Error('无法读取当前会话的图版，请核对图纸和检验清单或重新出图。', { cause })
  })
  if (sheet.versionId !== jobId) throw new Error('检验清单与当前图版不匹配。')
  const [item, duplicate] = sheet.characteristics.filter(row => row.id === itemId)
  if (!item || duplicate) throw new Error('当前图版无法唯一确定检验特性，请重新选择。')
  if (item.reference) throw new Error('参考尺寸仅供查阅，请选择可实测的特性。')
  const [position, repeated] = item.positions.filter(point => point.id === positionId)
  if (!position || repeated) throw new Error('当前特性无法唯一确定测点，请重新选择。')
  try {
    return measurementDesignOf(sheet, item, position)
  } catch (cause) {
    throw new Error('当前图版的测点设计信息无效，请核对检验清单。', { cause })
  }
}

function serviceError(code: number) {
  switch (code) {
    case 400:
    case 422:
      return new Error('请核对实测参数、工序、批次和件号。')
    case 401:
    case 403:
      return new Error('请核对桌面授权和企业实测权限。')
    case 404:
      return new Error('当前图版归档不可用，请核对图版或稍后重试。')
    case 409:
      return new Error('实测记录已变化或提交内容冲突，请刷新历史记录后核对。')
    case 429:
      return new Error('实测请求过于频繁，请稍后重试。')
    default:
      return new Error('实测服务暂不可用，请稍后核对历史记录。')
  }
}

type MeasurementBody = (MeasurementTarget & { page: number }) | (MeasurementSubmission & { design: MeasurementDesign })

async function post(origin: URL, body: MeasurementBody): Promise<unknown> {
  const path = 'page' in body ? endpoint + '/history' : endpoint
  const signal = AbortSignal.timeout(15_000)
  let response: Response
  try {
    response = await requestCadManagement(origin, path, { body: JSON.stringify(body), signal })
  } catch (cause) {
    if (cause instanceof CadActivationRejected) throw cause
    throw new Error('无法连接实测服务，请检查连接并核对历史记录。', { cause })
  }
  if (!response.ok) throw serviceError(response.status)
  const payload: unknown = await response.json().catch((cause: unknown) => {
    throw new Error('实测服务响应无法读取，请刷新历史记录核对。', { cause })
  })
  const result = envelope.safeParse(payload)
  if (!result.success) throw new Error('实测服务响应格式无效，请刷新历史记录核对。')
  if (result.data.code !== 200) throw serviceError(result.data.code)
  return result.data.data
}

function sameTarget(actual: MeasurementTarget, expected: MeasurementTarget) {
  return actual.jobId === expected.jobId && actual.itemId === expected.itemId &&
    actual.positionId === expected.positionId && isDeepStrictEqual(actual.scope, expected.scope)
}

function matchesRecord(row: MeasurementRecord, target: MeasurementTarget, design: MeasurementDesign) {
  return sameTarget(row, target) && isDeepStrictEqual(row.design, design) && row.id !== row.previousId &&
    (row.input.validUntil === null) === (row.reason === 'UNKNOWN_CALIBRATION')
}

function matchesHistory(history: MeasurementPage, query: MeasurementTarget & { page: number }, design: MeasurementDesign) {
  const { page, total, rows } = history
  const offset = (query.page - 1) * pageSize
  if (page !== query.page || !sameTarget(history, query) ||
      rows.length !== Math.min(pageSize, Math.max(0, total - offset))) return false

  const ids = new Set<string>()
  const requests = new Set<string>()
  for (const [index, row] of rows.entries()) {
    if (!matchesRecord(row, query, design) || ids.has(row.id) || requests.has(row.requestId)) return false
    ids.add(row.id)
    requests.add(row.requestId)
    if (row.operatorId !== rows[0]?.operatorId) return false
    // The oldest visible retest can point to the next page, but never back into this page.
    const initial = offset + index + 1 === total
    if ((row.previousId === null) !== initial) return false
    if (row.previousId !== null && ids.has(row.previousId)) return false
    const older = rows[index + 1]
    if (older && (row.previousId !== older.id || Date.parse(row.createdAt) < Date.parse(older.createdAt))) return false
  }
  return true
}

/**
 * Verify a renderer selection against its session and forward only the selected measurement.
 * @param input Save or history IPC payload.
 * @param store Local ownership lookup for the selected version.
 * @param origin Management origin supplied by Main.
 * @returns A matching pending-review receipt or history page. An unverified reply throws.
 */
export async function drawingMeasurement(input: unknown, store: Pick<CadLocalResultStore, 'read'>, origin?: URL) {
  const parsed = measurementRequest.safeParse(input)
  if (!parsed.success) throw new Error('实测请求无效，请核对图版、工件、测点和实测输入。')
  if (!origin) throw new Error('请先连接企业实测服务。')
  const { sessionId, jobId, itemId, positionId, scope } = parsed.data
  const target = { jobId, itemId, positionId, scope }
  const design = await localDesign(sessionId, target, store)
  if (parsed.data.action === 'measurement-history') {
    const query = { ...target, page: parsed.data.page }
    const history = measurementPage.safeParse(await post(origin, query))
    if (!history.success || !matchesHistory(history.data, query, design)) {
      throw new Error('实测历史与当前图版、工件、测点或页码不匹配，请刷新后核对。')
    }
    return history.data
  }

  const { requestId, previousId, input: observation } = parsed.data
  const receipt = measurementRecord.safeParse(await post(origin, { ...target, requestId, previousId, input: observation, design }))
  if (!receipt.success || !matchesRecord(receipt.data, target, design) || receipt.data.requestId !== requestId ||
      receipt.data.previousId !== previousId || !isDeepStrictEqual(receipt.data.input, observation)) {
    throw new Error('实测回执与提交内容不匹配，请刷新历史记录核对。')
  }
  return receipt.data
}
