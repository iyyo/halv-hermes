<template>
  <div class="admin-list-toolbar">
    <el-button icon="Upload" :disabled="busy" @click="importing = true">导入 cURL</el-button>
    <el-button icon="Plus" type="primary" :disabled="busy" @click="openEditor()">新增模型</el-button>
  </div>
  <el-table v-loading="busy" :data="filteredModels" row-key="id" empty-text="暂无匹配模型">
    <el-table-column prop="displayName" label="显示名称" min-width="150" />
    <el-table-column prop="modelKey" label="模型标识" min-width="150" />
    <el-table-column prop="upstreamModel" label="上游模型" min-width="180" />
    <el-table-column label="状态" width="92">
      <template #default="{ row }">
        <el-tag size="small" :type="row.enabled ? 'success' : 'info'">{{ row.enabled ? '已启用' : '已停用' }}</el-tag>
      </template>
    </el-table-column>
    <el-table-column label="操作" width="340">
      <template #default="{ row }">
        <div class="model-actions">
          <el-button icon="Edit" link type="primary" :disabled="busy" @click="openEditor(row)">编辑</el-button>
          <el-button icon="CopyDocument" link type="primary" :disabled="busy" @click="copyModel(row)">复制</el-button>
          <el-button icon="Connection" link type="primary" :disabled="busy" @click="testModel(row.id)">测试连接</el-button>
          <el-popconfirm title="确认删除此模型？" confirm-button-type="danger" confirm-button-text="删除" cancel-button-text="取消" @confirm="removeModel(row.id)">
            <template #reference><el-button icon="Delete" link type="danger" :disabled="busy">删除</el-button></template>
          </el-popconfirm>
        </div>
      </template>
    </el-table-column>
  </el-table>
  <el-drawer v-model="editing" :title="copySourceId ? '复制模型' : editingId ? '编辑模型' : '新增模型'" size="440px" :close-on-click-modal="!busy" :close-on-press-escape="!busy" :show-close="!busy">
    <el-form v-if="editing" label-width="90px" :disabled="busy" @submit.prevent="saveModel">
      <el-form-item label="显示名称" required><el-input v-model.trim="draft.displayName" maxlength="120" /></el-form-item>
      <el-form-item label="模型标识" required :error="modelKeyError">
        <el-input v-model.trim="draft.modelKey" maxlength="120" placeholder="支持字母、数字、点、下划线、斜杠和连字符" />
      </el-form-item>
      <el-form-item label="上游模型" required><el-input v-model.trim="draft.upstreamModel" maxlength="200" /></el-form-item>
      <el-form-item label="上游地址"><el-input v-model.trim="draft.upstreamUrl" maxlength="2048" placeholder="完整 HTTPS 接口地址，支持 /v1/responses" /></el-form-item>
      <el-form-item label="API 密钥"><el-input v-model="draft.upstreamApiKey" type="password" show-password maxlength="2048" :placeholder="draft.hasUpstreamApiKey ? '已配置，留空保留原密钥' : '填写上游 API 密钥'" /></el-form-item>
      <el-form-item label="支持图片"><el-switch v-model="draft.supportsImages" /><span>上游模型支持图片输入时开启</span></el-form-item>
      <el-form-item label="启用"><el-switch v-model="draft.enabled" /></el-form-item>
    </el-form>
    <template #footer>
      <el-button icon="Close" :disabled="busy" @click="editing = false">取消</el-button>
      <el-button icon="Check" type="primary" :disabled="!canSave" :loading="busy" @click="saveModel">保存</el-button>
    </template>
  </el-drawer>
  <el-dialog v-model="importing" title="通过 cURL 导入模型" width="min(560px, calc(100vw - 32px))" @closed="curlText = ''">
    <template #header="{ titleId, titleClass }">
      <h2 :id="titleId" :class="titleClass" class="curl-import-title">通过 cURL 导入模型</h2>
      <p class="curl-import-description">粘贴模型请求，自动识别接口地址、模型 ID 和 API 密钥。</p>
    </template>
    <el-input v-model="curlText" aria-label="cURL 命令" class="curl-import-input"
      type="textarea" :rows="7" maxlength="30000" placeholder="curl https://…/v1/chat/completions …" />
    <template #footer>
      <el-button icon="Close" @click="importing = false">取消</el-button>
      <el-button icon="Check" type="primary" :disabled="!curlText.trim()" @click="importCurl">识别并填入</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import request from '@/utils/request'
