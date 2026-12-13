<template>
  <div class="chat-markdown" v-html="html" />
</template>

<script setup>
import { computed } from 'vue'
import DOMPurify from 'dompurify'
import { Marked, Renderer } from 'marked'

const props = defineProps({ answer: { type: String, required: true } })
const parser = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html({ text }) {
      return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    },
    table(token) {
      return '<div class="chat-markdown-table">' + Renderer.prototype.table.call(this, token) + '</div>'
    }
  }
})
const html = computed(() => DOMPurify.sanitize(parser.parse(props.answer), {
  FORBID_TAGS: ['img', 'input'],
  ALLOWED_URI_REGEXP: /^https?:\/\//i
}))
</script>

<style scoped>
.chat-markdown { white-space: normal; }
.chat-markdown > :deep(:first-child) { margin-top: 0; }
.chat-markdown > :deep(:last-child) { margin-bottom: 0; }
.chat-markdown :deep(.chat-markdown-table), .chat-markdown :deep(pre) { overflow-x: auto; }
.chat-markdown :deep(table) { width: 100%; border-collapse: collapse; }
.chat-markdown :deep(th), .chat-markdown :deep(td) { padding: 6px 10px; text-align: start; border: 1px solid var(--el-border-color-lighter); }
.chat-markdown :deep(th), .chat-markdown :deep(pre) { background: var(--el-fill-color-light); }
.chat-markdown :deep(pre) { padding: 10px 12px; border-radius: 4px; overflow-wrap: normal; }
.chat-markdown :deep(a) { color: var(--el-color-primary); text-decoration: underline; }
.chat-markdown :deep(blockquote) { margin-inline: 0; padding-inline-start: 12px; border-inline-start: 3px solid var(--el-border-color); color: var(--el-text-color-secondary); }
</style>
