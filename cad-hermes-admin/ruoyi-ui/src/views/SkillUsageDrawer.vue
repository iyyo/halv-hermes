<template>
  <el-drawer :model-value="!!skill" title="技能使用记录" size="760px" @close="$emit('close')">
    <template v-if="skill">
      <p>{{ skill.name }} · {{ skill.version }}</p>
      <el-form inline @submit.prevent="search">
        <el-form-item label="用户">
          <el-select v-model="user" class="usage-user-select" clearable filterable remote
            placeholder="全部用户" :remote-method="loadUsers" :loading="usersLoading"
            @visible-change="visible => { if (visible) loadUsers('') }">
            <el-option v-for="option in users" :key="option.userId" :value="option.userName"
              :label="option.nickName && option.nickName !== option.userName ? option.nickName + '（' + option.userName + '）' : option.userName" />
          </el-select>
        </el-form-item>
        <el-form-item><el-button icon="Search" type="primary" native-type="submit">查询</el-button></el-form-item>
      </el-form>
      <el-table v-loading="loading" :data="rows" empty-text="暂无使用记录">
        <el-table-column prop="userName" label="用户" />
        <el-table-column prop="version" label="实际版本" />
        <el-table-column label="调用入口" min-width="180">
          <template #default="{ row }">{{ row.groupId ? '语义路由 · ' + row.groupId + ' · 修订 ' + row.groupRevision : '手动技能调用' }}</template>
        </el-table-column>
        <el-table-column prop="usedAt" label="调用时间" min-width="180" />
      </el-table>
      <pagination v-show="total > 0" :total="total" v-model:page="page" v-model:limit="limit" @pagination="load" />
    </template>
  </el-drawer>
</template>

<script setup>
import { onUnmounted, ref, watch } from 'vue'
import request from '@/utils/request'
const props = defineProps({ skill: Object })
defineEmits(['close'])
const user = ref('')
const appliedUser = ref('')
const users = ref([])
const usersLoading = ref(false)
const rows = ref([])
const total = ref(0)
const page = ref(1)
const limit = ref(10)
const loading = ref(false)
let usersRequest
let usageRequest

async function loadUsers(keyword) {
  usersRequest?.abort()
  const controller = new AbortController()
  usersRequest = controller
  usersLoading.value = true
  try {
    const result = await request({ url: '/system/user/list', signal: controller.signal, params: {
      userName: keyword.trim(), pageNum: 1, pageSize: 50,
    } })
    if (!controller.signal.aborted) users.value = result.rows
  } catch {
    if (!controller.signal.aborted) users.value = []
  } finally {
    if (usersRequest === controller) usersLoading.value = false
  }
}

function search() {
  appliedUser.value = user.value || ''
  page.value = 1
  void load()
}

async function load() {
  usageRequest?.abort()
  if (!props.skill) return
  const controller = new AbortController()
  usageRequest = controller
  loading.value = true
  try {
    const { data } = await request({ url: '/cad/manage/skill-usage', signal: controller.signal, params: {
      skillId: props.skill.skillId, version: props.skill.version, user: appliedUser.value, page: page.value, limit: limit.value,
    } })
    if (controller.signal.aborted) return
    rows.value = data.rows
    total.value = data.total
  } catch {
    if (!controller.signal.aborted) {
      rows.value = []
      total.value = 0
    }
  } finally {
    if (usageRequest === controller) loading.value = false
  }
}
watch(() => props.skill, () => {
  user.value = ''
  rows.value = []
  total.value = 0
  search()
}, { immediate: true })
onUnmounted(() => {
  usersRequest?.abort()
  usageRequest?.abort()
})
</script>

<style scoped>
.usage-user-select { width: 210px; }
</style>
