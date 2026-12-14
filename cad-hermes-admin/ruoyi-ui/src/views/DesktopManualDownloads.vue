<template>
  <el-table v-loading="loading" :data="downloads" empty-text="暂无手动安装包">
    <el-table-column prop="version" label="版本" min-width="130" />
    <el-table-column label="安装方式" width="180">
      <template #default>未签名手动安装，无自动更新</template>
    </el-table-column>
    <el-table-column label="文件大小" width="110">
      <template #default="{ row }">{{ (row.sizeBytes / 1048576).toFixed(1) }} MiB</template>
    </el-table-column>
    <el-table-column prop="sha256" label="SHA-256" min-width="320" />
    <el-table-column label="安装包" width="150">
      <template #default="{ row }">
        <el-link :href="row.url" type="primary">下载 Windows x64</el-link>
      </template>
    </el-table-column>
  </el-table>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import request from '@/utils/request'

const downloads = ref([])
const loading = ref(false)

onMounted(async () => {
  loading.value = true
  try {
    const response = await request({ url: '/cad/manage/manual-downloads', method: 'get' })
    downloads.value = response.data
  } finally {
    loading.value = false
  }
})
</script>
