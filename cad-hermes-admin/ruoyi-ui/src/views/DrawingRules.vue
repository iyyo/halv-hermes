<template>
  <el-result v-if="!canList" icon="warning" title="无权查看企业知识" />
  <div v-else class="app-container">
    <el-alert v-if="feedbackError" type="error" :title="feedbackError" :closable="false">
      <el-button v-if="canTransfer" icon="Refresh" @click="loadFeedback(feedbackId)">重试</el-button>
      <el-button icon="Close" @click="closeEditor">取消</el-button>
    </el-alert>
    <el-tabs v-model="tab" v-loading="reading">
      <el-tab-pane label="企业资料" name="sources" lazy>
        <DrawingRuleSources @propose="propose" />
      </el-tab-pane>
      <el-tab-pane label="候选规则" name="candidates" lazy>
        <DrawingRuleCandidates ref="candidates" @inspect="inspect" />
      </el-tab-pane>
      <el-tab-pane label="发布历史" name="history" lazy>
        <DrawingRuleHistory :key="historyKey" :initial-scope="publishedScope" @snapshot="inspect($event.candidateId, $event)" />
      </el-tab-pane>
    </el-tabs>
    <DrawingRuleEditor v-if="draft && canPropose()" :key="draft.ticket?.id || draft.source?.id || draft.candidate?.id"
      v-bind="draft" @close="closeEditor" @submitted="submitted" />
    <DrawingRuleReview v-if="selected" :key="selected.id" :id="selected.id" :snapshot="selected.snapshot"
      :can-return="trail.length > 1" @back="trail.pop()" @close="trail = []" @locate="locate"
      @edit="edit" @reviewed="reviewed" @published="published" />
  </div>
</template>

<script setup>
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { checkPermi } from '@/utils/permission'
import { getRuleFeedback, ruleScope } from '@/api/drawingRules'
import { canPropose, resolved, useRuleRead } from './useDrawingRules'
import DrawingRuleSources from './DrawingRuleSources.vue'
import DrawingRuleCandidates from './DrawingRuleCandidates.vue'
import DrawingRuleEditor from './DrawingRuleEditor.vue'
import DrawingRuleReview from './DrawingRuleReview.vue'
import DrawingRuleHistory from './DrawingRuleHistory.vue'

defineOptions({ name: 'CadDrawingRules' })
const route = useRoute()
const router = useRouter()
const canList = computed(() => checkPermi(['cad:rule:list']))
const canTransfer = computed(() => canPropose() && checkPermi(['cad:feedback:manage']))
const tab = ref('sources')
const candidates = ref()
const draft = shallowRef()
const trail = ref([])
const selected = computed(() => trail.value.at(-1))
const historyKey = ref(0)
const publishedScope = shallowRef()
const feedbackId = computed(() => route.name === 'CadDrawingRules' && route.query.feedbackId)
const { value: ticket, loading: reading, error: feedbackError, load: loadFeedback, reset } = useRuleRead(async id => {
  if (!canTransfer.value) throw new Error('缺少查看工单或编辑候选的权限')
  if (typeof id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) {
    throw new Error('工单编号无效')
  }
  const row = await getRuleFeedback(id)
  if (!resolved(row)) throw new Error('仅已解决或已关闭的工单可转入候选')
  return row
})

watch([feedbackId, canTransfer], ([id]) => {
  reset()
  if (draft.value?.ticket) draft.value = undefined
  if (!id || !canList.value) return
  tab.value = 'candidates'
  loadFeedback(id)
}, { immediate: true })

watch(ticket, value => {
  if (value) draft.value = { ticket: value }
})

function closeEditor() {
  draft.value = undefined
  if (feedbackId.value) {
    router.replace({ name: 'CadDrawingRules', query: { ...route.query, feedbackId: undefined } })
  }
}

function propose(source) {
  if (!canPropose() || source.status === 'VOID') return
  tab.value = 'candidates'
  draft.value = { source }
}

function edit(candidate) {
  if (!canPropose()) return
  trail.value = []
  draft.value = { candidate }
}

function inspect(id, snapshot) {
  trail.value = [{ id, snapshot }]
}

function locate(id) {
  const index = trail.value.findIndex(item => item.id === id)
  if (index >= 0) trail.value.splice(index + 1)
  else trail.value.push({ id })
}

async function submitted(candidate) {
  closeEditor()
  tab.value = 'candidates'
  await nextTick()
  candidates.value.search('PENDING')
  inspect(candidate.id)
}

function reviewed(candidate) {
  if (candidate.state === 'APPROVED') candidates.value.search('APPROVED')
  else candidates.value.reload()
  if (trail.value.length > 1) trail.value.pop()
  else if (candidate.state === 'REJECTED' && canPropose()) edit(candidate)
  else trail.value = []
}

function published(release) {
  trail.value = []
  candidates.value.reload()
  publishedScope.value = ruleScope(release)
  historyKey.value++
  tab.value = 'history'
}
</script>
