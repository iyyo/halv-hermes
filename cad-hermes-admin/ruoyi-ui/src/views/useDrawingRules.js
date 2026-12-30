import { computed, ref, shallowRef } from 'vue'
import { checkPermi } from '@/utils/permission'
import { createRuleSubmitter } from '@/api/drawingRules'

export const states = {
  PENDING: '待审核', APPROVED: '已通过', REJECTED: '已驳回', REPLACED: '已替换', PUBLISHED: '已发布'
}
export const ends = { left: '左端', right: '右端' }

export function scopeText(rule) {
  return [rule.series, rule.operation, ends[rule.end]].join(' · ')
}

export function dimension(rule) {
  return rule.side == null ? '已取消规则' : rule.side + ' mm'
}

export function validity(rule) {
  return rule.validFrom ? rule.validFrom + ' 至 ' + (rule.validUntil || '长期') : '—'
}

const businessDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })

export function expired(rule) {
  return !!rule.validUntil && rule.validUntil < businessDate.format(new Date())
}

export function canPropose() {
  return checkPermi(['cad:rule:list']) && checkPermi(['cad:rule:edit'])
}

export function resolved(ticket) {
  return ['RESOLVED', 'CLOSED'].includes(ticket?.state)
}

export function useRuleRead(read) {
  const data = shallowRef()
  const loading = ref(false)
  const error = ref('')
  let sequence = 0

  function reset() {
    sequence++
    data.value = undefined
    loading.value = false
    error.value = ''
  }

  async function load(...args) {
    reset()
    const current = sequence
    loading.value = true
    try {
      const result = await read(...args)
      if (sequence === current) data.value = result
    } catch (e) {
      if (sequence === current) error.value = e.message || '读取失败，请重试'
    } finally {
      if (sequence === current) loading.value = false
    }
  }

  return { value: data, loading, error, load, reset }
}

export function useRulePage(read) {
  const page = ref(1)
  const size = ref(20)
  const total = ref(0)
  const filter = shallowRef({})
  const { value: result, loading, error, load } = useRuleRead(async () => {
    const data = await read({ ...filter.value, pageNum: page.value, pageSize: size.value })
    if (!Array.isArray(data?.rows) || !Number.isInteger(data.total)) throw new Error('规则分页数据异常')
    return data
  })
  const rows = computed(() => result.value?.rows ?? [])

  async function reload() {
    await load()
    if (!result.value) return
    total.value = result.value.total
    const last = Math.max(1, Math.ceil(total.value / size.value))
    if (page.value > last) {
      page.value = last
      await reload()
    }
  }

  function search(params) {
    filter.value = params
    page.value = 1
    return reload()
  }

  return { rows, page, size, total, loading, error, reload, search }
}

export function useRuleWrite() {
  const saving = ref(false)
  const failure = ref('')
  const submitter = createRuleSubmitter()

  async function save(send) {
    if (saving.value) return
    saving.value = true
    failure.value = ''
    try {
      return await send(submitter)
    } catch (e) {
      failure.value = e.message || '提交结果待核对，请刷新后重试'
    } finally {
      saving.value = false
    }
  }

  return { saving, failure, save }
}
