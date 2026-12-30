<template>
  <el-drawer v-model="open" title="绘图质量" size="min(1120px, 100%)" @close="cancel">
    <el-alert v-if="!allowed" type="warning" title="需要反馈管理权限才能查询绘图质量。" :closable="false" />
    <template v-else>
      <el-form inline @submit.prevent="search">
        <el-form-item label="归档起日">
          <el-date-picker v-model="filters.from" type="date" value-format="YYYY-MM-DD" placeholder="不限" />
        </el-form-item>
        <el-form-item label="归档止日">
          <el-date-picker v-model="filters.to" type="date" value-format="YYYY-MM-DD" placeholder="不限" />
        </el-form-item>
        <el-form-item label="规则版本">
          <el-select v-model="filters.ruleVersion" filterable clearable placeholder="全部版本">
            <el-option v-for="version in versions" :key="version" :value="version" :label="version" />
          </el-select>
        </el-form-item>
        <el-form-item>
          <el-button icon="Search" type="primary" native-type="submit" :disabled="invalidRange || loading">查询</el-button>
          <el-button icon="Refresh" @click="reset">重置</el-button>
        </el-form-item>
      </el-form>
      <el-alert v-if="invalidRange" type="warning" title="归档起日不能晚于归档止日。" :closable="false" />
      <el-alert v-else-if="error" type="error" :title="error" :closable="false" />
      <el-skeleton v-if="loading && !report" :rows="4" animated />
      <template v-if="report">
        <el-alert type="info" :closable="false" show-icon
          title="按图版归档日统计，含起止两日。规则版本取自归档检验清单。"
          description="首版为每个图纸族的初始图版，按当前最新评价统计，撤回视为未评价。工单按同批归档图版统计，验证通过才计入已解决。" />
        <el-table :data="rates">
          <el-table-column prop="name" label="指标" min-width="138" />
          <el-table-column label="占比" min-width="105">
            <template #default="{ row }">
              <strong>{{ ratio(row) }}</strong>
            </template>
          </el-table-column>
          <el-table-column v-for="(label, key) in parts" :key="key" :label="label" min-width="180">
            <template #default="{ row }">
              <el-button type="primary" link icon="View" :disabled="loading && metric === row[key]"
                :aria-label="row.name + label + '，查看' + labels[row[key]] + '明细，' + count(row[key])"
                @click="drill(row[key])">{{ labels[row[key]] }} {{ count(row[key]) }}</el-button>
            </template>
          </el-table-column>
        </el-table>
        <template v-if="metric && !error">
          <el-divider>{{ labels[metric] }}明细</el-divider>
          <el-table v-loading="loading" :data="loading ? [] : report.rows" max-height="420"
            :empty-text="loading ? '正在加载明细' : '暂无数据'">
            <el-table-column prop="drawingId" label="图纸版本 ID" min-width="220" show-overflow-tooltip />
            <el-table-column prop="ruleVersion" label="规则版本" min-width="155" show-overflow-tooltip />
            <el-table-column label="归档时间" width="180" :formatter="row => parseTime(row.createdAt)" />
            <el-table-column :label="tickets ? '图版评价' : '首版评价'" width="108"
              :formatter="row => row.rating == null ? '未评价' : ratings[row.rating]" />
            <template v-if="tickets">
              <el-table-column prop="ticketId" label="工单号" min-width="175" show-overflow-tooltip />
              <el-table-column label="工单状态" width="110" :formatter="row => states[row.state]" />
            </template>
          </el-table>
          <pagination v-if="!loading && report.total" v-model:page="page" v-model:limit="size"
            :total="report.total" :auto-scroll="false" @pagination="load" />
        </template>
      </template>
      <el-empty v-else-if="!loading && !error && !invalidRange" description="请查询当前筛选条件" :image-size="54" />
    </template>
    <template #footer>
      <el-button icon="Close" @click="open = false">关闭</el-button>
      <el-button v-if="allowed" icon="Refresh" :disabled="invalidRange" :loading="loading" @click="load">刷新</el-button>
    </template>
  </el-drawer>
</template>

<script setup>
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue'
import { getDrawingQuality } from '@/api/cad/drawingQuality'
import { checkPermi } from '@/utils/permission'
import { parseTime } from '@/utils/ruoyi'

const open = defineModel({ type: Boolean, required: true })
const allowed = computed(() => checkPermi(['cad:feedback:manage']))
const rates = [
  { name: '首版评价覆盖率', numerator: 'RATED', denominator: 'FIRST' },
  { name: '首次通过率', numerator: 'PASSED', denominator: 'RATED' },
  { name: '反馈解决率', numerator: 'RESOLVED', denominator: 'FEEDBACK' }
]
const parts = { numerator: '分子', denominator: '分母' }
const labels = { FIRST: '全部首版', RATED: '已评价首版', PASSED: '首次通过', FEEDBACK: '有效工单', RESOLVED: '已验证解决' }
const states = { NEW: '待分流', ACTIVE: '处理中', NEED_INFO: '待补充', REVIEW: '待验证', RESOLVED: '已解决', CLOSED: '已关闭' }
const ratings = { PASS: '通过', ISSUE: '有问题' }
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 })
const filters = reactive({ from: '', to: '', ruleVersion: '' })
const invalidRange = computed(() => Boolean(filters.from && filters.to && filters.from > filters.to))
const versions = ref([])
const metric = ref()
const tickets = computed(() => metric.value === 'FEEDBACK' || metric.value === 'RESOLVED')
const page = ref(1)
const size = ref(20)
const report = shallowRef()
const loading = ref(false)
const error = ref('')
let pending

function count(key) {
  return report.value[key.toLowerCase()]
}

function ratio(row) {
  const denominator = count(row.denominator)
  return denominator ? percent.format(count(row.numerator) / denominator) : '暂无数据'
}

function cancel() {
  pending?.abort()
  pending = undefined
}

function clearReport() {
  cancel()
  loading.value = false
  report.value = undefined
  error.value = ''
}

async function load() {
  if (!open.value || !allowed.value || invalidRange.value) return
  cancel()
  const controller = new AbortController()
  pending = controller
  loading.value = true
  error.value = ''
  try {
    const data = await getDrawingQuality({
      from: filters.from || undefined, to: filters.to || undefined, ruleVersion: filters.ruleVersion || undefined,
      metric: metric.value, page: page.value, size: size.value
    }, controller.signal)
    if (controller.signal.aborted) return
    const last = Math.max(1, Math.ceil(data.total / size.value))
    if (metric.value && page.value > last) {
      page.value = last
      return load()
    }
    versions.value = data.versions
    report.value = data
  } catch {
    if (!controller.signal.aborted) error.value = '绘图质量查询失败，请核对权限后刷新重试。'
  } finally {
    if (pending === controller) {
      pending = undefined
      loading.value = false
    }
  }
}

function drill(key) {
  metric.value = key
  page.value = 1
  load()
}

function search() {
  clearReport()
  drill(undefined)
}

function reset() {
  Object.assign(filters, { from: '', to: '', ruleVersion: '' })
  search()
}

watch(filters, () => {
  clearReport()
  metric.value = undefined
  page.value = 1
}, { flush: 'sync' })

watch([open, allowed], () => {
  clearReport()
  versions.value = []
  if (open.value && allowed.value) load()
}, { immediate: true, flush: 'sync' })
onBeforeUnmount(cancel)
</script>
