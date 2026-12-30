<template>
  <el-form inline @submit.prevent="search">
    <el-form-item label="阀杆系列">
      <el-input v-model.trim="filter.series" clearable maxlength="64" placeholder="系列全称" />
    </el-form-item>
    <el-form-item label="工序">
      <el-input v-model.trim="filter.operation" clearable maxlength="64" placeholder="工序全称" />
    </el-form-item>
    <el-form-item label="方头位置">
      <el-radio-group v-model="filter.end">
        <el-radio-button value="">全部</el-radio-button>
        <el-radio-button v-for="(label, end) in ends" :key="end" :value="end">{{ label }}</el-radio-button>
      </el-radio-group>
    </el-form-item>
    <el-form-item>
      <el-button type="primary" icon="Search" native-type="submit" :loading="loading">查询</el-button>
      <el-button icon="RefreshLeft" :disabled="loading" @click="selectScope()">重置</el-button>
      <el-button icon="Refresh" :disabled="loading" @click="reload">刷新</el-button>
    </el-form-item>
  </el-form>
  <el-alert v-if="error" type="error" :title="error" :closable="false" />
  <el-table v-else v-loading="loading" :data="rows" row-key="id" empty-text="暂无发布记录">
    <el-table-column label="版本" width="100" fixed="left">
      <template #default="{ row }">
        <el-text tag="div">V{{ row.version }}</el-text>
        <el-text size="small" type="info">{{ change(row) }}</el-text>
      </template>
    </el-table-column>
    <el-table-column label="系列 · 工序 · 位置" min-width="172" show-overflow-tooltip>
      <template #default="{ row }">
        <el-button link type="primary" icon="Filter" title="查看同范围发布历史" @click="selectScope(row)">
          {{ scopeText(row) }}
        </el-button>
      </template>
    </el-table-column>
    <el-table-column label="对边尺寸" width="106" :formatter="dimension" />
    <el-table-column label="状态" width="80" :formatter="status" />
    <el-table-column label="有效期" min-width="152" :formatter="row => row.side == null ? '—' : validity(row)" />
    <el-table-column label="发布说明" min-width="194">
      <template #default="{ row }">
        <el-space direction="vertical" alignment="start" :size="0">
          <el-tooltip :content="row.note" placement="top-start">
            <el-text line-clamp="2">{{ row.note }}</el-text>
          </el-tooltip>
          <el-text type="info" size="small">发布人 {{ row.authorId }} · {{ parseTime(row.createdAt) }}</el-text>
        </el-space>
      </template>
    </el-table-column>
    <el-table-column label="操作" fixed="right" :width="canPublish ? 254 : 186">
      <template #default="{ row }">
        <el-button type="primary" link icon="View" @click="emit('snapshot', row)">审核快照</el-button>
        <el-button v-if="row.side != null" type="primary" link icon="List" @click="usage = row">使用记录</el-button>
        <el-button v-if="canPublish && row.side != null" type="primary" link icon="RefreshLeft"
          @click="rollback = row">回滚</el-button>
      </template>
    </el-table-column>
  </el-table>
  <pagination v-if="total && !error" v-model:page="page" v-model:limit="size" :total="total" @pagination="reload" />
  <DrawingRuleRollback v-if="rollback && canPublish" :target="rollback" @close="rollback = null" @done="rolledBack" />
  <DrawingRuleUsage v-if="usage" :release="usage" @close="usage = null" />
</template>

<script setup>
import { computed, onMounted, ref, shallowRef } from 'vue'
import { checkPermi } from '@/utils/permission'
import { parseTime } from '@/utils/ruoyi'
import { listReleases, ruleScope } from '@/api/drawingRules'
import { dimension, ends, expired, scopeText, useRulePage, validity } from './useDrawingRules'
import DrawingRuleRollback from './DrawingRuleRollback.vue'
import DrawingRuleUsage from './DrawingRuleUsage.vue'

const props = defineProps({ initialScope: Object })
const emit = defineEmits(['snapshot'])
const canPublish = computed(() => checkPermi(['cad:rule:publish']))
const filter = ref({})
const rollback = shallowRef()
const usage = shallowRef()
const { rows, page, size, total, loading, error, reload, search: query } = useRulePage(listReleases)

function status(row) {
  if (row.side == null) return '已撤销'
  if (row.active) return '生效中'
  return expired(row) ? '已到期' : '未生效'
}

function change(row) {
  if (row.rollbackTo === 0) return '取消规则'
  return row.rollbackTo == null ? '发布' : '恢复 V' + row.rollbackTo
}

function search() {
  const { series, operation, end } = filter.value
  query({ series: series || undefined, operation: operation || undefined, end: end || undefined })
}

function selectScope(scope) {
  filter.value = scope ? ruleScope(scope) : { series: '', operation: '', end: '' }
  search()
}

function rolledBack(release) {
  rollback.value = null
  selectScope(release)
}

onMounted(() => selectScope(props.initialScope))
</script>
