<template>
  <el-drawer :model-value="true" :size="detail?.current ? 'min(1060px, 100%)' : 'min(680px, 100%)'"
    :title="snapshot ? '查看审核快照' : '阀杆方头对边尺寸'"
    :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" @close="emit('close')">
    <el-skeleton v-if="loading" animated :rows="8" />
    <el-alert v-else-if="error" type="error" :title="error" :closable="false" />
    <template v-else-if="rule">
      <el-space wrap>
        <el-text size="large" tag="b">本企业 · {{ scopeText(rule) }}</el-text>
        <el-tag disable-transitions>{{ states[rule.state] }}</el-tag>
        <el-text v-if="rule.baseVersion">提交基准 V{{ rule.baseVersion }}</el-text>
        <el-text v-else>首次发布</el-text>
        <el-button v-if="rule.supersedes" icon="View" @click="emit('locate', rule.supersedes)">查看修改前候选</el-button>
      </el-space>
      <el-descriptions v-if="snapshot" :column="1" border>
        <el-descriptions-item label="发布记录">
          V{{ snapshot.version }} · {{ dimension(snapshot) }} · {{ snapshot.authorId }} · {{ parseTime(snapshot.createdAt) }}
        </el-descriptions-item>
        <el-descriptions-item label="发布说明">{{ snapshot.note }}</el-descriptions-item>
      </el-descriptions>
      <el-alert v-if="block && !snapshot" type="warning" :title="block" :closable="false">
        <el-button v-if="detail.conflicts.length" icon="Location" @click="conflictTitle.$el.scrollIntoView()">
          定位冲突列表
        </el-button>
      </el-alert>
      <el-row v-if="detail.current" :gutter="16">
        <el-col :xs="24" :sm="12">
          <el-divider>当前规则 V{{ detail.current.version }} · {{ detail.current.active ? '生效中' : '未生效' }}</el-divider>
          <DrawingRuleEvidence v-if="detail.previous" :rule="detail.previous" />
          <el-empty v-else description="本范围规则已取消" :image-size="56" />
        </el-col>
        <el-col :xs="24" :sm="12">
          <el-divider>{{ snapshot ? '审核快照 V' + snapshot.version : '候选变更' }}</el-divider>
          <DrawingRuleEvidence :rule="rule" />
        </el-col>
      </el-row>
      <DrawingRuleEvidence v-else :rule="rule" />
      <template v-if="!snapshot">
        <el-divider v-if="detail.conflicts.length" ref="conflictTitle">冲突候选（{{ detail.conflicts.length }}）</el-divider>
        <el-table v-if="detail.conflicts.length" :data="detail.conflicts" row-key="id">
          <el-table-column label="对边尺寸" width="110" :formatter="dimension" />
          <el-table-column label="状态" width="100" :formatter="row => states[row.state]" />
          <el-table-column label="原文位置" prop="location" min-width="140" />
          <el-table-column label="冲突原文" prop="excerpt" min-width="200" />
          <el-table-column label="操作" fixed="right" width="130">
            <template #default="{ row }">
              <el-button type="primary" link icon="Location" @click="emit('locate', row.id)">定位冲突</el-button>
            </template>
          </el-table-column>
        </el-table>
        <el-collapse>
          <el-collapse-item :title="'受影响图版（' + detail.affected.length + '）'">
            <el-empty v-if="!detail.affected.length" description="暂无受影响图版" :image-size="48" />
            <el-space v-else wrap>
              <el-tag v-for="id in detail.affected" :key="id">{{ id }}</el-tag>
            </el-space>
          </el-collapse-item>
        </el-collapse>
      </template>
      <el-form v-if="reviewing || publishing" label-position="top" :disabled="saving" @submit.prevent>
        <el-form-item :label="reviewing ? '审核意见' : '发布说明'" required>
          <el-input v-model="note" type="textarea" maxlength="2000" show-word-limit :rows="3" />
        </el-form-item>
        <el-checkbox v-if="!block" v-model="verified">已核对样图和回归依据，合同及原图冲突已排除或签注例外</el-checkbox>
      </el-form>
    </template>
    <template #footer>
      <el-alert v-if="failure" :title="failure" type="error" :closable="false" />
      <el-space wrap>
        <el-button icon="Close" :disabled="saving" @click="emit('close')">关闭</el-button>
        <el-button v-if="canReturn" icon="Back" :disabled="saving" @click="emit('back')">返回上项</el-button>
        <el-button icon="Refresh" :disabled="saving || loading" @click="refresh">刷新</el-button>
        <el-button v-if="editable" icon="Edit" :disabled="saving" @click="emit('edit', rule)">编辑并重审</el-button>
        <el-button v-if="reviewing" type="danger" plain icon="CircleClose" :disabled="saving || !note.trim()"
          @click="submit(false)">驳回</el-button>
        <el-button v-if="reviewing || publishing" type="primary" :icon="reviewing ? 'Check' : 'Upload'"
          :loading="saving" :disabled="!!block || !verified || !note.trim()" @click="submit(true)">
          {{ reviewing ? '通过审核' : '确认发布' }}
        </el-button>
      </el-space>
    </template>
  </el-drawer>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { checkPermi } from '@/utils/permission'
