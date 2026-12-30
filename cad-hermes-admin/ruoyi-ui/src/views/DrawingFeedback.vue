<template>
  <div class="app-container">
    <el-form inline @submit.prevent="search(filter)">
      <el-form-item label="处理状态">
        <el-select v-model="filter" clearable placeholder="全部状态">
          <el-option v-for="(label, value) in states" :key="value" :value="value" :label="label" />
        </el-select>
      </el-form-item>
      <el-form-item>
        <el-button icon="Search" type="primary" native-type="submit" :disabled="loading">查询</el-button>
        <el-button icon="Refresh" :disabled="loading" @click="search('')">重置</el-button>
        <el-button icon="DataAnalysis" @click="qualityOpen = true">绘图质量</el-button>
        <el-button icon="Collection" @click="libraryOpen = true">回归集</el-button>
      </el-form-item>
    </el-form>
    <DrawingQuality v-model="qualityOpen" />
    <DrawingRegressionLibrary v-model="libraryOpen" />
    <el-alert v-if="error" type="error" :title="error" :closable="false" />
    <el-table v-loading="loading" :data="rows" row-key="id" empty-text="暂无图纸反馈">
      <el-table-column label="提交时间" width="180" :formatter="row => parseTime(row.createdAt)" />
      <el-table-column prop="drawingId" label="图纸版本 ID" min-width="155" show-overflow-tooltip />
      <el-table-column prop="category" label="类别" width="90" />
      <el-table-column prop="description" label="问题说明" min-width="200" show-overflow-tooltip />
      <el-table-column label="状态" width="110" :formatter="row => states[row.state]" />
      <el-table-column label="操作" width="110">
        <template #default="{ row }">
          <el-button type="primary" link icon="View" @click="open(row.id)">查看</el-button>
        </template>
      </el-table-column>
    </el-table>
    <pagination v-show="total" v-model:page="page" v-model:limit="size" :total="total" @pagination="load" />
    <el-drawer v-model="visible" title="图纸反馈详情" size="min(520px, 100%)" :before-close="close" @close="imageSrc = ''">
      <div v-loading="reading">
        <template v-if="ticket">
          <el-descriptions :column="1" border label-width="92px">
            <el-descriptions-item label="图纸版本">{{ ticket.drawingId }}</el-descriptions-item>
            <el-descriptions-item label="工单号">{{ ticket.id }}</el-descriptions-item>
            <el-descriptions-item label="状态">{{ states[ticket.state] }}</el-descriptions-item>
            <el-descriptions-item v-if="ticket.balloon" label="气泡定位">
              <DrawingFeedbackBalloon :balloon="ticket.balloon" :hole-id="ticket.featureId" />
            </el-descriptions-item>
            <el-descriptions-item v-else-if="ticket.featureId || !region" label="特征">{{ ticket.featureId || '整张图纸' }}</el-descriptions-item>
            <el-descriptions-item :label="ticket.category">{{ ticket.description }}</el-descriptions-item>
            <el-descriptions-item v-if="ticket.expected" label="期望值">
              <el-input type="textarea" :model-value="ticket.expected" readonly :autosize="{ minRows: 1, maxRows: 6 }" />
            </el-descriptions-item>
            <el-descriptions-item v-if="region" label="圈选位置">
              <el-row align="middle" :gutter="12">
                <el-col :span="10">
                  <DesktopDrawingPreview :operations="outline" :region="region" />
                </el-col>
                <el-col :span="14">
                  <el-text tag="div">第 {{ region.page }} 页 · 端视图</el-text>
                  <el-text tag="div">距左 {{ percent(region.x) }}，距上 {{ percent(region.y) }}</el-text>
                  <el-text tag="div">宽 {{ percent(region.width) }}，高 {{ percent(region.height) }}</el-text>
                </el-col>
              </el-row>
            </el-descriptions-item>
            <el-descriptions-item v-if="ticket.attachmentName" label="附件">
              <el-text tag="div" line-clamp="2" :title="ticket.attachmentName">{{ ticket.attachmentName }}</el-text>
              <el-scrollbar v-if="imageSrc" max-height="160px">
                <el-image :src="imageSrc" :preview-src-list="[imageSrc]" preview-teleported @error="imageSrc = ''"
                  fit="contain" :alt="ticket.attachmentName" />
              </el-scrollbar>
              <el-text v-else type="info">附件不可用</el-text>
            </el-descriptions-item>
          </el-descriptions>
          <el-divider>处理记录</el-divider>
          <el-timeline>
            <el-timeline-item v-for="event in events" :key="event.revision" :timestamp="parseTime(event.createdAt)">
              {{ actions[event.action] }} · {{ event.note }}
              <DrawingFeedbackRepair v-if="event.repair" :repair="event.repair" />
            </el-timeline-item>
          </el-timeline>
          <el-empty v-if="!events.length" description="等待处理" :image-size="54" />
          <DrawingRegressionReview v-if="visible && canReviewRepair(ticket, events)" :key="ticket.id" :ticket="ticket" @saving="saving = $event" />
          <DrawingFeedbackForm v-if="visible && available.length" :key="ticket.id" ref="form"
            :ticket="ticket" :available="available" :actions="actions" :disabled="saving || reading" />
        </template>
        <el-alert v-if="detailError" type="error" :title="detailError" :closable="false" />
      </div>
      <template #footer>
        <DrawingFeedbackActions :ticket="ticket" :active-id="activeId" :reading="reading" :saving="saving"
          :can-submit="available.length > 0" :invalid="!form?.change"
          @close="close()" @refresh="open(activeId)" @submit="submit" />
      </template>
    </el-drawer>
  </div>
