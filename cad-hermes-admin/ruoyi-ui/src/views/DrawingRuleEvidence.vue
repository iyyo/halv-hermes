<template>
  <el-descriptions :column="1" label-width="96px" border>
    <el-descriptions-item label="对边尺寸">{{ dimension(rule) }}</el-descriptions-item>
    <el-descriptions-item label="有效期">{{ validity(rule) }}</el-descriptions-item>
    <el-descriptions-item label="来源">
      <el-button v-if="rule.sourceId" type="primary" link icon="Document" @click="showSource = true">查看资料原文</el-button>
      <el-button v-else-if="checkPermi(['cad:feedback:manage'])" type="primary" link icon="Tickets"
        @click="openTicket">查看关联工单</el-button>
      <el-text v-else>反馈工单</el-text>
    </el-descriptions-item>
    <el-descriptions-item label="原文位置">{{ rule.location }}</el-descriptions-item>
    <el-descriptions-item label="原文">
      <el-input type="textarea" :model-value="rule.excerpt" readonly :autosize="{ minRows: 2, maxRows: 8 }" />
    </el-descriptions-item>
    <el-descriptions-item label="例外">{{ rule.exceptions || '无' }}</el-descriptions-item>
    <el-descriptions-item label="样图">{{ rule.example }}</el-descriptions-item>
    <el-descriptions-item label="回归结果">
      <el-tag disable-transitions :type="rule.passed ? 'success' : 'danger'">{{ rule.passed ? '通过' : '未通过' }}</el-tag>
      {{ rule.regression.replace(/(\d) +(mm|μm)\b/g, '$1\u00a0$2') }}
    </el-descriptions-item>
    <el-descriptions-item label="提议人">{{ rule.authorId }} · {{ parseTime(rule.createdAt) }}</el-descriptions-item>
    <el-descriptions-item v-if="rule.reviewerId" label="审核人">{{ rule.reviewerId }} · {{ parseTime(rule.reviewedAt) }}</el-descriptions-item>
    <el-descriptions-item v-if="rule.reviewNote" label="审核意见">{{ rule.reviewNote }}</el-descriptions-item>
  </el-descriptions>
  <DrawingRuleSourceDetail v-if="showSource" :source-id="rule.sourceId" :downloading="downloading"
    append-to-body @close="showSource = false" @download="download" />
  <el-dialog v-model="showTicket" title="关联工单" append-to-body width="min(540px, 100%)">
    <el-skeleton v-if="loading" animated :rows="4" />
    <el-alert v-else-if="error" type="error" :title="error" :closable="false">
      <el-button icon="Refresh" @click="openTicket">重试</el-button>
    </el-alert>
    <el-descriptions v-else-if="ticket" :column="1" border>
      <el-descriptions-item label="工单号">{{ ticket.id }}</el-descriptions-item>
      <el-descriptions-item label="图版">{{ ticket.drawingId }}</el-descriptions-item>
      <el-descriptions-item label="特征">{{ ticket.featureId || '整张图纸' }}</el-descriptions-item>
      <el-descriptions-item label="说明">{{ ticket.description }}</el-descriptions-item>
      <el-descriptions-item v-if="ticket.expected" label="期望值">{{ ticket.expected }}</el-descriptions-item>
    </el-descriptions>
  </el-dialog>
</template>

<script setup>
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { checkPermi } from '@/utils/permission'
import { parseTime } from '@/utils/ruoyi'
import { getRuleFeedback } from '@/api/drawingRules'
import { downloadRuleSource } from '@/api/cad/ruleSources'
import { dimension, validity, useRuleRead } from './useDrawingRules'
import DrawingRuleSourceDetail from './DrawingRuleSourceDetail.vue'

const props = defineProps({ rule: { type: Object, required: true } })
const showSource = ref(false)
const showTicket = ref(false)
const downloading = ref(false)
const { value: ticket, error, loading, load } = useRuleRead(getRuleFeedback)

function openTicket() {
  showTicket.value = true
  load(props.rule.feedbackId)
}

async function download(source) {
  if (downloading.value) return
  downloading.value = true
  try {
    await downloadRuleSource(source)
  } catch (e) {
    ElMessage.error(e.message || '原件下载失败')
  } finally {
    downloading.value = false
  }
}
</script>
