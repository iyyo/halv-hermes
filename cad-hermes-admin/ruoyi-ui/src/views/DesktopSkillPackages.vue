<template>
  <el-form inline @submit.prevent="search">
    <el-form-item label="技能名称或标识"><el-input v-model.trim="query.keyword" clearable /></el-form-item>
    <el-form-item label="版本"><el-input v-model.trim="query.version" clearable /></el-form-item>
    <el-form-item label="上架状态"><el-select v-model="query.status" clearable style="width: 140px">
      <el-option label="已上架" value="online" /><el-option label="未上架" value="offline" />
    </el-select></el-form-item>
    <el-form-item><el-button icon="Search" type="primary" native-type="submit">查询</el-button><el-button icon="Refresh" @click="reset">重置</el-button></el-form-item>
  </el-form>
  <div class="admin-list-toolbar">
    <el-button icon="Upload" type="primary" :disabled="busy" @click="open = true">导入技能 ZIP</el-button>
    <el-button icon="Refresh" :disabled="busy" @click="run(load)">刷新</el-button>
  </div>
  <el-table class="mb8" v-loading="busy" :data="visibleRows" empty-text="暂无匹配的技能">
    <el-table-column label="技能" min-width="160">
      <template #default="{ row }">{{ row.manifest.name }}（{{ row.manifest.skillId }}）</template>
    </el-table-column>
    <el-table-column prop="manifest.version" label="版本" width="120" />
    <el-table-column label="状态" width="120">
      <template #default="{ row }">{{ row.online ? '当前版本' : '未上架' }}</template>
    </el-table-column>
    <el-table-column label="操作" width="340">
      <template #default="{ row }">
        <el-button icon="View" link type="primary" @click="detail = row">详情</el-button>
        <el-button icon="DataLine" link type="primary" @click="usageSkill = row.manifest">使用记录</el-button>
        <el-popconfirm :width="260" :title="row.online ? '确认下架此版本？' : '确认应用此版本到桌面端？'" :confirm-button-type="row.online ? 'danger' : 'primary'" :confirm-button-text="row.online ? '下架' : '应用'" cancel-button-text="取消" @confirm="availability(row)">
          <template #reference>
            <el-button :icon="row.online ? 'CircleClose' : 'Upload'" link :type="row.online ? 'danger' : 'primary'" :disabled="busy">
              {{ row.online ? '下架' : '应用此版本' }}
            </el-button>
          </template>
        </el-popconfirm>
      </template>
    </el-table-column>
  </el-table>
  <skill-usage-drawer :skill="usageSkill" @close="usageSkill = null" />
  <el-drawer :model-value="!!detail" title="技能包详情" size="440px" @close="detail = null">
    <el-descriptions v-if="detail" :column="1" border>
      <el-descriptions-item label="中文名称">
        <el-input v-model.trim="displayName" maxlength="120" />
      </el-descriptions-item>
      <el-descriptions-item label="版本">{{ detail.manifest.version }}</el-descriptions-item>
      <el-descriptions-item label="状态">{{ detail.online ? '当前版本' : '未上架' }}</el-descriptions-item>
      <el-descriptions-item label="入库时间">{{ detail.createdAt?.replace('T', ' ') }}</el-descriptions-item>
      <el-descriptions-item label="最低客户端版本">{{ detail.manifest.minClientVersion }}</el-descriptions-item>
      <el-descriptions-item label="宿主工具">{{ detail.manifest.runtime.tools.join('、') || '无' }}</el-descriptions-item>
      <el-descriptions-item label="包大小">{{ detail.sizeBytes.toLocaleString() }} 字节</el-descriptions-item>
      <el-descriptions-item label="SHA-256"><span style="overflow-wrap: anywhere">{{ detail.sha256 }}</span></el-descriptions-item>
    </el-descriptions>
    <template #footer>
      <el-button icon="Close" @click="detail = null">取消</el-button>
      <el-button icon="Check" type="primary" :disabled="busy || !hasChinese(displayName)" @click="saveDisplayName">保存名称</el-button>
    </template>
  </el-drawer>
  <el-drawer v-model="open" title="导入技能 ZIP" size="560px" destroy-on-close
    :close-on-click-modal="!busy" :close-on-press-escape="!busy" :show-close="!busy">
    <skill-zip-preview :file="file" :busy="busy" :recognizing="recognizing" :error="previewError"
      :candidates="candidates" :selected-count="selected.length"
      :scripts="scripts" :official-plugin="officialPlugin" :valid-selection="validSelection"
      @choose="preview" @retry="preview(file)" @select-all="selectAll" />
    <template #footer>
      <div class="zip-footer">
        <span class="zip-footer-status" aria-live="polite">{{ candidates.length ? `已选 ${selected.length} / ${candidates.length} 项` : '' }}</span>
        <el-button icon="Close" :disabled="busy" @click="open = false">取消</el-button>
        <el-button icon="Check" type="primary" :disabled="!canImport" :loading="busy" @click="confirm">确认导入</el-button>
      </div>
    </template>
  </el-drawer>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import request from '@/utils/request'
import SkillUsageDrawer from './SkillUsageDrawer.vue'
import SkillZipPreview from './SkillZipPreview.vue'
import { getTextToCadPreview } from './text-to-cad-preview'

