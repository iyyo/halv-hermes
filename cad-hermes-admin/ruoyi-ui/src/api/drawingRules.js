import request from '@/utils/request'

const base = '/cad/manage/'
const candidates = 'rule-candidates'
const releases = 'rule-releases'

async function get(path, params) {
  const { data } = await request({ url: base + path, method: 'get', params, inlineError: true })
  return data
}

export function ruleScope({ series, operation, end }) {
  return { series, operation, end }
}

export function listCandidates(params) {
  return get(candidates, params)
}

export function listReleases(params) {
  return get(releases, params)
}

export function listRuleUsage(params) {
  return get('rule-usage', params)
}

export function getCandidate(id) {
  return get(candidates + '/' + encodeURIComponent(id))
}

export async function getCurrent(scope) {
  const { current } = await get(releases + '/current', ruleScope(scope))
  return current
}

export async function getRuleFeedback(id) {
  const { ticket } = await get('drawing-feedback/' + encodeURIComponent(id))
  if (ticket.id !== id) throw new Error('工单号不匹配')
  return ticket
}

// 在同一表单中重发相同内容时复用请求号。变更动作、对象或正文后才生成新请求号。
export function createRuleSubmitter() {
  let lastBody
  let requestId
  async function post(path, body) {
    const key = JSON.stringify([path, body])
    if (lastBody !== key) {
      requestId = crypto.randomUUID()
      lastBody = key
    }
    const { data, code } = await request({
      url: base + path, method: 'post', inlineError: true, data: { ...body, requestId },
      // 让若依拦截器读取参数错误和版本冲突的 AjaxResult.msg。
      validateStatus: status => status === 200 || status === 400 || status === 409
    })
    if (code !== 200 || !data?.id) throw new Error('提交结果待确认，请刷新核对')
    return data
  }

  return {
    propose: body => post(candidates, body),
    review: (id, body) => post(candidates + '/' + encodeURIComponent(id) + '/reviews', body),
    release: body => post(releases, body)
  }
}
