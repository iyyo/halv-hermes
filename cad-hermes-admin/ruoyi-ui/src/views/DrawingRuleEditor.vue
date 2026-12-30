<template>
  <el-drawer :model-value="true" title="提交候选 · 阀杆方头对边尺寸" size="min(680px, 100%)"
    :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" @close="emit('close')">
    <el-alert v-if="candidate?.reviewNote" title="上次审核意见" :description="candidate.reviewNote"
      type="warning" :closable="false" />
    <el-form ref="form" :model="draft" label-position="top" scroll-to-error :disabled="saving" @submit.prevent>
      <el-form-item :label="draft.sourceId ? '企业资料' : '关联工单'">
        <el-text>{{ source?.name || draft.sourceId || draft.feedbackId }}</el-text>
      </el-form-item>
      <el-form-item v-if="source?.preview" label="资料预览">
        <el-input type="textarea" :model-value="source.preview" readonly :rows="4" />
      </el-form-item>
      <el-form-item v-if="ticket?.expected" label="工单期望值">{{ ticket.expected }}</el-form-item>
      <el-row :gutter="16">
        <el-col :xs="24" :sm="12">
          <el-form-item label="本企业 · 阀杆系列" prop="series" :rules="required">
            <el-input v-model.trim="draft.series" :readonly="!!draft.sourceId" maxlength="64" />
          </el-form-item>
        </el-col>
        <el-col :xs="24" :sm="12">
          <el-form-item label="工序" prop="operation" :rules="required">
            <el-input v-model.trim="draft.operation" maxlength="64" />
          </el-form-item>
        </el-col>
        <el-col :xs="24" :sm="12">
          <el-form-item label="方头位置" prop="end" :rules="required">
            <el-radio-group v-model="draft.end">
              <el-radio v-for="(label, end) in ends" :key="end" :value="end">{{ label }}</el-radio>
            </el-radio-group>
          </el-form-item>
        </el-col>
        <el-col :xs="24" :sm="12">
          <el-form-item label="对边尺寸" prop="side" :rules="sideRule">
            <el-input v-model.trim="draft.side" inputmode="decimal" placeholder="0.001 至 10000">
              <template #append>mm</template>
            </el-input>
          </el-form-item>
        </el-col>
      </el-row>
      <el-form-item label="当前发布版本" prop="baseVersion">
        <el-space wrap>
          <el-text v-if="loading">正在核对范围</el-text>
          <el-text v-else-if="error" type="danger">{{ error }}</el-text>
          <el-text v-else-if="current">V{{ current.version }} · {{ dimension(current) }} · {{ validity(current) }}</el-text>
          <el-text v-else>{{ current === null ? '该范围尚未发布' : '请填全系列、工序和方头位置' }}</el-text>
          <el-button icon="Refresh" :disabled="!complete || loading" @click="refresh">重新核对</el-button>
        </el-space>
      </el-form-item>
      <el-form-item label="原文位置" prop="location" :rules="required">
        <el-input v-model.trim="draft.location" maxlength="512" placeholder="页码、视图或工单中的特征位置" />
      </el-form-item>
      <el-form-item label="原文" prop="excerpt" :rules="required">
        <el-input v-model="draft.excerpt" type="textarea" :rows="3" maxlength="8000" />
      </el-form-item>
      <el-row :gutter="16">
        <el-col :xs="24" :sm="12">
          <el-form-item label="生效日期" prop="validFrom" :rules="required">
            <el-date-picker v-model="draft.validFrom" value-format="YYYY-MM-DD" />
          </el-form-item>
        </el-col>
        <el-col :xs="24" :sm="12">
          <el-form-item label="到期日" prop="validUntil" :error="dateError">
            <el-date-picker v-model="draft.validUntil" value-format="YYYY-MM-DD" placeholder="长期有效" />
          </el-form-item>
        </el-col>
      </el-row>
      <el-form-item label="例外情况">
        <el-input v-model="draft.exceptions" type="textarea" maxlength="2000" placeholder="与合同或原图不一致时，注明图号和复核意见" />
      </el-form-item>
      <el-form-item label="样图" prop="example" :rules="required">
        <el-input v-model.trim="draft.example" maxlength="2000" placeholder="图号、版次或样图位置" />
      </el-form-item>
      <el-form-item label="回归依据" prop="regression" :rules="required">
        <el-input v-model="draft.regression" type="textarea" maxlength="8000" />
      </el-form-item>
      <el-form-item label="回归结果" prop="passed" :rules="{ required: true, message: '请选择回归结果' }">
        <el-radio-group v-model="draft.passed">
          <el-radio :value="true">通过</el-radio>
          <el-radio :value="false">未通过</el-radio>
        </el-radio-group>
      </el-form-item>
    </el-form>
    <template #footer>
      <el-alert v-if="failure" :title="failure" type="error" :closable="false">
        <el-button icon="Location" :disabled="saving" @click="form.scrollToField('baseVersion')">定位当前版本</el-button>
      </el-alert>
      <el-button icon="Close" :disabled="saving" @click="emit('close')">取消</el-button>
      <el-button v-if="canPropose()" type="primary" icon="Check" :loading="saving"
        :disabled="loading || current === undefined || !!dateError" @click="submit">
        {{ candidate ? '重新送审' : '提交候选' }}
      </el-button>
    </template>
  </el-drawer>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { getCurrent, ruleScope } from '@/api/drawingRules'
