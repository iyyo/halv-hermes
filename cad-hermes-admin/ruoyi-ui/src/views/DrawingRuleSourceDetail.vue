<template>
  <el-drawer v-model="open" title="查看资料原文" size="min(600px, 100%)" @closed="emit('close')"
    :show-close="!retrying" :close-on-click-modal="!retrying" :close-on-press-escape="!retrying">
    <el-alert v-if="receipt" type="success" show-icon :title="receipt" :closable="false" />
    <el-alert v-if="error" type="error" :title="error" :closable="false" />
    <el-skeleton v-if="loading" animated :rows="6" />
    <template v-else-if="source">
      <el-descriptions :column="1" label-width="96px" border>
        <el-descriptions-item label="资料名称"><el-text line-clamp="2" :title="source.name">{{ source.name }}</el-text></el-descriptions-item>
        <el-descriptions-item label="类型">{{ sourceKinds[source.kind] }}</el-descriptions-item>
        <el-descriptions-item label="适用系列">{{ source.series }}</el-descriptions-item>
        <el-descriptions-item label="版次">{{ source.edition }}</el-descriptions-item>
        <el-descriptions-item label="状态">{{ sourceStatuses[source.status] }}</el-descriptions-item>
        <el-descriptions-item label="原文位置">{{ source.location }}</el-descriptions-item>
        <el-descriptions-item label="SHA-256">
          <el-input :model-value="source.sha256" readonly aria-label="文件摘要" @focus="$event.target.select()" />
        </el-descriptions-item>
        <el-descriptions-item label="导入时间">{{ parseTime(source.createdAt) }}</el-descriptions-item>
      </el-descriptions>
      <el-divider>原文预览</el-divider>
      <el-input v-if="source.preview?.trim()" type="textarea" readonly aria-label="原文预览"
        :model-value="source.preview" :autosize="{ minRows: 5, maxRows: 14 }" />
      <el-empty v-else :image-size="64" description="暂无可预览的原文，可下载原件核对">
        <el-button v-if="canEdit" icon="Refresh" :loading="retrying" @click="retry">重试解析</el-button>
      </el-empty>
      <el-alert v-if="source.status === 'VOID'" type="warning" title="资料已作废，仅供追溯" :closable="false" />
      <el-alert v-else-if="canEdit" type="info" :closable="false"
        title="提取阀杆方头对边尺寸前，请核对本企业的系列、工序和左右端。与合同或原图冲突时，须先复核。" />
    </template>
    <template #footer>
      <el-button icon="Close" :disabled="retrying" @click="open = false">关闭</el-button>
      <el-button v-if="!source" icon="Refresh" :loading="loading" @click="load">重新加载</el-button>
      <el-button v-if="source" icon="Download" :loading="downloading" @click="emit('download', source)">下载原件</el-button>
      <el-button v-if="canEdit && source && source.status !== 'VOID'" type="primary" icon="Plus"
        :disabled="retrying" @click="emit('propose', source)">提为候选规则</el-button>
    </template>
  </el-drawer>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { parseTime } from '@/utils/ruoyi'
import { getRuleSource, retryRuleSource, sourceKinds, sourceStatuses } from '@/api/cad/ruleSources'
import { useRuleRead } from './useDrawingRules'

const props = defineProps({
  sourceId: { type: String, required: true },
  receipt: String,
  canEdit: Boolean,
  downloading: Boolean
})
const emit = defineEmits(['close', 'download', 'propose'])
const open = ref(true)
const retrying = ref(false)
const { value: source, loading, error, load } = useRuleRead(() => getRuleSource(props.sourceId))
let requestId

async function retry() {
  if (retrying.value || !props.canEdit) return
  retrying.value = true
  error.value = ''
  try {
    requestId ??= crypto.randomUUID()
    source.value = await retryRuleSource(props.sourceId, requestId)
    requestId = undefined
    if (source.value.preview?.trim()) ElMessage.success('已更新原文预览')
    else ElMessage.warning('仍未提取到原文，请下载原件核对')
  } catch (failure) {
    error.value = failure.message || '解析失败，请重试'
  } finally {
    retrying.value = false
  }
}

onMounted(load)
</script>
