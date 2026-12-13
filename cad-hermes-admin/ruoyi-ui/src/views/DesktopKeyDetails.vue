<template>
  <el-dialog v-model="visible" title="授权码详情" width="min(520px, calc(100vw - 32px))" @close="$emit('close')">
    <el-form label-width="84px" v-loading="loading">
      <el-form-item label="授权用户">{{ row.userName || '—' }}</el-form-item>
      <el-form-item label="设备备注">{{ row.label }}</el-form-item>
      <el-form-item label="激活码">
        <el-input v-if="code" :model-value="code" readonly aria-label="激活码" />
        <span v-else-if="failed">激活码读取失败</span>
        <span v-else-if="!loading">旧授权记录未保存可查看的激活码</span>
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button icon="Close" @click="visible = false">关闭</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import request from '@/utils/request'

const props = defineProps({ row: { type: Object, required: true } })
defineEmits(['close'])
const visible = ref(true)
const loading = ref(true)
const failed = ref(false)
const code = ref('')

onMounted(async () => {
  try {
    const result = await request({ url: `/cad/manage/keys/${props.row.id}` })
    code.value = result.data.key
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
})
</script>
