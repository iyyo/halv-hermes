<template>
  <el-form inline @submit.prevent="appliedKeyword = keyword">
    <el-form-item label="模型名称或标识">
      <el-input v-model.trim="keyword" clearable />
    </el-form-item>
    <el-button type="primary" icon="Search" native-type="submit">查询</el-button>
    <el-button icon="Refresh" @click="resetQuery">重置</el-button>
  </el-form>
  <el-row class="mb8">
    <el-button type="primary" plain icon="Plus" :disabled="busy" @click="openEditor()">新增模型</el-button>
  </el-row>
  <el-table v-loading="busy" :data="filteredModels" row-key="id" empty-text="暂无匹配模型">
    <el-table-column prop="displayName" label="显示名称" min-width="150" />
    <el-table-column prop="modelKey" label="模型标识" min-width="150" />
    <el-table-column prop="upstreamModel" label="上游模型" min-width="180" />
    <el-table-column label="状态" width="92">
      <template #default="{ row }">
        <el-tag size="small" :type="row.enabled ? 'success' : 'info'">{{ row.enabled ? '已启用' : '已停用' }}</el-tag>
      </template>
    </el-table-column>
    <el-table-column label="操作" width="128">
      <template #default="{ row }">
        <el-button link type="primary" :disabled="busy" @click="openEditor(row)">编辑</el-button>
        <el-popconfirm title="确认删除此模型？" confirm-button-text="删除" cancel-button-text="取消" @confirm="removeModel(row.id)">
          <template #reference><el-button link type="danger" :disabled="busy">删除</el-button></template>
        </el-popconfirm>
      </template>
    </el-table-column>
  </el-table>
  <el-drawer v-model="editing" :title="editingId ? '编辑模型' : '新增模型'" size="440px" :close-on-click-modal="!busy" :close-on-press-escape="!busy" :show-close="!busy">
    <el-form v-if="editing" label-width="90px" :disabled="busy" @submit.prevent="saveModel">
      <el-form-item label="显示名称" required><el-input v-model.trim="draft.displayName" maxlength="120" /></el-form-item>
      <el-form-item label="模型标识" required>
        <el-input v-model.trim="draft.modelKey" maxlength="120" placeholder="字母、数字、点、下划线或连字符" />
      </el-form-item>
      <el-form-item label="上游模型" required><el-input v-model.trim="draft.upstreamModel" maxlength="200" /></el-form-item>
      <el-form-item label="上游地址"><el-input v-model.trim="draft.upstreamUrl" maxlength="2048" placeholder="完整 HTTPS chat/completions 地址" /></el-form-item>
      <el-form-item label="API 密钥"><el-input v-model="draft.upstreamApiKey" type="password" show-password maxlength="2048" :placeholder="draft.hasUpstreamApiKey ? '已配置，留空保留原密钥' : '填写上游 API 密钥'" /></el-form-item>
      <el-form-item label="启用"><el-switch v-model="draft.enabled" /></el-form-item>
    </el-form>
    <template #footer>
      <el-button :disabled="busy" @click="editing = false">取消</el-button>
      <el-button type="primary" :disabled="!canSave" :loading="busy" @click="saveModel">保存</el-button>
    </template>
  </el-drawer>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import request from '@/utils/request'

const endpoint = '/cad/manage/models'
const models = ref([])
const keyword = ref('')
const appliedKeyword = ref('')
const editing = ref(false)
const editingId = ref(null)
const draft = ref(null)
const busy = ref(false)
const filteredModels = computed(() => {
  const query = appliedKeyword.value.toLowerCase()
  return models.value.filter(row => [row.modelKey, row.displayName, row.upstreamModel]
    .some(value => value.toLowerCase().includes(query)))
})
const canSave = computed(() => draft.value && draft.value.displayName && draft.value.upstreamModel &&
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(draft.value.modelKey))

function resetQuery() {
  keyword.value = ''
  appliedKeyword.value = ''
}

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
  editingId.value = row?.id ?? null
  draft.value = row
    ? { modelKey: row.modelKey, displayName: row.displayName, upstreamModel: row.upstreamModel, enabled: row.enabled,
      upstreamUrl: row.upstreamUrl ?? '', upstreamApiKey: '', hasUpstreamApiKey: row.hasUpstreamApiKey }
    : { modelKey: '', displayName: '', upstreamModel: '', enabled: false, upstreamUrl: '', upstreamApiKey: '', hasUpstreamApiKey: false }
  editing.value = true
}

function saveModel() {
  if (!canSave.value) return
  return withLoading(async () => {
    const id = editingId.value
    const { hasUpstreamApiKey, ...data } = draft.value
    await request({ url: id ? `${endpoint}/${id}` : endpoint, method: id ? 'put' : 'post', data })
    editing.value = false
    ElMessage.success('模型已保存')
    await loadModels()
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
