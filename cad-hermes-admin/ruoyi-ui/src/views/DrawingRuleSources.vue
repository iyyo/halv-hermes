<template>
  <el-result v-if="!canList" icon="warning" title="无权查看企业资料" />
  <div v-else>
    <el-row justify="space-between">
      <el-form inline @submit.prevent="search(keyword)">
        <el-form-item label="关键词">
          <el-input v-model="keyword" maxlength="512" clearable placeholder="文件名、系列、版次或位置" />
        </el-form-item>
        <el-form-item>
          <el-button icon="Search" type="primary" native-type="submit" :loading="loading">查询</el-button>
          <el-button icon="Refresh" :disabled="loading" @click="search('')">重置</el-button>
        </el-form-item>
      </el-form>
      <el-button v-if="canEdit" icon="Upload" :disabled="loading" @click="importing = true">导入资料</el-button>
    </el-row>
    <el-alert v-if="error" type="error" :title="error" :closable="false">
      <el-button icon="Refresh" @click="load">重试</el-button>
    </el-alert>
    <el-table v-else v-loading="loading" :data="rows" row-key="id"
      :empty-text="applied ? '没有匹配的资料' : '暂无企业资料'">
      <el-table-column prop="name" label="资料名称" min-width="180" show-overflow-tooltip />
      <el-table-column label="类型" width="90" :formatter="row => sourceKinds[row.kind]" />
      <el-table-column prop="series" label="适用系列" min-width="120" show-overflow-tooltip />
      <el-table-column prop="edition" label="版次" min-width="90" show-overflow-tooltip />
      <el-table-column label="状态" width="90" :formatter="row => sourceStatuses[row.status]" />
      <el-table-column prop="location" label="原文位置" min-width="140" show-overflow-tooltip />
      <el-table-column label="导入时间" width="180" :formatter="row => parseTime(row.createdAt)" />
      <el-table-column label="操作" fixed="right" width="210">
        <template #default="{ row }">
          <el-button type="primary" link icon="View" @click="view(row)">查看原文</el-button>
          <el-button type="primary" link icon="Download" :loading="downloading === row.id"
            :disabled="!!downloading" @click="downloadFile(row)">下载</el-button>
        </template>
      </el-table-column>
    </el-table>
    <pagination v-if="total && !error" v-model:page="page" v-model:limit="size" :total="total" @pagination="load" />
    <DrawingRuleSourceImport v-if="canEdit" v-model="importing" @imported="imported" />
    <DrawingRuleSourceDetail v-if="selected" :key="selected.id" :source-id="selected.id" :receipt="receipt" append-to-body
      :can-edit="canEdit" :downloading="!!downloading" @download="downloadFile" @close="selected = null"
      @propose="propose" />
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { checkPermi } from '@/utils/permission'
import { parseTime } from '@/utils/ruoyi'
import { downloadRuleSource, listRuleSources, sourceKinds, sourceStatuses } from '@/api/cad/ruleSources'
import { canPropose, useRulePage } from './useDrawingRules'
import DrawingRuleSourceImport from './DrawingRuleSourceImport.vue'
import DrawingRuleSourceDetail from './DrawingRuleSourceDetail.vue'

const emit = defineEmits(['propose'])
const canList = computed(() => checkPermi(['cad:rule:list']))
const canEdit = computed(canPropose)
const { rows, page, size, total, loading, error, reload: load, search: query } = useRulePage(listRuleSources)
const keyword = ref('')
const applied = ref('')
const importing = ref(false)
const selected = ref(null)
const receipt = ref('')
const downloading = ref('')

function search(value) {
  keyword.value = applied.value = value.trim()
  query({ keyword: applied.value })
}

function view(source, message = '') {
  receipt.value = message
  selected.value = source
}

function imported(source, fileName, message) {
  const existing = source.name !== fileName || rows.value.some(row => row.id === source.id)
  const result = existing ? '相同文件已入库，已定位到原资料' : '已按文件摘要去重，请核对入库资料'
  view(source, message && message !== '操作成功' ? message : result)
  load()
}

async function downloadFile(source) {
  if (downloading.value || !canList.value) return
  downloading.value = source.id
  try {
    await downloadRuleSource(source)
  } catch (failure) {
    ElMessage.error(failure.message || '下载失败，请重试')
  } finally {
    downloading.value = ''
  }
}

function propose(source) {
  if (!canEdit.value || source.status === 'VOID') return
  selected.value = null
  emit('propose', source)
}

watch(canList, allowed => {
  if (allowed) return load()
  selected.value = null
  importing.value = false
}, { immediate: true })
</script>
