<template>
  <el-drawer v-model="open" title="导入企业资料" size="min(480px, 100%)" append-to-body @closed="reset"
    :show-close="!saving" :close-on-click-modal="!saving" :close-on-press-escape="!saving">
    <el-form label-width="auto" :disabled="saving" @submit.prevent="submit">
      <el-form-item label="原文件" required>
        <el-upload v-model:file-list="files" :accept="extensions.join(',')" :auto-upload="false"
          :limit="1" :disabled="saving" :on-change="checkFile" :on-exceed="showLimit">
          <el-button icon="Upload" :disabled="saving">选择文件</el-button>
          <template #tip>
            <el-text tag="div" type="info" size="small">DWG、DXF、PDF、Word 或 Excel，单份最大 8 MiB</el-text>
          </template>
        </el-upload>
      </el-form-item>
      <el-form-item label="资料类型" required>
        <el-select v-model="form.kind" placeholder="选择资料类型">
          <el-option v-for="(label, value) in sourceKinds" :key="value" :value="value" :label="label" />
        </el-select>
      </el-form-item>
      <el-form-item label="适用系列" required>
        <el-input v-model.trim="form.series" maxlength="64" placeholder="填写本企业的系列名称" />
      </el-form-item>
      <el-form-item label="版次" required>
        <el-input v-model.trim="form.edition" maxlength="64" placeholder="填写原件标注的版次" />
      </el-form-item>
      <el-form-item label="资料状态" required>
        <el-select v-model="form.status" placeholder="选择资料状态">
          <el-option v-for="(label, value) in sourceStatuses" :key="value" :value="value" :label="label" />
        </el-select>
      </el-form-item>
      <el-form-item label="原文位置" required>
        <el-input v-model.trim="form.location" maxlength="500" placeholder="填写页码、条款或图号和分区" />
      </el-form-item>
    </el-form>
    <el-alert v-if="error" type="error" :title="error" :closable="false" />
    <template #footer>
      <el-button icon="Close" :disabled="saving" @click="open = false">取消</el-button>
      <el-button icon="Check" type="primary" :loading="saving" :disabled="!ready" @click="submit">确定</el-button>
    </template>
  </el-drawer>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { importRuleSource, sourceKinds, sourceStatuses } from '@/api/cad/ruleSources'

const open = defineModel({ type: Boolean, required: true })
const emit = defineEmits(['imported'])
const extensions = ['.dwg', '.dxf', '.pdf', '.doc', '.docx', '.xls', '.xlsx']
const files = ref([])
const form = ref({ kind: '', series: '', edition: '', status: '', location: '' })
const saving = ref(false)
const error = ref('')
let requestId

const ready = computed(() => {
  const { kind, series, edition, status, location } = form.value
  return Boolean(files.value[0]?.raw && kind && series && edition && status && location)
})

function reset() {
  files.value = []
  for (const key of Object.keys(form.value)) form.value[key] = ''
}

// 失败后原样重发沿用请求号，换文件或改动字段后重新生成。
watch([form, files], () => {
  requestId = undefined
  error.value = ''
}, { deep: true })

function showLimit() {
  ElMessage.warning('每次只能导入一个文件，请先移除已选文件')
}

function checkFile({ raw }) {
  if (!extensions.some(ext => raw.name.toLowerCase().endsWith(ext))) {
    ElMessage.warning('请选择 DWG、DXF、PDF、Word 或 Excel 文件')
  } else if (raw.size === 0 || raw.size > 8 * 1024 * 1024) {
    ElMessage.warning('文件不能为空，且不能超过 8 MiB')
  } else {
    return
  }
  files.value = []
}

async function submit() {
  if (saving.value || !ready.value) return
  saving.value = true
  error.value = ''
  try {
    requestId ??= crypto.randomUUID()
    const file = files.value[0].raw
    const { code, data, msg } = await importRuleSource(file, form.value, requestId)
    if (code !== 200 || !data?.id) throw new Error('未收到资料编号，请刷新列表核对导入结果')
    open.value = false
    emit('imported', data, file.name, msg)
  } catch (failure) {
    error.value = failure.message || '导入未确认，请核对后重试'
  } finally {
    saving.value = false
  }
}
</script>
