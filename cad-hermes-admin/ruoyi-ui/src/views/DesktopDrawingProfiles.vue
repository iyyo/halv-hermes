<template>
  <div v-loading="loading">
    <el-alert v-if="error" class="admin-list-alert" :title="error" type="error" :closable="false" />
    <div class="admin-list-toolbar">
      <el-button icon="Refresh" :disabled="busy" @click="load">刷新</el-button>
      <el-button icon="Upload" type="primary" :disabled="busy || !!error" @click="edit(history[0])">发布出图参数</el-button>
    </div>
    <el-table :data="history" row-key="revision" empty-text="CAD 图纸技能暂无发布记录">
      <el-table-column label="技能" min-width="120">
        <template #default>CAD 图纸</template>
      </el-table-column>
      <el-table-column prop="revision" label="版本" width="90" />
      <el-table-column label="默认模型" min-width="160">
        <template #default="{ row }">{{ models.find(model => model.id === row.defaultModelId)?.displayName || row.defaultModelId }}</template>
      </el-table-column>
      <el-table-column prop="skillVersion" label="技能版本" width="120" />
      <el-table-column prop="minClientVersion" label="最低客户端版本" min-width="140" />
      <el-table-column label="状态" width="90">
        <template #default="{ $index }">{{ $index === 0 ? '生效中' : '历史' }}</template>
      </el-table-column>
      <el-table-column label="操作" width="120">
        <template #default="{ row, $index }">
          <el-button icon="RefreshLeft" v-if="$index > 0" type="primary" link :disabled="busy" @click="edit(row, true)">回滚</el-button>
        </template>
      </el-table-column>
    </el-table>
    <el-drawer v-model="editing" :title="rollback ? '回滚 CAD 图纸参数' : '发布 CAD 图纸参数'" size="440px"
      :close-on-click-modal="!publishing" :close-on-press-escape="!publishing" :show-close="!publishing">
      <el-form label-width="125px" :disabled="publishing || rollback" @submit.prevent="publish">
        <el-form-item label="默认模型" required>
          <el-select v-model="draft.defaultModelId" filterable>
            <el-option v-for="model in enabledModels" :key="model.id" :label="model.displayName" :value="model.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="最低客户端版本" required><el-input v-model.trim="draft.minClientVersion" maxlength="32" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button icon="Close" :disabled="publishing" @click="editing = false">取消</el-button>
        <el-button icon="Check" type="primary" :loading="publishing" :disabled="!canPublish" @click="publish">确认发布</el-button>
      </template>
    </el-drawer>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import request from '@/utils/request'

const url = '/cad/manage/drawing-profiles/default'
const history = ref([])
const models = ref([])
const draft = ref({})
const loading = ref(false)
const publishing = ref(false)
const editing = ref(false)
const rollback = ref(false)
const error = ref('')
const busy = computed(() => loading.value || publishing.value)
const enabledModels = computed(() => models.value.filter(model => model.enabled))
const canPublish = computed(() => !busy.value && enabledModels.value.some(model => model.id === draft.value.defaultModelId)
  && /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(draft.value.minClientVersion))

async function load() {
  loading.value = true
  error.value = ''
  try {
    const [versions, modelList] = await Promise.all([request({ url }), request({ url: '/cad/manage/models' })])
    history.value = versions.data
    models.value = modelList.data
  } catch {
    error.value = '加载 CAD 图纸技能发布记录失败，请刷新重试'
  } finally {
    loading.value = false
  }
}

function edit(version, isRollback = false) {
  draft.value = { expectedRevision: history.value[0]?.revision ?? 0, defaultModelId: version?.defaultModelId,
    minClientVersion: version?.minClientVersion ?? '', skillId: 'omnicad-drafting', skillVersion: '1.3.0', toolIds: [] }
  rollback.value = isRollback
  editing.value = true
}

async function publish() {
  if (!canPublish.value) return
  publishing.value = true
  try {
    await request({ url: `${url}/publish`, method: 'post', data: draft.value })
    editing.value = false
    ElMessage.success('CAD 图纸技能配置已发布')
    await load()
  } catch (failure) {
    if (failure.response?.status === 409) {
      editing.value = false
      ElMessage.warning('配置已更新，请核对当前版本后重新发布')
      await load()
    }
  } finally {
    publishing.value = false
  }
}

onMounted(load)
</script>
