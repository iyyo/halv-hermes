import request from '@/utils/request'
import { saveAs } from 'file-saver'

const url = '/cad/manage/rule-sources'
// 让若依拦截器展示参数错误及同一文件出处冲突的 AjaxResult.msg。
const validateStatus = status => status === 200 || status === 400 || status === 409

export const sourceKinds = { FRAME: '图框', STANDARD: '企标', DRAWING: '图纸' }
export const sourceStatuses = { REVIEWED: '已审核', PRODUCTION: '已投产', VOID: '已作废' }

export async function listRuleSources({ pageNum, pageSize, keyword }) {
  const { data } = await request({
    url, method: 'get', inlineError: true,
    params: { pageNum, pageSize, keyword: keyword || undefined }
  })
  if (!Array.isArray(data?.rows) || !Number.isInteger(data.total)) throw new Error('企业资料分页数据异常')
  return data
}

function checkedSource(data, id) {
  if (data?.id !== id) throw new Error('资料编号不匹配，请重新加载')
  return data
}

export async function getRuleSource(id) {
  const { data } = await request({ url: `${url}/${encodeURIComponent(id)}`, method: 'get', inlineError: true })
  return checkedSource(data, id)
}

export function importRuleSource(file, { kind, series, edition, status, location }, requestId) {
  const data = new FormData()
  data.append('file', file)
  data.append('requestId', requestId)
  data.append('kind', kind)
  data.append('series', series)
  data.append('edition', edition)
  data.append('status', status)
  data.append('location', location)
  return request({
    url, method: 'post', data, inlineError: true, timeout: 60000, validateStatus,
    // 若依按 JSON 序列化时所有 FormData 都是 {}。导入由表单提交锁和服务端 requestId 防重。
    headers: { 'Content-Type': 'multipart/form-data', repeatSubmit: false }
  })
}

export async function retryRuleSource(id, requestId) {
  const { data } = await request({
    url: `${url}/${encodeURIComponent(id)}/retry`, method: 'post',
    data: { requestId }, inlineError: true, timeout: 60000, validateStatus
  })
  return checkedSource(data, id)
}

export async function downloadRuleSource({ id, name }) {
  const file = await request({
    url: `${url}/${encodeURIComponent(id)}/file`, method: 'get',
    responseType: 'blob', inlineError: true, timeout: 60000
  })
  if (file.type.includes('json')) {
    const result = JSON.parse(await file.text())
    throw new Error(result.msg || '原文件下载失败')
  }
  if (!file.size || file.type.startsWith('text/html')) throw new Error('原文件不可用，请核对资料和访问权限')
  saveAs(file, name)
}
