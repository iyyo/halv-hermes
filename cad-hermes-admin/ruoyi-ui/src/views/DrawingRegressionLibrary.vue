<template>
  <el-drawer v-model="open" title="本企业回归集" size="min(960px, 100%)" @close="clear">
    <el-alert v-if="!allowed" title="需要图纸反馈管理权限。" type="warning" :closable="false" />
    <template v-else>
      <el-text tag="p">每条样本对应一次验证通过的工单修订。工单重开或依据失效后暂停下载。</el-text>
      <el-alert v-if="error" type="error" :title="error" :closable="false" />
      <el-alert v-if="downloadError" type="warning" :title="downloadError" :closable="false" />
      <el-table v-if="!error" v-loading="loading" :data="rows" :row-key="rowKey" empty-text="暂无回归样本">
        <el-table-column prop="ticketId" label="工单号" min-width="160" show-overflow-tooltip />
        <el-table-column prop="revision" label="通过修订" width="90" />
        <el-table-column label="入集时间" width="175" :formatter="row => parseTime(row.createdAt)" />
        <el-table-column label="法兰孔数" width="116">
          <template #default="{ row }">
            <template v-if="row.active">{{ row.sample.before.holeCount }} → {{ row.sample.after.holeCount }}</template>
            <template v-else>—</template>
          </template>
        </el-table-column>
        <el-table-column label="孔径 (mm)" width="105">
          <template #default="{ row }">{{ row.active ? row.sample.holeDiameter : '—' }}</template>
        </el-table-column>
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <el-tag :type="row.active ? 'success' : 'info'">{{ row.active ? '可用' : '已暂停' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="140" fixed="right">
          <template #default="{ row }">
            <el-button type="primary" link icon="Download" :loading="downloading === rowKey(row)"
              :disabled="!row.active || !!downloading || loading" @click="download(row)">下载 JSON</el-button>
          </template>
        </el-table-column>
      </el-table>
      <pagination v-if="total && !error" v-model:page="page" v-model:limit="size" :total="total"
        :auto-scroll="false" @pagination="reload" />
    </template>
    <template #footer>
      <el-button icon="Close" @click="open = false">关闭</el-button>
      <el-button v-if="allowed" icon="Refresh" :loading="loading" @click="reload">刷新</el-button>
    </template>
  </el-drawer>
</template>

<script setup>
/** @author wwj */
import { computed, ref, watch } from 'vue'
import { saveAs } from 'file-saver'
import { checkPermi } from '@/utils/permission'
import { parseTime } from '@/utils/ruoyi'
import { getRegressionSample, listRegressions } from '@/api/cad/drawingRegression'
import { useRuleRead } from './useDrawingRules'

const open = defineModel({ type: Boolean, required: true })
const allowed = computed(() => checkPermi(['cad:feedback:manage']))
const { value: result, loading, error, load, reset } = useRuleRead(listRegressions)
const page = ref(1), size = ref(20), total = ref(0)
const rows = computed(() => result.value?.rows ?? [])
const rowKey = row => row.ticketId + '/' + row.revision
const downloading = ref('')
const downloadError = ref('')
let downloadController

function clear() {
  downloadController?.abort()
  downloading.value = ''
  downloadError.value = ''
  reset()
}

async function reload() {
  if (!open.value || !allowed.value) return
  clear()
  await load(page.value, size.value)
  if (!result.value) return
  total.value = result.value.total
  const last = Math.max(1, Math.ceil(total.value / size.value))
  if (page.value > last) {
    page.value = last
    await reload()
  }
}

watch([open, allowed], ([visible, permitted], _, onCleanup) => {
  if (!visible || !permitted) return
  page.value = 1
  total.value = 0
  reload()
  onCleanup(clear)
}, { immediate: true, flush: 'sync' })

async function download(row) {
  if (!open.value || !allowed.value || loading.value || downloading.value || !row.active) return
  const controller = new AbortController()
  downloadController = controller
  downloading.value = rowKey(row)
  downloadError.value = ''
  try {
    const sample = await getRegressionSample(row.ticketId, row.revision, controller.signal)
    if (controller.signal.aborted) return
    if (!sample) {
      const { ticketId, revision, createdAt } = row
      const paused = { ticketId, revision, createdAt, active: false }
      result.value = { ...result.value, rows: rows.value.map(item => rowKey(item) === rowKey(row) ? paused : item) }
      downloadError.value = '工单或样本已变化，该修订已暂停下载。请刷新回归集。'
      return
    }
    const file = new Blob([JSON.stringify(sample, null, 2)], { type: 'application/json;charset=utf-8' })
    saveAs(file, `flange-holes-${sample.before.holeCount}-to-${sample.after.holeCount}.json`)
  } catch (e) {
    if (!controller.signal.aborted) downloadError.value = e.message || '样本下载失败，请刷新后重试。'
  } finally {
    if (!controller.signal.aborted) downloading.value = ''
  }
}
</script>
