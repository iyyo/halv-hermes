<template>
  <el-form inline>
    <el-form-item label="用户">
      <el-select v-model="userId" filterable remote :remote-method="searchUsers" :loading="searching"
        placeholder="按登录名搜索" style="width: 220px" :disabled="saving" @change="load">
        <el-option v-for="user in users" :key="user.userId" :label="`${user.nickName}（${user.userName}）`" :value="user.userId" />
      </el-select>
    </el-form-item>
    <el-form-item v-if="account" label="可用积分">{{ account.balance }}</el-form-item>
    <el-form-item>
      <el-button v-if="account" icon="Edit" @click="dialog = true">调整积分</el-button>
      <el-button v-if="userId" icon="Refresh" :loading="loading" @click="load">刷新</el-button>
    </el-form-item>
  </el-form>
  <el-table v-loading="loading" :data="account?.pointsHistory ?? []" :empty-text="userId ? '暂无积分记录' : '请选择用户'">
    <el-table-column prop="createdAt" label="时间" min-width="180">
      <template #default="{ row }">{{ parseTime(row.createdAt) }}</template>
    </el-table-column>
    <el-table-column prop="description" label="说明" min-width="200" />
    <el-table-column label="积分变动" width="120">
      <template #default="{ row }">{{ row.delta > 0 ? '+' : '' }}{{ row.delta }}</template>
    </el-table-column>
    <el-table-column prop="balanceAfter" label="变动后余额" width="120" />
  </el-table>
  <el-dialog v-model="dialog" title="调整积分" width="min(440px, calc(100vw - 32px))" :close-on-click-modal="false">
    <el-form label-width="80px" @submit.prevent="save">
      <el-form-item label="积分变动"><el-input-number v-model="delta" :precision="0" :min="-2147483648" :max="2147483647" /></el-form-item>
      <el-form-item label="原因"><el-input v-model.trim="description" maxlength="200" /></el-form-item>
    </el-form>
    <template #footer>
      <el-button icon="Close" :disabled="saving" @click="dialog = false">取消</el-button>
      <el-button icon="Check" type="primary" :disabled="!delta || !description" :loading="saving" @click="save">确认调分</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref } from 'vue'
import request from '@/utils/request'
import { parseTime } from '@/utils/ruoyi'

const users = ref([])
const searching = ref(false)
const userId = ref(null)
const account = ref(null)
const delta = ref(0)
const description = ref('')
const dialog = ref(false)
const loading = ref(false)
const saving = ref(false)
let revision = 0
let searchRevision = 0

async function searchUsers(keyword) {
  const current = ++searchRevision
  searching.value = true
  try {
    const result = await request({ url: '/system/user/list', params: { userName: keyword.trim(), pageNum: 1, pageSize: 30 } })
    if (current === searchRevision) users.value = result.rows
  } catch {
    if (current === searchRevision) users.value = []
  } finally {
    if (current === searchRevision) searching.value = false
  }
}

async function load() {
  const current = ++revision
  const id = userId.value
  account.value = null
  loading.value = true
  try {
    const result = await request({ url: `/cad/manage/points/${id}` })
    if (current === revision) account.value = result.data
  } catch {
    // The shared request client reports the server error.
  } finally {
    if (current === revision) loading.value = false
  }
}

async function save() {
  if (saving.value || !delta.value || !description.value) return
  saving.value = true
  try {
    await request({ url: `/cad/manage/points/${userId.value}/adjustments`, method: 'post',
      data: { delta: delta.value, description: description.value } })
    dialog.value = false
    delta.value = 0
    description.value = ''
    await load()
  } catch {
    // The shared request client reports the server error.
  } finally {
    saving.value = false
  }
}
</script>
