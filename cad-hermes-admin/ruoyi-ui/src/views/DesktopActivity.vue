<template>
  <el-form inline @submit.prevent="search">
    <el-form-item label="用户">
      <el-input v-model.trim="user" maxlength="100" clearable />
    </el-form-item>
    <el-form-item :label="chat ? '模型' : '图纸名称'">
      <el-input v-model.trim="keyword" maxlength="255" clearable />
    </el-form-item>
    <el-form-item label="时间范围">
      <el-date-picker v-model="dates" type="daterange" value-format="YYYY-MM-DD" start-placeholder="开始日期" end-placeholder="结束日期" />
    </el-form-item>
    <el-form-item>
      <el-button icon="Search" type="primary" native-type="submit">查询</el-button>
      <el-button icon="Refresh" @click="reset">重置</el-button>
    </el-form-item>
  </el-form>
  <el-table v-loading="loading" :data="rows" row-key="id" :empty-text="chat ? '暂无对话记录' : '暂无图纸记录'">
    <el-table-column label="用户" min-width="120">
      <template #default="{ row }">{{ userLabel(row) }}</template>
    </el-table-column>
    <el-table-column :prop="chat ? 'model' : 'name'" :label="chat ? '模型' : '图纸名称'" min-width="180" show-overflow-tooltip />
    <el-table-column label="时间" min-width="165">
      <template #default="{ row }">{{ parseTime(row.createdAt) }}</template>
    </el-table-column>
    <el-table-column v-if="chat" label="状态" width="95">
      <template #default="{ row }">
        <el-tag :type="row.status === 'success' ? 'success' : 'danger'">{{ row.status === 'success' ? '成功' : '失败' }}</el-tag>
      </template>
    </el-table-column>
    <el-table-column label="操作" :width="chat ? 140 : 220">
      <template #default="{ row }">
        <el-button v-if="chat" icon="ChatDotRound" link type="primary" @click="open(row)">查看对话</el-button>
        <template v-else>
          <el-button icon="View" link type="primary" @click="open(row)">预览</el-button>
          <el-button icon="Download" link type="primary" @click="download(row)">下载 DWG</el-button>
        </template>
      </template>
    </el-table-column>
  </el-table>
  <pagination v-if="total" v-model:page="page" v-model:limit="size" :total="total" @pagination="load" />
  <el-drawer v-model="showDetail" :title="chat ? '对话详情' : selected?.name" :size="chat ? '640px' : 'min(1000px, 88vw)'" @close="closeDetail">
    <div v-loading="detailLoading" class="activity-detail">
      <el-alert v-if="detailError" :title="detailError" type="error" :closable="false" />
      <template v-else-if="chat && detail">
        <div class="chat-meta">
          <strong>{{ userLabel(selected) }}</strong>
          <el-tag size="small" effect="plain">{{ selected.model }}</el-tag>
          <time>{{ parseTime(selected.createdAt) }}</time>
        </div>
        <section class="chat-block" aria-labelledby="chat-question">
          <h3 id="chat-question"><el-icon><User /></el-icon>用户问题</h3>
          <div class="activity-message chat-question">{{ detail.question || '无文本问题' }}</div>
        </section>
        <section class="chat-block" aria-labelledby="chat-answer">
          <h3 id="chat-answer"><el-icon><ChatDotRound /></el-icon>模型回答</h3>
          <div class="activity-message">
            <chat-answer-markdown v-if="detail.answer" :answer="detail.answer" />
            <template v-else>无文本回答</template>
          </div>
        </section>
      </template>
      <iframe v-else-if="previewUrl" class="activity-preview" :src="previewUrl" title="图纸 PDF 预览" />
      <desktop-drawing-preview v-else-if="geometry" :operations="geometry" />
    </div>
  </el-drawer>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { saveAs } from 'file-saver'
import { User, ChatDotRound } from '@element-plus/icons-vue'
import request from '@/utils/request'
import { parseTime } from '@/utils/ruoyi'
import DesktopDrawingPreview from './DesktopDrawingPreview.vue'
import ChatAnswerMarkdown from './ChatAnswerMarkdown.vue'

