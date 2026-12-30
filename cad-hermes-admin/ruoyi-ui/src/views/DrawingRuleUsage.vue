<template>
  <el-drawer :model-value="true" title="规则使用记录" size="min(740px, 100%)" @close="emit('close')">
    <el-descriptions :column="1" border>
      <el-descriptions-item label="适用范围">本企业 · {{ scopeText(release) }}</el-descriptions-item>
      <el-descriptions-item label="发布版本">V{{ release.version }} · {{ dimension(release) }}</el-descriptions-item>
    </el-descriptions>
    <el-divider>命中图版</el-divider>
    <el-alert v-if="error" type="error" :title="error" :closable="false" />
    <el-table v-else v-loading="loading" :data="rows" row-key="jobId" empty-text="此版本暂无命中图版">
      <el-table-column label="图版 ID" prop="jobId" min-width="285" />
      <el-table-column label="对边尺寸" width="125" :formatter="dimension" />
      <el-table-column label="归档时间" width="180" :formatter="row => parseTime(row.createdAt)" />
    </el-table>
    <pagination v-if="total && !error" v-model:page="page" v-model:limit="size" :total="total"
      :auto-scroll="false" @pagination="reload" />
    <template #footer>
      <el-button icon="Close" @click="emit('close')">关闭</el-button>
      <el-button icon="Refresh" :loading="loading" @click="reload">刷新</el-button>
    </template>
  </el-drawer>
</template>

<script setup>
import { onMounted } from 'vue'
import { parseTime } from '@/utils/ruoyi'
import { listRuleUsage } from '@/api/drawingRules'
import { dimension, scopeText, useRulePage } from './useDrawingRules'

const props = defineProps({ release: { type: Object, required: true } })
const emit = defineEmits(['close'])
const { rows, page, size, total, loading, error, reload } = useRulePage(async params => {
  const data = await listRuleUsage({ ...params, releaseId: props.release.id })
  if (data.rows.some(row => row.releaseId !== props.release.id || row.version !== props.release.version)) {
    throw new Error('命中记录与所选发布版本不一致')
  }
  return data
})

onMounted(reload)
</script>
