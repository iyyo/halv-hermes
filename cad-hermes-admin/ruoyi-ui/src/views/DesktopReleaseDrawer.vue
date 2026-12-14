<template>
  <el-drawer v-model="open" title="上传 Windows 安装包" size="480px" :show-close="!publishing"
    :close-on-click-modal="!publishing" :close-on-press-escape="!publishing" @open="reset">
    <el-form label-width="120px" @submit.prevent="publishRelease">
      <el-form-item label="版本号">
        <el-input v-model.trim="version" :disabled="publishing" placeholder="1.0.0" />
      </el-form-item>
      <el-form-item label="安装包">
        <el-upload v-model:file-list="files" accept=".exe" :auto-upload="false" :limit="1" :disabled="publishing">
          <el-button icon="Upload" :disabled="publishing">选择 EXE</el-button>
          <template #tip><div class="el-upload__tip">Windows EXE 安装包，最大 1 GB</div></template>
        </el-upload>
      </el-form-item>
      <el-form-item v-if="publishing" label="上传进度">
        <el-progress :percentage="progress" style="width: 100%" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button icon="Close" :disabled="publishing" @click="open = false">取消</el-button>
      <el-button icon="Upload" type="primary" :disabled="!version || !files.length" :loading="publishing" @click="publishRelease">
        上传并上架
      </el-button>
    </template>
  </el-drawer>
</template>

<script setup>
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import request from '@/utils/request'

const open = defineModel({ type: Boolean, required: true })
const emit = defineEmits(['published'])
const version = ref('')
const files = ref([])
const progress = ref(0)
const publishing = ref(false)

function reset() {
  version.value = ''
  files.value = []
  progress.value = 0
}

async function publishRelease() {
  const installer = files.value[0]?.raw
  if (publishing.value || !version.value || !installer) return
  if (!/\.exe$/i.test(installer.name) || installer.size === 0 || installer.size > 1024 ** 3) {
    ElMessage.error('请选择大小不超过 1 GB 的 Windows EXE 安装包')
    return
  }
  const data = new FormData()
  data.append('version', version.value)
  data.append('installer', installer)
  progress.value = 0
  publishing.value = true
  try {
    await request({
      url: '/cad/manage/releases', method: 'post', data, timeout: 0,
      headers: { 'Content-Type': 'multipart/form-data', repeatSubmit: false },
      onUploadProgress: ({ loaded, total }) => {
        if (total) progress.value = Math.min(100, Math.round(loaded * 100 / total))
      }
    })
    ElMessage.success('安装包已上架')
    open.value = false
    emit('published')
  } finally {
    publishing.value = false
  }
}
</script>
