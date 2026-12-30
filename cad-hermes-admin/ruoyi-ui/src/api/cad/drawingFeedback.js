import request from '@/utils/request'

const url = '/cad/manage/drawing-feedback'
const jobIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function listFeedback(params) {
  return request({ url, method: 'get', params })
}

export function getFeedback(id) {
  return request({ url: url + '/' + encodeURIComponent(id), method: 'get', inlineError: true })
}

export function canReviewRepair(ticket, events) {
  if (ticket.state !== 'RESOLVED' || ticket.category !== '孔位') return false
  const accepted = events.at(-1)
  const submitted = events.at(-2)
  return accepted?.action === 'ACCEPT' && accepted.revision === ticket.revision &&
    submitted?.action === 'SUBMIT' && submitted.revision === ticket.revision - 1 && Boolean(submitted.repair)
}

function validRepair(item) {
  return typeof item?.jobId === 'string' && jobIdPattern.test(item.jobId)
    && typeof item.createdAt === 'string' && Array.isArray(item.changes)
    && item.changes.every(change => typeof change?.name === 'string'
      && typeof change.before === 'string' && typeof change.after === 'string')
}

export async function getFeedbackRepairs(id) {
  const { data } = await request({
    url: url + '/' + encodeURIComponent(id) + '/repairs', method: 'get', inlineError: true
  })
  if (!Array.isArray(data) || !data.every(validRepair)) throw new Error('修复版本数据异常')
  return data
}

export function createFeedbackSubmitter() {
  let pending
  return async (id, change) => {
    const key = JSON.stringify([id, change])
    if (pending?.key !== key) pending = { key, requestId: crypto.randomUUID() }
    const { code, data } = await request({
      url: url + '/' + encodeURIComponent(id) + '/transitions', method: 'post',
      data: { ...change, requestId: pending.requestId }, inlineError: true,
      // 由表单互斥和服务端请求号防重，允许丢失回执后立即原样重发。
      headers: { repeatSubmit: false },
      validateStatus: status => status === 200 || status === 400 || status === 409
    })
    if (code !== 200 || data?.id !== id) throw new Error('未确认提交结果，请刷新核对当前状态。')
    pending = undefined
  }
}