</template>

<script setup>
import { computed, ref, onMounted } from 'vue'
import { canReviewRepair, createFeedbackSubmitter, getFeedback, listFeedback } from '@/api/cad/drawingFeedback'
import useUserStore from '@/store/modules/user'
import { parseTime } from '@/utils/ruoyi'
import { ElMessage } from 'element-plus'
import DrawingFeedbackBalloon from './DrawingFeedbackBalloon.vue'
import DrawingFeedbackActions from './DrawingFeedbackActions.vue'
import DrawingFeedbackForm from './DrawingFeedbackForm.vue'
import DrawingFeedbackRepair from './DrawingFeedbackRepair.vue'
import DrawingQuality from './DrawingQuality.vue'
import DrawingRegressionLibrary from './DrawingRegressionLibrary.vue'
import DrawingRegressionReview from './DrawingRegressionReview.vue'
import DesktopDrawingPreview from './DesktopDrawingPreview.vue'

const user = useUserStore()
const transition = createFeedbackSubmitter()
const states = { NEW: '待分流', ACTIVE: '处理中', NEED_INFO: '待补充', REVIEW: '待验证', RESOLVED: '已解决', CLOSED: '已关闭' }
const actions = { CLAIM: '认领', REQUEST_INFO: '要求补充', SUPPLY: '补充材料', SUBMIT: '提交验证',
  ACCEPT: '验证通过', RETURN: '退回处理', REOPEN: '重新打开', CLOSE: '未解决关闭' }
const page = ref(1), size = ref(20), total = ref(0), filter = ref(''), applied = ref('')
const rows = ref([]), events = ref([]), ticket = ref(), activeId = ref(''), imageSrc = ref('')
const maxImageLength = 4 * Math.ceil(1024 * 1024 / 3)
const region = computed(() => ticket.value?.region)
const outline = [{ type: 'circle', center: [0.5, 0.5], radius: 0.5 }]
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumSignificantDigits: 5 }).format
const visible = ref(false), reading = ref(false), saving = ref(false), loading = ref(false)
const form = ref(), error = ref(''), detailError = ref('')
const qualityOpen = ref(false), libraryOpen = ref(false)
let listVersion = 0
let detailVersion = 0
const available = computed(() => {
  const row = ticket.value
  if (!row) return []
  const assigned = String(row.assignee) === String(user.id)
  if (row.state === 'NEW') return ['CLAIM']
  if (row.state === 'ACTIVE' && assigned) return ['REQUEST_INFO', 'SUBMIT', 'CLOSE']
  if (row.state === 'REVIEW' && !assigned) return ['ACCEPT', 'RETURN']
  return []
})

async function load() {
  const version = ++listVersion
  loading.value = true
  error.value = ''
  try {
    const { data } = await listFeedback({ page: page.value, size: size.value, state: applied.value || undefined })
    if (version !== listVersion) return
    rows.value = data.rows
    total.value = data.total
  } catch {
    if (version !== listVersion) return
    rows.value = []
    total.value = 0
    error.value = '无法读取反馈，请核对权限后重试。'
  } finally {
    if (version === listVersion) loading.value = false
  }
}
function search(state) {
  filter.value = applied.value = state
  page.value = 1
  load()
}
function close(done) {
  if (saving.value) return
  detailVersion++
  visible.value = false
  done?.()
}
async function open(id) {
  if (saving.value) return
  const version = ++detailVersion
  activeId.value = id
  visible.value = reading.value = true
  ticket.value = undefined
  detailError.value = ''
  try {
    const { data } = await getFeedback(id)
    if (version !== detailVersion) return
    if (data.ticket.id !== id) throw new Error('工单号不匹配')
    const file = data.attachment
    imageSrc.value = file && file.name === data.ticket.attachmentName && ['image/png', 'image/jpeg'].includes(file.mime)
      && typeof file.base64 === 'string' && file.base64.length <= maxImageLength && /^[A-Za-z0-9+/]+={0,2}$/.test(file.base64)
      ? 'data:' + file.mime + ';base64,' + file.base64 : ''
    ticket.value = data.ticket
    events.value = data.events
  } catch {
    if (version === detailVersion) detailError.value = '工单读取失败，请刷新。'
  } finally {
    if (version === detailVersion) reading.value = false
  }
}
async function submit() {
  const change = form.value?.change
  if (saving.value || reading.value || !visible.value || !change) return
  saving.value = true
  detailError.value = ''
  try {
    await transition(ticket.value.id, change)
    ElMessage.success('工单已更新')
    visible.value = false
    await load()
  } catch (e) {
    detailError.value = e.message || '未确认提交结果，请刷新核对当前状态。'
  } finally {
    saving.value = false
  }
}
onMounted(load)
</script>
