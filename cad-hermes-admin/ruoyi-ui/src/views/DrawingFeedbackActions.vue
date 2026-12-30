<template>
  <el-button icon="Close" :disabled="saving" @click="emit('close')">关闭</el-button>
  <el-button v-if="activeId" icon="Refresh" :disabled="saving || reading" @click="emit('refresh')">刷新</el-button>
  <el-button v-if="canSubmit" type="primary" icon="Check" :loading="saving"
    :disabled="reading || invalid" @click="emit('submit')">提交</el-button>
  <el-button v-if="resolved(ticket) && canPropose() && router.hasRoute('CadDrawingRules')" type="primary"
    icon="Plus" :disabled="saving || reading || opening" @click="propose">转为候选规则</el-button>
</template>

<script setup>
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { canPropose, resolved } from './useDrawingRules'

const props = defineProps({
  activeId: String, ticket: Object, saving: Boolean, reading: Boolean, canSubmit: Boolean, invalid: Boolean
})
const emit = defineEmits(['close', 'refresh', 'submit'])
const router = useRouter()
const opening = ref(false)

async function propose() {
  if (opening.value || !resolved(props.ticket) || !canPropose()) return
  opening.value = true
  try {
    const failure = await router.push({ name: 'CadDrawingRules', query: { feedbackId: props.ticket.id } })
    if (!failure) emit('close')
  } finally {
    opening.value = false
  }
}
</script>
