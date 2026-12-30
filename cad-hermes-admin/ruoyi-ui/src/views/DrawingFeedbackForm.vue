<template>
  <el-form label-position="top" :disabled="disabled">
    <el-form-item label="处理方式">
      <el-select v-model="action" @change="repaired = true">
        <el-option v-for="item in available" :key="item" :label="actions[item]" :value="item" />
      </el-select>
    </el-form-item>
    <el-form-item v-if="action === 'SUBMIT'" label="图纸处理">
      <el-radio-group v-model="repaired">
        <el-radio :value="true">已修图</el-radio>
        <el-radio :value="false">未修图</el-radio>
      </el-radio-group>
    </el-form-item>
    <template v-if="withRepair">
      <el-form-item label="修复版本" required>
        <el-text v-if="loading" type="info">正在加载修复版本…</el-text>
        <el-alert v-else-if="error" type="error" :title="'修复版本加载失败，' + error" :closable="false">
          <el-button icon="Refresh" @click="load(ticket.id)">重试</el-button>
        </el-alert>
        <el-select v-else-if="repairs?.length" v-model="jobId" placeholder="选择修复版本查看差异" filterable>
          <el-option v-for="item in repairs" :key="item.jobId" :value="item.jobId"
            :label="repairLabel(item)" :title="item.jobId" />
        </el-select>
        <el-space v-else>
          <el-text type="info">暂无可选修复版本</el-text>
          <el-button icon="Refresh" @click="load(ticket.id)">刷新</el-button>
        </el-space>
      </el-form-item>
      <template v-if="selected">
        <DrawingFeedbackRepair :repair="selected" />
        <el-form-item label="回归结果" required>
          <el-input v-model="regression" type="textarea" :rows="3" maxlength="1000" show-word-limit />
        </el-form-item>
      </template>
    </template>
    <el-form-item label="处理说明（提交人可见）" required>
      <el-input v-model="note" type="textarea" :rows="4" maxlength="2000" show-word-limit />
    </el-form-item>
  </el-form>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { parseTime } from '@/utils/ruoyi'
import { getFeedbackRepairs } from '@/api/cad/drawingFeedback'
import DrawingFeedbackRepair from './DrawingFeedbackRepair.vue'
import { useRuleRead } from './useDrawingRules'

const props = defineProps({ ticket: Object, available: Array, actions: Object, disabled: Boolean })
const action = ref(props.available[0])
const note = ref('')
const repaired = ref(true)
const jobId = ref('')
const regression = ref('')
const withRepair = computed(() => action.value === 'SUBMIT' && repaired.value)
const { value: repairs, loading, error, load, reset } = useRuleRead(getFeedbackRepairs)
const selected = computed(() => repairs.value?.find(item => item.jobId === jobId.value))

function repairLabel({ changes, createdAt, jobId }) {
  const first = changes[0]
  const summary = first ? `${first.name} ${first.before} → ${first.after}` : '未检测到检验项变化'
  const count = changes.length > 1 ? ` 等${changes.length}项` : ''
  return `${summary}${count} · ${parseTime(createdAt)} · ${jobId.slice(0, 8)}`
}

watch(withRepair, (active, previous, onCleanup) => {
  if (!active) return
  jobId.value = ''
  load(props.ticket.id)
  onCleanup(reset)
}, { immediate: true })
watch(jobId, () => { regression.value = '' }, { flush: 'sync' })

const change = computed(() => {
  const text = note.value.trim()
  if (!props.available.includes(action.value) || !text || text.length > 2000) return null
  const body = { action: action.value, revision: props.ticket.revision, note: text }
  if (!withRepair.value) return body
  const result = regression.value.trim()
  if (!selected.value || !result || result.length > 1000) return null
  return { ...body, repairJobId: selected.value.jobId, regression: result }
})

defineExpose({ change })
</script>
