<template>
  <el-row justify="space-between">
    <el-form inline @submit.prevent="search(state)">
      <el-form-item label="候选状态">
        <el-select v-model="state" placeholder="全部状态" clearable>
          <el-option v-for="(label, value) in states" :key="value" :value="value" :label="label" />
        </el-select>
      </el-form-item>
      <el-form-item>
        <el-button type="primary" icon="Search" native-type="submit" :loading="loading">查询</el-button>
        <el-button icon="RefreshLeft" :disabled="loading" @click="search('')">重置</el-button>
      </el-form-item>
    </el-form>
    <el-button icon="Refresh" :disabled="loading" @click="reload">刷新</el-button>
  </el-row>
  <el-alert v-if="error" type="error" :title="error" :closable="false" />
  <el-table v-else v-loading="loading" :data="rows" row-key="id" empty-text="暂无候选规则">
    <el-table-column label="系列 · 工序 · 位置" min-width="210" :formatter="scopeText" show-overflow-tooltip />
    <el-table-column label="对边尺寸" width="125" :formatter="dimension" />
    <el-table-column label="来源" width="100" :formatter="row => row.sourceId ? '企业资料' : '反馈工单'" />
    <el-table-column prop="location" label="原文位置" min-width="150" show-overflow-tooltip />
    <el-table-column prop="authorId" label="提议人" width="100" show-overflow-tooltip />
    <el-table-column label="提交时间" width="180" :formatter="row => parseTime(row.createdAt)" />
    <el-table-column label="状态" width="100" :formatter="row => states[row.state]" />
    <el-table-column label="操作" fixed="right" width="150">
      <template #default="{ row }">
        <el-button type="primary" link icon="View" @click="emit('inspect', row.id)">{{ action(row) }}</el-button>
      </template>
    </el-table-column>
  </el-table>
  <pagination v-if="total && !error" v-model:page="page" v-model:limit="size" :total="total" @pagination="reload" />
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { checkPermi } from '@/utils/permission'
import { parseTime } from '@/utils/ruoyi'
import { listCandidates } from '@/api/drawingRules'
import { dimension, scopeText, states, useRulePage } from './useDrawingRules'

const emit = defineEmits(['inspect'])
const state = ref('')
const { rows, page, size, total, loading, error, reload, search: query } = useRulePage(listCandidates)

function action(row) {
  if (row.state === 'PENDING' && checkPermi(['cad:rule:review'])) return '查看并审核'
  if (row.state === 'APPROVED' && checkPermi(['cad:rule:publish'])) return '查看并发布'
  if (row.state === 'REJECTED' && checkPermi(['cad:rule:edit'])) return '查看并编辑'
  return '查看'
}

function search(value) {
  state.value = value
  query({ state: value || undefined })
}

defineExpose({ reload, search })
onMounted(reload)
</script>
