<template>
  <el-table :data="rows" :empty-text="filtered ? '未找到匹配的版本' : '暂无已发布版本'" row-key="version">
    <el-table-column prop="version" label="版本" min-width="100" />
    <el-table-column prop="author" label="作者" min-width="100" show-overflow-tooltip>
      <template #default="{ row }">{{ row.author || '未记录' }}</template>
    </el-table-column>
    <el-table-column prop="publishedAt" label="上架时间" min-width="168">
      <template #default="{ row }">{{ formatTime(row.publishedAt) }}</template>
    </el-table-column>
    <el-table-column prop="offlineAt" label="下架时间" min-width="168">
      <template #default="{ row }">{{ formatTime(row.offlineAt) }}</template>
    </el-table-column>
    <el-table-column label="状态" width="90">
      <template #default="{ row }">
        <el-tag :type="row.online ? 'success' : 'info'" size="small">{{ row.online ? '已上架' : '已下架' }}</el-tag>
      </template>
    </el-table-column>
    <el-table-column label="安装包" min-width="135">
      <template #default="{ row }">
        <el-link icon="Download" type="primary" :href="downloadUrl(row.installerUrl)" download :underline="'never'">下载</el-link>
        <span class="release-size">{{ (row.sizeBytes / 1048576).toFixed(1) }} MB</span>
      </template>
    </el-table-column>
    <el-table-column label="操作" width="100">
      <template #default="{ row }">
        <el-popconfirm :title="row.online ? '下架后下载页将隐藏此安装包。确认下架？' : '确认重新上架此安装包？'"
          width="240" :confirm-button-type="row.online ? 'danger' : 'primary'" :confirm-button-text="row.online ? '下架' : '上架'" cancel-button-text="取消" @confirm="changeAvailability(row)">
          <template #reference>
            <el-button :icon="row.online ? 'CircleClose' : 'Upload'" link :type="row.online ? 'danger' : 'primary'" :loading="pending === row.version" :disabled="Boolean(pending)">
              {{ row.online ? '下架' : '上架' }}
            </el-button>
          </template>
        </el-popconfirm>
      </template>
    </el-table-column>
  </el-table>
</template>

<script setup>
import { ref } from 'vue'
import { parseTime } from '@/utils/ruoyi'
import request from '@/utils/request'

defineProps({ rows: Array, filtered: Boolean })
const emit = defineEmits(['changed'])
const pending = ref('')

function downloadUrl(value) {
  const url = new URL(value, window.location.origin)
  return url.hostname === window.location.hostname && url.pathname.startsWith('/profile/desktop-installers/')
    ? url.pathname
    : value
}

function formatTime(value) {
  return value ? parseTime(new Date(value)) : '—'
}

async function changeAvailability(row) {
  if (pending.value) return
  const online = !row.online
  pending.value = row.version
  try {
    await request({ url: `/cad/manage/releases/${row.version}/availability`, method: 'put', data: { online } })
    ElMessage.success(online ? '版本已上架' : '版本已下架')
    emit('changed')
  } finally {
    pending.value = ''
  }
}
</script>

<style scoped>
.release-size {
  margin-inline-start: 8px;
  color: var(--el-text-color-secondary);
}
</style>
