<template>
  <div class="app-container">
    <el-tabs v-model="tab" class="admin-list-tabs" @tab-change="resetQuery">
      <el-tab-pane label="授权码管理" name="keys" />
      <el-tab-pane label="安装包管理" name="releases" />
      <el-tab-pane v-if="userStore.roles.includes('admin')" label="手动下载" name="manual-downloads" />
      <el-tab-pane label="模型管理" name="models" />
      <el-tab-pane label="AI 对话日志" name="chat" />
      <el-tab-pane label="图纸记录" name="drawings" />
      <el-tab-pane v-if="userStore.roles.includes('admin')" label="积分管理" name="points" />
    </el-tabs>
    <el-form v-if="queryLabels[tab]" inline @submit.prevent="search">
      <el-form-item :label="queryLabels[tab]">
        <el-input v-model.trim="keyword" clearable />
      </el-form-item>
      <el-form-item>
        <el-button type="primary" icon="Search" native-type="submit">查询</el-button>
        <el-button icon="Refresh" @click="resetQuery">重置</el-button>
      </el-form-item>
    </el-form>
    <desktop-model-management v-if="tab === 'models'" :applied-keyword="appliedKeyword" />
    <desktop-manual-downloads v-else-if="tab === 'manual-downloads'" />
    <desktop-activity v-else-if="tab === 'chat' || tab === 'drawings'" :key="tab" :kind="tab" />
    <desktop-points v-else-if="tab === 'points'" />
    <template v-else>
    <div class="admin-list-toolbar">
      <el-button :icon="tab === 'keys' ? 'Plus' : 'Upload'" type="primary" @click="openCreate">{{ tab === 'keys' ? '新增授权码' : '上传安装包' }}</el-button>
    </div>
    <el-drawer v-model="keyDrawer" :title="editingId ? '编辑设备备注' : '新增授权码'" size="440px">
    <el-form label-width="90px" @submit.prevent="saveKey">
      <el-form-item v-if="!editingId" label="授权用户">
        <el-select v-model="userId" filterable placeholder="选择用户" style="width: 220px">
          <el-option v-for="user in users" :key="user.userId" :label="user.nickName + '（' + user.userName + '）'" :value="user.userId" />
        </el-select>
      </el-form-item>
      <el-form-item label="设备备注">
        <el-input v-model.trim="label" maxlength="100" />
      </el-form-item>
      <el-form-item v-if="!editingId" label="授权期限">
        <el-select v-model="years" style="width: 160px">
          <el-option label="永久" value="permanent" />
          <el-option v-for="year in [1, 2, 3, 5, 10]" :key="year" :label="year + ' 年'" :value="year" />
        </el-select>
      </el-form-item>
    </el-form>
      <template #footer>
        <el-button icon="Close" @click="keyDrawer = false">取消</el-button>
        <el-button icon="Check" type="primary" :disabled="!label || (!editingId && !userId)" :loading="issuing" @click="saveKey">{{ editingId ? '保存' : '生成激活码' }}</el-button>
      </template>
    </el-drawer>
    <el-dialog v-model="showKey" title="保存激活码" width="520px" @closed="issuedKey = ''">
      <p>首次在 Windows 桌面端使用后会绑定该电脑。</p>
      <el-input :model-value="issuedKey" readonly />
    </el-dialog>
    <el-table v-if="tab === 'keys'" v-loading="loading" :data="visibleRows" :empty-text="appliedKeyword ? '未找到匹配的授权码' : '暂无授权码'" row-key="id">
      <el-table-column prop="userName" label="授权用户" />
      <el-table-column prop="label" label="设备备注" />
      <el-table-column prop="deviceFingerprint" label="已绑定设备" min-width="180">
        <template #default="{ row }">{{ row.deviceFingerprint ? row.deviceFingerprint.slice(0, 12) + '…' : '待激活' }}</template>
      </el-table-column>
      <el-table-column prop="expiresAt" label="到期时间" min-width="160">
        <template #default="{ row }">{{ row.expiresAt || '永久' }}</template>
      </el-table-column>
      <el-table-column label="状态" min-width="90">
        <template #default="{ row }">
          <el-tag v-if="row.revoked" type="info" size="small">已停用</el-tag>
          <el-tag v-else-if="row.expiresAt && new Date(row.expiresAt) <= new Date()" type="warning" size="small">已过期</el-tag>
          <el-tag v-else type="success" size="small">可用</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="300">
        <template #default="{ row }">
          <el-button icon="View" link type="primary" @click="detailRow = row">详情</el-button>
          <el-button icon="Edit" class="desktop-key-edit" link type="primary" @click="openEdit(row)">编辑</el-button>
          <el-popconfirm v-if="!row.revoked" title="停用后桌面端将无法访问，继续吗？" confirm-button-type="danger" confirm-button-text="停用" cancel-button-text="取消" @confirm="revokeKey(row.id)">
            <template #reference><el-button icon="CircleClose" link type="danger">停用</el-button></template>
          </el-popconfirm>
          <el-popconfirm title="删除后无法恢复，已绑定设备将失去该授权。确认删除？" confirm-button-text="删除" cancel-button-text="取消" confirm-button-type="danger" width="250" @confirm="deleteKey(row.id)">
            <template #reference><el-button icon="Delete" link type="danger" :disabled="loading">删除</el-button></template>
          </el-popconfirm>
        </template>
      </el-table-column>
    </el-table>
    <desktop-key-details v-if="detailRow" :row="detailRow" @close="detailRow = null" />
    <desktop-release-drawer v-model="releaseDrawer" @published="refreshReleases" />
    <desktop-release-table v-if="tab === 'releases'" v-loading="loading" :rows="visibleRows"
      :filtered="Boolean(appliedKeyword)" @changed="loadReleases" />
    <pagination v-show="filteredRows.length > 0" :total="filteredRows.length" v-model:page="page" v-model:limit="limit" />
    </template>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import request from '@/utils/request'