const props = defineProps({ kind: { type: String, required: true } })
const chat = computed(() => props.kind === 'chat')
const base = computed(() => '/cad/manage/activity/' + props.kind)
const user = ref('')
const keyword = ref('')
const dates = ref(null)
const page = ref(1)
const size = ref(10)
const loading = ref(false)
const rows = ref([])
const total = ref(0)
const showDetail = ref(false)
const detailLoading = ref(false)
const detailError = ref('')
const selected = ref(null)
const detail = ref(null)
const previewUrl = ref('')
const geometry = ref(null)
let filters = {}
let listRequest
let detailRequest

function userLabel(row) {
  return row.userName || (row.userId ? '用户 #' + row.userId : '旧授权未关联用户')
}

async function load() {
  listRequest?.abort()
  const controller = new AbortController()
  listRequest = controller
  loading.value = true
  try {
    const response = await request({ url: base.value, params: { ...filters, pageNum: page.value, pageSize: size.value }, signal: controller.signal })
    if (controller.signal.aborted) return
    rows.value = response.rows
    total.value = response.total
  } catch (_error) {
    if (!controller.signal.aborted) {
      rows.value = []
      total.value = 0
    }
  } finally {
    if (listRequest === controller) loading.value = false
  }
}

function search() {
  filters = { user: user.value, keyword: keyword.value, start: dates.value?.[0], end: dates.value?.[1] }
  page.value = 1
  void load()
}

function reset() {
  user.value = ''
  keyword.value = ''
  dates.value = null
  search()
}

function closeDetail() {
  detailRequest?.abort()
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  previewUrl.value = ''
  geometry.value = null
  detail.value = null
  detailError.value = ''
}

async function open(row) {
  closeDetail()
  selected.value = row
  showDetail.value = true
  detailLoading.value = true
  const controller = new AbortController()
  detailRequest = controller
  const url = base.value + '/' + row.id
  try {
    if (chat.value) {
      const response = await request({ url, signal: controller.signal })
      if (!controller.signal.aborted) detail.value = response.data
    } else if (row.previewType === 'geometry') {
      const response = await request({ url: url + '/geometry', signal: controller.signal })
      if (!controller.signal.aborted) geometry.value = response.data
    } else {
      const pdf = await request({ url: url + '/pdf', responseType: 'blob', signal: controller.signal })
      if (controller.signal.aborted) return
      if (pdf.type !== 'application/pdf') throw new Error('invalid_pdf_response')
      previewUrl.value = URL.createObjectURL(pdf)
    }
  } catch (_error) {
    if (!controller.signal.aborted) detailError.value = chat.value ? '无法加载对话详情' : '无法加载图纸预览'
  } finally {
    if (detailRequest === controller) detailLoading.value = false
  }
}

async function download(row) {
  try {
    const dwg = await request({ url: base.value + '/' + row.id + '/dwg', responseType: 'blob' })
    if (dwg.type !== 'application/octet-stream') {
      ElMessage.error('无法下载图纸')
      return
    }
    saveAs(dwg, row.name)
  } catch (_error) {
    // The shared request interceptor reports download failures.
  }
}

onMounted(load)
onUnmounted(() => {
  listRequest?.abort()
  closeDetail()
})
</script>

<style scoped>
.activity-detail { min-height: 80px; }
.chat-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding-bottom: 16px; border-bottom: 1px solid var(--el-border-color-lighter); color: var(--el-text-color-primary); }
.chat-meta time { font-size: 12px; color: var(--el-text-color-secondary); }
.chat-block { margin-top: 20px; }
.chat-block h3 { display: flex; align-items: center; gap: 8px; margin: 0 0 8px; font-size: 14px; font-weight: 600; color: var(--el-text-color-primary); }
.chat-block h3 .el-icon { color: var(--el-color-primary); }
.activity-message { white-space: pre-wrap; overflow-wrap: anywhere; padding: 14px 16px; font-size: 14px; line-height: 1.75; color: var(--el-text-color-primary); border: 1px solid var(--el-border-color-lighter); border-radius: 8px; }
.chat-question { background: var(--el-fill-color-light); }
.activity-preview { display: block; width: 100%; height: 76vh; border: 0; }
</style>
