/** @author wwj */
import request from '@/utils/request'

const library = '/cad/manage/drawing-regressions'
const reviewUrl = id => '/cad/manage/drawing-feedback/' + encodeURIComponent(id) + '/regression'
const validateStatus = status => status === 200 || status === 400 || status === 409
const readOptions = { method: 'get', inlineError: true, headers: { 'Cache-Control': 'no-cache' } }
const diameters = ['outerDiameter', 'boreDiameter', 'pitchDiameter', 'holeDiameter']
const sampleKeys = ['schemaVersion', 'kind', 'ruleVersion', 'units', ...diameters, 'before', 'after']
const digestPattern = /^[0-9a-f]{64}$/

function exactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function positionId(index, count) {
  let a = index, b = count
  while (b) [a, b] = [b, a % b]
  return `hole-${index / a}-of-${count / a}`
}

function separated(distance, minimum) {
  return distance - minimum > Number.EPSILON * distance
}

function validReading(reading, sample) {
  if (!exactKeys(reading, ['holeCount', 'cadValue', 'positions'])) return false
  const { holeCount, cadValue, positions } = reading
  return Number.isInteger(holeCount) && holeCount >= 1 && holeCount <= 1994
    && Number.isFinite(cadValue) && cadValue > 0 && Math.abs(cadValue - sample.holeDiameter) <= 1e-9
    && (holeCount === 1 || separated(sample.pitchDiameter * Math.sin(Math.PI / holeCount), sample.holeDiameter))
    && Array.isArray(positions) && positions.length === holeCount
    && positions.every((id, index) => id === positionId(index, holeCount))
}

// 预览和下载共用同一白名单，避免透传新增字段或把缺失回读补成设计值。
function checkSample(sample) {
  if (!exactKeys(sample, sampleKeys) || sample.schemaVersion !== 1 || sample.kind !== 'FLANGE_HOLE_COUNT'
    || sample.ruleVersion !== 'flange-end-view/1' || sample.units !== 'mm'
    || !diameters.every(key => Number.isFinite(sample[key]) && sample[key] > 0 && sample[key] <= 1e6)
    || !separated(sample.pitchDiameter, sample.boreDiameter + sample.holeDiameter)
    || !separated(sample.outerDiameter, sample.pitchDiameter + sample.holeDiameter)
    || !validReading(sample.before, sample) || !validReading(sample.after, sample)
    || sample.before.holeCount === sample.after.holeCount) {
    throw new Error('脱敏样本的字段、几何或回读不符合要求，请核对原始图版。')
  }
  return sample
}

function checkReview(data, revision) {
  if (data?.revision !== revision || !Number.isInteger(revision) || revision < 1) {
    throw new Error('工单修订已变化，请刷新工单详情。')
  }
  if (!['UNAVAILABLE', 'READY', 'ACTIVE'].includes(data.phase) || typeof data.reason !== 'string') {
    throw new Error('回归审核状态异常，请重新读取。')
  }
  if (data.phase !== 'UNAVAILABLE') {
    if (typeof data.digest !== 'string' || !digestPattern.test(data.digest)) throw new Error('脱敏摘要无效，请重新读取。')
    checkSample(data.sample)
  }
  return data
}

export async function getRegression(id, revision) {
  const { data } = await request({ ...readOptions, url: reviewUrl(id), validateStatus })
  return checkReview(data, revision)
}

export async function approveRegression(id, { revision, digest, confirmDefect }) {
  if (confirmDefect !== true) throw new Error('请确认孔数缺陷并授权入集。')
  const { data } = await request({
    url: reviewUrl(id), method: 'post', inlineError: true, validateStatus,
    data: { revision, digest, confirmDefect }
  })
  const result = checkReview(data, revision)
  if (result.phase !== 'ACTIVE' || result.digest !== digest) throw new Error('入集结果与预览不符，请刷新后核对。')
  return result
}

export async function listRegressions(page, size) {
  const { data } = await request({ ...readOptions, url: library, params: { page, size } })
  if (!Array.isArray(data?.rows) || !Number.isSafeInteger(data.total) || data.total < 0) {
    throw new Error('回归集分页数据异常，请刷新。')
  }
  for (const row of data.rows) {
    if (typeof row?.ticketId !== 'string' || !row.ticketId || !Number.isInteger(row.revision) || row.revision < 1
      || typeof row.createdAt !== 'string' || typeof row.active !== 'boolean' || (!row.active && row.sample !== undefined)) {
      throw new Error('回归集记录异常，请刷新。')
    }
    if (row.active) checkSample(row.sample)
  }
  return data
}

export async function getRegressionSample(ticketId, revision, signal) {
  // 若依 inlineError 只保留错误文案，在响应拦截前区分已暂停和网络失败。
  let paused = false
  try {
    const { data } = await request({
      ...readOptions, url: `${library}/${encodeURIComponent(ticketId)}/${revision}`, signal,
      validateStatus(status) {
        paused = status === 409
        return status === 200 || paused
      }
    })
    return paused ? null : checkSample(data)
  } catch (error) {
    if (paused) return null
    throw error
  }
}