const open = defineModel({ type: Boolean, default: false })
const url = '/cad/manage/skill-packages'
const rows = ref([])
const usageSkill = ref(null)
const query = ref({ keyword: '', version: '', status: '' })
const applied = ref({ ...query.value })
const visibleRows = computed(() => rows.value.filter(row => {
  const spec = row.manifest
  return `${spec.name} ${spec.skillId}`.toLowerCase().includes(applied.value.keyword.toLowerCase())
    && spec.version.includes(applied.value.version)
    && (!applied.value.status || row.online === (applied.value.status === 'online'))
}))
function search() { applied.value = { ...query.value } }
function reset() { query.value = { keyword: '', version: '', status: '' }; search() }
const detail = ref(null)
const displayName = ref('')
const hasChinese = value => /\p{Script=Han}/u.test(value)
watch(detail, row => { displayName.value = row?.manifest.name ?? '' })
const file = ref()
const busy = ref(false)
const recognizing = ref(false)
const previewError = ref('')
let previewRequest
const candidates = ref([])
const scripts = ref([])
const officialPlugin = ref(false)
const selected = computed(() => candidates.value.filter(item => item.selected))
const canImport = computed(() => open.value && !!file.value && !busy.value && !recognizing.value
  && selected.value.length > 0 && selected.value.every(validSelection))
const skillVersion = /^(0|[1-9][0-9]{0,7})(\.(0|[1-9][0-9]{0,7})){2}$/

function validSelection(item) {
  return /^[a-z][a-z0-9-]{0,63}$/.test(item.skillId)
}
async function load() {
  rows.value = (await request({ url })).data
}

async function run(action) {
  if (busy.value) return
  busy.value = true
  try {
    await action()
  } catch {
    // 请求拦截器显示后端错误。
  } finally {
    busy.value = false
  }
}

function resetPreview(next) {
  previewRequest?.abort()
  previewRequest = undefined
  file.value = next
  recognizing.value = false
  previewError.value = ''
  candidates.value = []
  scripts.value = []
  officialPlugin.value = false
}
watch(open, value => { if (!value) resetPreview() }, { flush: 'sync' })
onBeforeUnmount(() => previewRequest?.abort())

function selectAll(value) {
  candidates.value.forEach(item => { item.selected = value && validSelection(item) })
}

function send(zip, path, selections, signal) {
  const data = new FormData()
  data.append('zip', zip)
  if (selections) data.append('selections', JSON.stringify(selections))
  return request({
    url: url + path, method: 'post', data, timeout: 60000, signal, inlineError: !!signal,
    headers: { 'Content-Type': 'multipart/form-data', repeatSubmit: false },
  })
}

async function preview(zip) {
  if (!zip || !open.value || busy.value) return
  resetPreview(zip)
  const controller = new AbortController()
  previewRequest = controller
  recognizing.value = true
  try {
    const { data } = await send(zip, '/preview', undefined, controller.signal)
    const plugin = await getTextToCadPreview(zip)
    if (controller.signal.aborted) return
    officialPlugin.value = !!plugin
    scripts.value = data.scripts
    candidates.value = data.candidates.map(item => {
      const skillId = item.name
      const version = item.manifest?.version
      const defaultSelected = plugin ? item.entry === plugin.defaultEntry : data.candidates.length === 1
      return {
        ...item, skillId, preview: plugin?.previews[item.entry],
        name: item.displayName || item.manifest?.name || plugin?.previews[item.entry]?.[0] || item.name,
        selected: defaultSelected && validSelection({ skillId }),
        version: skillVersion.test(version) ? version : plugin?.version ?? '1.0.0',
        minClientVersion: item.manifest?.minClientVersion ?? '0.0.0',
        tools: (item.manifest?.runtime?.tools ?? []).filter(tool => Object.hasOwn(data.hostTools ?? {}, tool)),
      }
    })
  } catch (error) {
    if (!controller.signal.aborted) previewError.value = error?.message || '请重试或更换 ZIP 文件。'
  } finally {
    if (previewRequest === controller) {
      previewRequest = undefined
      recognizing.value = false
    }
  }
}

function confirm() {
  if (!canImport.value) return
  return run(async () => {
    await send(file.value, '', selected.value.map(({ entry, skillId, version, name, minClientVersion, tools }) =>
      ({ entry, skillId, version, name, minClientVersion, tools })))
    open.value = false
    ElMessage.success('技能已导入，待上架')
    await load()
  })
}

function availability(row) {
  if (!row.online && !hasChinese(row.manifest.name)) {
    detail.value = row
    ElMessage.warning('请先保存中文名称')
    return
  }
  return run(async () => {
    const { skillId, version } = row.manifest
    await request({ url: url + '/' + skillId + '/' + version + '/availability', method: 'put', data: { online: !row.online } })
    await load()
  })
}

function saveDisplayName() {
  const { skillId, version } = detail.value.manifest
  return run(async () => {
    await request({ url: `${url}/${skillId}/${version}/display-name`, method: 'put', data: { name: displayName.value } })
    await load()
    detail.value = null
    ElMessage.success('名称已保存')
  })
}

onMounted(() => run(load))
</script>

<style scoped>
.zip-footer { display: flex; align-items: center; }
.zip-footer-status { flex: 1; text-align: left; font-size: 13px; color: var(--el-text-color-secondary); }
</style>