import { canPropose, dimension, ends, useRuleRead, useRuleWrite, validity } from './useDrawingRules'

const props = defineProps({ candidate: Object, source: Object, ticket: Object })
const emit = defineEmits(['close', 'submitted'])
const form = ref()
const { candidate, source, ticket } = props
const draft = reactive({
  sourceId: source?.id ?? candidate?.sourceId ?? null,
  feedbackId: ticket?.id ?? candidate?.feedbackId ?? null,
  supersedes: candidate?.id ?? null,
  series: candidate?.series ?? source?.series ?? '',
  operation: candidate?.operation ?? '',
  end: candidate?.end ?? '',
  side: String(candidate?.side ?? ''),
  location: candidate?.location ?? source?.location ?? ticket?.featureId ?? ticket?.drawingId ?? '',
  excerpt: candidate?.excerpt ?? ticket?.description ?? '',
  validFrom: candidate?.validFrom ?? '',
  validUntil: candidate?.validUntil ?? null,
  exceptions: candidate?.exceptions ?? '',
  example: candidate?.example ?? ticket?.drawingId ?? '',
  regression: candidate?.regression ?? '',
  passed: undefined
})
const required = { required: true, whitespace: true, message: '请填写此项' }
const sideRule = {
  required: true,
  validator: (_, value) => /^\d+(\.\d{1,3})?$/.test(value) && Number(value) >= 0.001 && Number(value) <= 10000,
  message: '请输入 0.001 至 10000，最多三位小数'
}
const dateError = computed(() => draft.validUntil && draft.validUntil < draft.validFrom ? '到期日不能早于生效日期' : '')
const complete = computed(() => draft.series && draft.operation && draft.end)
const { value: current, loading, error, reset, load } = useRuleRead(() => getCurrent(draft))
const { saving, failure, save } = useRuleWrite()

function refresh() {
  failure.value = ''
  load()
}

watch(() => ruleScope(draft), (_, previous, cleanup) => {
  reset()
  failure.value = ''
  if (!complete.value) return
  const timer = setTimeout(load, 300)
  cleanup(() => clearTimeout(timer))
}, { immediate: true, flush: 'sync' })

async function submit() {
  if (saving.value || !canPropose() || dateError.value) return
  if (!await form.value.validate().catch(() => false) || current.value === undefined) return
  const result = await save(api => api.propose({
    ...draft, side: Number(draft.side), validUntil: draft.validUntil || null,
    baseVersion: current.value?.version ?? 0
  }))
  if (result) {
    ElMessage.success('候选已提交')
    emit('submitted', result)
  }
}
</script>
