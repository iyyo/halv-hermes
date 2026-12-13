<template>
  <div class="zip-file">
    <el-icon class="file-icon" aria-hidden="true"><Document /></el-icon>
    <div class="file-info">
      <div class="file-name" :title="file?.name">{{ file?.name || '请选择 ZIP 文件' }}</div>
      <div class="secondary">{{ file ? fileSize + ' · ZIP 文件' : 'ZIP 最大 64 MiB，解压后最大 128 MiB' }}</div>
    </div>
    <input ref="picker" type="file" accept=".zip,application/zip" hidden @change="changeFile" />
    <el-button icon="Upload" :disabled="busy" @click="picker?.click()">{{ file ? '更换文件' : '选择文件' }}</el-button>
  </div>

  <div v-if="recognizing" class="preview-status" role="status">
    <el-icon class="is-loading"><Loading /></el-icon> 正在识别技能…
  </div>
  <div v-else-if="error" class="preview-status failed" role="alert">
    <div><strong>识别失败</strong><div class="secondary">{{ error }}</div></div>
    <el-button icon="Refresh" :disabled="busy" @click="$emit('retry')">重试</el-button>
  </div>

  <template v-if="candidates.length">
    <el-alert v-if="scripts.length" type="warning" :closable="false" show-icon title="脚本仅保留在原始 ZIP">
      <details>
        <summary>查看 {{ scripts.length }} 个脚本路径</summary>
        <ul class="script-paths"><li v-for="path in scripts" :key="path">{{ path }}</li></ul>
      </details>
    </el-alert>
    <div class="selection-bar">
      <el-checkbox :disabled="busy || !selectableCount" :model-value="selectableCount > 0 && selectedCount === selectableCount"
        :indeterminate="selectedCount > 0 && selectedCount < selectableCount"
        @change="$emit('select-all', $event)">全选</el-checkbox>
      <span class="secondary">{{ officialPlugin ? `Codex 插件 · ${candidates.length} 个技能` : `识别到 ${candidates.length} 个技能` }}</span>
    </div>
    <p v-if="officialPlugin" class="secondary plugin-hint">默认勾选 CAD 建模与检查，其他技能可按需勾选。</p>
    <section v-for="item in candidates" :key="item.entry" class="skill-row" :class="{ selected: item.selected }">
      <el-checkbox v-model="item.selected" :disabled="busy || !validSelection(item)" class="skill-title">
        {{ item.preview?.[0] || item.name || item.entry }}
      </el-checkbox>
      <p v-if="!validSelection(item)" class="skill-summary">SKILL.md 的 name 须以小写字母开头，最多 64 字符，仅支持小写字母、数字和连字符。</p>
      <p v-if="item.preview || item.description" class="skill-summary brief">
        {{ item.preview?.[1] || item.description }}
      </p>
      <details class="skill-details">
        <summary>原文与路径</summary>
        <div class="original">
          <code>{{ item.entry }}</code>
          <p v-if="item.preview">{{ item.preview[1] }}</p>
          <p v-if="item.description">{{ item.description }}</p>
        </div>
      </details>
    </section>
  </template>
</template>

<script setup>
import { computed, ref } from 'vue'
import { Document, Loading } from '@element-plus/icons-vue'

const props = defineProps({
  file: File,
  busy: Boolean,
  recognizing: Boolean,
  error: String,
  candidates: Array,
  selectedCount: Number,
  scripts: Array,
  officialPlugin: Boolean,
  validSelection: Function,
})
const emit = defineEmits(['choose', 'retry', 'select-all'])
const picker = ref(null)
const selectableCount = computed(() => props.candidates.filter(props.validSelection).length)
const fileSize = computed(() => {
  const bytes = props.file?.size ?? 0
  if (bytes < 1024) return `${bytes} B`
  return bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MiB` : `${Math.ceil(bytes / 1024)} KiB`
})

function changeFile(event) {
  const input = event.target
  if (input.files[0]) emit('choose', input.files[0])
  input.value = ''
}
</script>

<style scoped>
.zip-file, .selection-bar, .preview-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.zip-file, .preview-status {
  padding: 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: var(--el-border-radius-base);
  background: var(--el-fill-color-light);
}
.file-icon {
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: var(--el-border-radius-base);
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-size: 18px;
}
.file-info { flex: 1; min-width: 0; }
.preview-status { justify-content: flex-start; margin-top: 12px; color: var(--el-text-color-regular); }
.preview-status.failed { justify-content: space-between; background: var(--el-color-danger-light-9); }
.failed strong { color: var(--el-color-danger); }
.file-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  margin-bottom: 4px;
}
.secondary, .skill-details { color: var(--el-text-color-secondary); font-size: 13px; }
.selection-bar { margin: 12px 10px 0; }
.plugin-hint { margin: 0 10px 8px; line-height: 1.5; }
.skill-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
  gap: 2px 12px;
  border: 1px solid transparent;
  border-bottom-color: var(--el-border-color-lighter);
  padding: 7px 9px;
}
.skill-row.selected {
  border-color: var(--el-color-primary-light-7);
  border-radius: var(--el-border-radius-base);
  background: var(--el-color-primary-light-9);
}
.skill-title { height: auto; font-weight: 600; max-width: 100%; }
.skill-title :deep(.el-checkbox__label) { white-space: normal; overflow-wrap: anywhere; }
.skill-summary {
  grid-column: 1;
  margin: 0 0 0 22px;
  color: var(--el-text-color-regular);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.brief { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.skill-details { grid-area: 1 / 2; line-height: 20px; }
.skill-details[open] { grid-area: auto / 1 / auto / -1; margin-left: 22px; }
summary { cursor: pointer; }
.original, .script-paths { overflow-wrap: anywhere; }
.original { margin-top: 6px; white-space: pre-wrap; }
.original p { margin: 4px 0 0; }
</style>
