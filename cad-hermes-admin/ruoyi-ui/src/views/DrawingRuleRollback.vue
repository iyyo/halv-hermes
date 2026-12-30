<template>
  <el-dialog :model-value="true" title="回滚阀杆方头规则" width="min(600px, 100%)"
    :show-close="!saving" :close-on-click-modal="false" :close-on-press-escape="!saving" @close="emit('close')">
    <el-skeleton v-if="loading" animated :rows="4" />
    <el-alert v-else-if="error" type="error" :title="error" :closable="false" />
    <template v-else-if="current">
      <el-descriptions :column="1" border>
        <el-descriptions-item label="生效范围">本企业 · {{ scopeText(target) }}</el-descriptions-item>
        <el-descriptions-item label="当前版本">V{{ current.version }} · {{ dimension(current) }}</el-descriptions-item>
        <el-descriptions-item label="回滚目标">
          {{ cancel ? '取消本范围规则' : 'V' + target.version + ' · ' + dimension(target) + ' · ' + validity(target) }}
        </el-descriptions-item>
        <el-descriptions-item label="新增版本">V{{ current.version + 1 }}</el-descriptions-item>
      </el-descriptions>
      <el-alert v-if="blocked" type="warning" :title="blocked" :closable="false" />
      <el-alert v-else type="warning" :closable="false" title="回滚将新增发布版本，已交付图版保留原快照。" />
      <el-form label-position="top" :disabled="saving" @submit.prevent>
        <el-form-item label="回滚原因" required>
          <el-input v-model="note" type="textarea" :rows="3" maxlength="2000" show-word-limit />
        </el-form-item>
      </el-form>
    </template>
    <template #footer>
      <el-alert v-if="failure" type="error" :title="failure" :closable="false" />
      <el-button icon="Close" :disabled="saving" @click="emit('close')">取消</el-button>
      <el-button icon="Refresh" :disabled="loading || saving" @click="refresh">刷新</el-button>
      <el-button type="danger" icon="RefreshLeft" :loading="saving"
        :disabled="!current || !!blocked || !note.trim()" @click="submit">
        {{ cancel ? '确认取消规则' : '确认回滚' }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { checkPermi } from '@/utils/permission'
import { getCurrent } from '@/api/drawingRules'
import { dimension, expired, scopeText, useRuleRead, useRuleWrite, validity } from './useDrawingRules'

const props = defineProps({ target: { type: Object, required: true } })
const emit = defineEmits(['close', 'done'])
const note = ref('')
const { saving, failure, save } = useRuleWrite()
const { value: current, loading, error, load } = useRuleRead(async () => {
  const latest = await getCurrent(props.target)
  if (!latest || latest.version < props.target.version) throw new Error('版本已变化，请刷新发布历史')
  return latest
})
const cancel = computed(() => current.value?.id === props.target.id)
const blocked = computed(() => {
  if (!cancel.value && expired(props.target)) return '目标版本已过期，请选择其他版本'
  return ''
})

function refresh() {
  failure.value = ''
  note.value = ''
  load()
}

async function submit() {
  if (!current.value || saving.value || !note.value.trim() || blocked.value || !checkPermi(['cad:rule:publish'])) return
  const rollbackTo = cancel.value ? 0 : props.target.version
  const action = cancel.value ? '取消规则' : '回滚至 V' + rollbackTo
  const message = scopeText(props.target) + ' · 当前 V' + current.value.version + '，确认' + action + '？'
  const ok = await ElMessageBox.confirm(message, '确认回滚', {
    confirmButtonText: action, confirmButtonType: 'danger', cancelButtonText: '取消'
  }).then(() => true, () => false)
  if (!ok) return
  const result = await save(api => api.release({
    candidateId: current.value.candidateId, baseVersion: current.value.version, rollbackTo, note: note.value.trim()
  }))
  if (result) {
    ElMessage.success('已新增发布版本 V' + result.version)
    emit('done', result)
  }
}

onMounted(refresh)
</script>