import useUserStore from '@/store/modules/user'
import DesktopKeyDetails from './DesktopKeyDetails.vue'
import DesktopActivity from './DesktopActivity.vue'
import DesktopManualDownloads from './DesktopManualDownloads.vue'
import DesktopModelManagement from './DesktopModelManagement.vue'
import DesktopReleaseDrawer from './DesktopReleaseDrawer.vue'
import DesktopReleaseTable from './DesktopReleaseTable.vue'
import DesktopPoints from './DesktopPoints.vue'

const userStore = useUserStore()
const label = ref('')
const users = ref([])
const userId = ref(null)
const years = ref('permanent')
const issuedKey = ref('')
const showKey = ref(false)
const issuing = ref(false)
const keys = ref([])
const releases = ref([])
const tab = ref('keys')
const queryLabels = {
  keys: '用户或设备备注',
  releases: '版本号',
  models: '模型名称或标识',
}
const keyword = ref('')
const appliedKeyword = ref('')
const page = ref(1)
const limit = ref(10)
const loading = ref(false)
const keyDrawer = ref(false)
const releaseDrawer = ref(false)
const editingId = ref(null)
const detailRow = ref(null)

const filteredRows = computed(() => {
  const isKeys = tab.value === 'keys'
  const rows = isKeys ? keys.value : releases.value
  return rows.filter(row => {
    const values = isKeys ? [row.userName, row.label] : [row.version]
    return values.some(value => value?.toLowerCase().includes(appliedKeyword.value))
  })
})
const visibleRows = computed(() => filteredRows.value.slice((page.value - 1) * limit.value, page.value * limit.value))

function search() {
  appliedKeyword.value = keyword.value.toLowerCase()
  page.value = 1
}

function resetQuery() {
  keyword.value = ''
  search()
}

function openCreate() {
  if (tab.value === 'keys') {
    editingId.value = null
    label.value = ''
    userId.value = null
    years.value = 'permanent'
    keyDrawer.value = true
    loadUsers()
  } else {
    releaseDrawer.value = true
  }
}

function openEdit(row) {
  editingId.value = row.id
  label.value = row.label
  keyDrawer.value = true
}

async function loadKeys() {
  keys.value = (await request({ url: '/cad/manage/keys' })).data
}

async function loadUsers() {
  const result = await request({ url: '/system/user/list', params: { pageNum: 1, pageSize: 500 } })
  users.value = result.rows.filter(user => user.status === '0')
}

async function loadReleases() {
  releases.value = (await request({ url: '/cad/manage/releases' })).data
}

async function saveKey() {
  if (!label.value || (!editingId.value && !userId.value) || issuing.value) return
  issuing.value = true
  try {
    if (editingId.value) {
      await request({ url: '/cad/manage/keys/' + editingId.value, method: 'put', data: { label: label.value } })
    } else {
      const result = await request({
        url: '/cad/manage/keys', method: 'post',
        data: { userId: userId.value, label: label.value, years: years.value === 'permanent' ? null : years.value }
      })
      issuedKey.value = result.data.key
      showKey.value = true
    }
    keyDrawer.value = false
    await loadKeys()
    resetQuery()
  } finally {
    issuing.value = false
  }
}

async function revokeKey(id) {
  await request({ url: '/cad/manage/keys/' + id, method: 'delete' })
  await loadKeys()
}

async function deleteKey(id) {
  if (loading.value) return
  loading.value = true
  try {
    await request({ url: `/cad/manage/keys/${id}/record`, method: 'delete' })
    keys.value = keys.value.filter(key => key.id !== id)
    if (tab.value === 'keys') {
      page.value = Math.min(page.value, Math.max(1, Math.ceil(filteredRows.value.length / limit.value)))
    }
    ElMessage.success('授权码已删除')
  } finally {
    loading.value = false
  }
}

async function refreshReleases() {
  await loadReleases()
  resetQuery()
}

onMounted(async () => {
  loading.value = true
  try {
    await Promise.allSettled([loadKeys(), loadReleases()])
  } finally {
    loading.value = false
  }
})
</script>
