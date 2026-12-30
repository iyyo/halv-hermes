import request from '@/utils/request'

const counts = ['first', 'rated', 'passed', 'feedback', 'resolved', 'total']

export async function getDrawingQuality(params, signal) {
  const { data } = await request({
    url: '/cad/manage/drawing-quality', method: 'get', params, signal, inlineError: true
  })
  if (!Array.isArray(data?.versions) || !Array.isArray(data.rows)
    || !counts.every(key => Number.isSafeInteger(data[key]) && data[key] >= 0)) {
    throw new Error('绘图质量数据异常')
  }
  return data
}
