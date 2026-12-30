<template>
  <template v-if="eligible">
    <el-divider>孔数缺陷回归审核</el-divider>
    <el-skeleton v-if="loading" :rows="3" animated />
    <el-alert v-else-if="failure || error" type="error" :title="failure || error" :closable="false">
      <el-button icon="Refresh" @click="refresh">重新读取</el-button>
    </el-alert>
    <template v-else-if="review">
      <el-alert :type="phaseType[review.phase]" :title="review.reason" :closable="false" show-icon />
      <template v-if="sample">
        <el-descriptions :column="1" border label-width="96px">
          <el-descriptions-item label="工单修订">
            提交 {{ review.revision - 1 }} → 验证通过 {{ review.revision }}
          </el-descriptions-item>
          <el-descriptions-item label="脱敏样本">
            单组普通通孔法兰端视图 · v{{ sample.schemaVersion }} · {{ sample.ruleVersion }}
          </el-descriptions-item>
          <el-descriptions-item label="两版尺寸">
            外径 {{ sample.outerDiameter }} mm，中心孔径 {{ sample.boreDiameter }} mm，
            分度圆直径 {{ sample.pitchDiameter }} mm，通孔直径 {{ sample.holeDiameter }} mm
          </el-descriptions-item>
          <el-descriptions-item label="孔数变更">
            {{ sample.before.holeCount }} 孔 → {{ sample.after.holeCount }} 孔
          </el-descriptions-item>
          <el-descriptions-item v-for="(label, key) in versions" :key="key" :label="label">
            原生孔径回读 {{ sample[key].cadValue }} mm · {{ sample[key].holeCount }} 个相对测点
            <el-input type="textarea" readonly :aria-label="label + '相对测点'"
              :autosize="{ minRows: 1, maxRows: 3 }" :model-value="sample[key].positions.join('、')" />
          </el-descriptions-item>
        </el-descriptions>
        <el-text tag="p">仅收录格式与规则版本、缺陷类型、几何、回读和相对测点。</el-text>
        <el-text tag="p" type="info">原单缺少首孔角和旋向，重放按 0° 起逆时针等分，仅核对孔数、尺寸和相对测点。</el-text>
        <template v-if="review.phase === 'READY'">
          <el-row align="middle">
            <el-col :span="2">
              <el-checkbox :id="consentId" v-model="confirmed" :disabled="saving" />
            </el-col>
            <el-col :span="22">
              <el-text tag="label" :for="consentId">我已核对原图和修复版，确认存在孔数缺陷，修复只改孔数，首孔角与旋向未变。我授权将上述脱敏样本加入本企业回归集。</el-text>
            </el-col>
          </el-row>
          <el-row justify="end">
            <el-button icon="Refresh" :disabled="saving" @click="refresh">刷新预览</el-button>
            <el-button type="primary" icon="Check" :disabled="!confirmed" :loading="saving" @click="approve">
              确认入集
            </el-button>
          </el-row>
        </template>
      </template>
    </template>
  </template>
</template>

<script setup>
/** @author wwj */
import { computed, ref, useId, watch } from 'vue'
import { checkPermi } from '@/utils/permission'
import { approveRegression, getRegression } from '@/api/cad/drawingRegression'
import { useRuleRead } from './useDrawingRules'

const props = defineProps({ ticket: { type: Object, required: true } })
const emit = defineEmits(['saving', 'approved'])
const versions = { before: '原图', after: '修复版' }
const phaseType = { UNAVAILABLE: 'info', READY: 'warning', ACTIVE: 'success' }
const eligible = computed(() => props.ticket.state === 'RESOLVED' && checkPermi(['cad:feedback:manage']))
const { value: review, loading, error, load, reset } = useRuleRead(getRegression)
const sample = computed(() => review.value?.phase === 'UNAVAILABLE' ? undefined : review.value?.sample)
const consentId = useId()
const confirmed = ref(false)
const saving = ref(false)
const failure = ref('')

function refresh() {
  if (!eligible.value || loading.value || saving.value) return
  confirmed.value = false
  failure.value = ''
  load(props.ticket.id, props.ticket.revision)
}

function setSaving(value) {
  saving.value = value
  emit('saving', value)
}

watch([eligible, () => props.ticket.id, () => props.ticket.revision], ([active], _, onCleanup) => {
  if (!active) return
  refresh()
  onCleanup(() => {
    reset()
    confirmed.value = false
    if (saving.value) setSaving(false)
  })
}, { immediate: true, flush: 'sync' })

async function approve() {
  const current = review.value
  if (!eligible.value || saving.value || confirmed.value !== true || current?.phase !== 'READY'
    || current.revision !== props.ticket.revision) return
  let result
  setSaving(true)
  try {
    result = await approveRegression(props.ticket.id, {
      revision: current.revision, digest: current.digest, confirmDefect: true
    })
  } catch (e) {
    if (review.value !== current) return
    failure.value = e.message || '未确认入集结果，请重新读取。'
  }
  if (review.value !== current) return
  confirmed.value = false
  setSaving(false)
  if (!result) return reset()
  review.value = result
  emit('approved')
}
</script>