import { parseModelCurl } from './desktop-model-curl.mjs'

const endpoint = '/cad/manage/models'
const models = ref([])
const props = defineProps({ appliedKeyword: { type: String, default: '' } })
const editing = ref(false)
const editingId = ref(null)
const copySourceId = ref(null)
const draft = ref(null)
const busy = ref(false)
const importing = ref(false)
const curlText = ref('')
const filteredModels = computed(() => {
  const query = props.appliedKeyword
  return models.value.filter(row => [row.modelKey, row.displayName, row.upstreamModel]
    .some(value => value.toLowerCase().includes(query)))
})
const modelKeyError = computed(() => draft.value?.modelKey &&
  !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/.test(draft.value.modelKey)
  ? '以字母或数字开头，仅支持字母、数字、点、下划线、斜杠和连字符' : '')
const canSave = computed(() => draft.value && draft.value.displayName && draft.value.upstreamModel &&
  draft.value.modelKey && !modelKeyError.value)

async function loadModels() {
  const response = await request({ url: endpoint })
  models.value = response.data
}

async function withLoading(action) {
  if (busy.value) return
  busy.value = true
  try {
    await action()
  } catch (error) {
    // The shared request interceptor displays the server or network error.
  } finally {
    busy.value = false
  }
}

function openEditor(row) {
  copySourceId.value = null
  editingId.value = row?.id ?? null
  draft.value = row
    ? { modelKey: row.modelKey, displayName: row.displayName, upstreamModel: row.upstreamModel, enabled: row.enabled,
      upstreamUrl: row.upstreamUrl ?? '', upstreamApiKey: '', hasUpstreamApiKey: row.hasUpstreamApiKey, supportsImages: row.supportsImages === true }
    : { modelKey: '', displayName: '', upstreamModel: '', enabled: false, upstreamUrl: '', upstreamApiKey: '', hasUpstreamApiKey: false, supportsImages: false }
  editing.value = true
}

function copyModel(row) {
  openEditor(row)
  editingId.value = null
  copySourceId.value = row.id
  const base = row.modelKey.slice(0, 100)
  let suffix = 1
  while (models.value.some(model => model.modelKey === `${base}-copy-${suffix}`)) suffix += 1
  draft.value.modelKey = `${base}-copy-${suffix}`
  draft.value.displayName = `${row.displayName.slice(0, 117)} 副本`
}

function saveModel() {
  if (!canSave.value) return
  return withLoading(async () => {
    const id = editingId.value
    const { hasUpstreamApiKey, ...data } = draft.value
    const url = copySourceId.value ? `${endpoint}/${copySourceId.value}/copy` : id ? `${endpoint}/${id}` : endpoint
    await request({ url, method: id ? 'put' : 'post', data, headers: { repeatSubmit: false } })
    editing.value = false
    ElMessage.success('模型已保存')
    await loadModels()
  })
}

function importCurl() {
  try {
    const parsed = parseModelCurl(curlText.value)
    openEditor()
    Object.assign(draft.value, parsed)
    curlText.value = ''
    importing.value = false
    if (!parsed.upstreamApiKey) ElMessage.info('请补填上游 API 密钥')
  } catch (error) {
    ElMessage.error(error.message)
  }
}

function testModel(id) {
  return withLoading(async () => {
    const result = await request({ url: `${endpoint}/${id}/test`, method: 'post', timeout: 20000 })
    ElMessage.success(result.msg)
  })
}

function removeModel(id) {
  return withLoading(async () => {
    await request({ url: `${endpoint}/${id}`, method: 'delete' })
    ElMessage.success('模型已删除')
    await loadModels()
  })
}

onMounted(() => withLoading(loadModels))
</script>

<style scoped>
.curl-import-title {
  margin: 0;
  color: var(--el-text-color-primary);
  font-size: 16px;
  font-weight: 600;
  line-height: 24px;
}
.curl-import-description {
  margin: 6px 0 0;
  color: var(--el-text-color-secondary);
  font-size: 13px;
  line-height: 20px;
}
.curl-import-input :deep(.el-textarea__inner) {
  padding: 10px 12px;
  font-family: Consolas, monospace;
  font-size: 13px;
  line-height: 1.6;
}
.model-actions {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
}
</style>