import { parseTime } from '@/utils/ruoyi'
import { getCandidate } from '@/api/drawingRules'
import { canPropose, dimension, expired, scopeText, states, useRuleRead, useRuleWrite } from './useDrawingRules'
import DrawingRuleEvidence from './DrawingRuleEvidence.vue'

const props = defineProps({ id: { type: String, required: true }, snapshot: Object, canReturn: Boolean })
const emit = defineEmits(['close', 'back', 'locate', 'edit', 'reviewed', 'published'])
const conflictTitle = ref()
const note = ref('')
const verified = ref(false)
const { saving, failure, save } = useRuleWrite()
const { value: detail, loading, error, load } = useRuleRead(async () => {
  const result = await getCandidate(props.id)
  const current = result.current
  if (result.candidate.id !== props.id) throw new Error('候选编号不匹配')
  if (current?.side != null) {
    result.previous = current.candidateId === props.id ? result.candidate : (await getCandidate(current.candidateId)).candidate
  }
  return result
})
const rule = computed(() => detail.value?.candidate)
const reviewing = computed(() => !props.snapshot && rule.value?.state === 'PENDING' && checkPermi(['cad:rule:review']))
const publishing = computed(() => !props.snapshot && rule.value?.state === 'APPROVED' && checkPermi(['cad:rule:publish']))
const editable = computed(() => !props.snapshot && canPropose() && ['PENDING', 'REJECTED', 'APPROVED'].includes(rule.value?.state))
const block = computed(() => {
  if (!rule.value || !['PENDING', 'APPROVED'].includes(rule.value.state)) return ''
  if (detail.value.conflicts.length) return '请定位冲突候选并处理，再刷新核对。'
  if (rule.value.baseVersion !== (detail.value.current?.version ?? 0)) return '发布版本已变化，请核对当前版本并重新送审。'
  if (expired(rule.value)) return '候选已到期，请核对有效期并重新送审。'
  if (!rule.value.passed) return '回归未通过，请修正后重新送审。'
  return ''
})

function refresh() {
  failure.value = ''
  verified.value = false
  load()
}

async function submit(approve) {
  if (saving.value || !note.value.trim() || (!reviewing.value && !publishing.value)) return
  if (approve && (block.value || !verified.value)) return
  const candidate = rule.value
  const publish = publishing.value
  if (!approve || publish) {
    const action = publish ? '确认发布' : '驳回'
    const description = '本企业 · ' + scopeText(candidate) + ' · ' + dimension(candidate)
    const ok = await ElMessageBox.confirm(description, action + '候选规则', {
      confirmButtonText: action, cancelButtonText: '取消', confirmButtonType: publish ? 'primary' : 'danger'
    }).then(() => true, () => false)
    if (!ok) return
  }
  const message = note.value.trim()
  const result = await save(api => publish
    ? api.release({ candidateId: candidate.id, baseVersion: candidate.baseVersion, rollbackTo: null, note: message })
    : api.review(candidate.id, { approve, note: message }))
  if (!result) return
  ElMessage.success(publish ? '已发布 V' + result.version : approve ? '审核已通过' : '候选已驳回')
  emit(publish ? 'published' : 'reviewed', result)
}

onMounted(refresh)
</script>
