<template>
  <main class="error-page">
    <section class="error-page__panel" aria-labelledby="error-heading">
      <span class="error-page__code">{{ code }}</span>
      <h1 id="error-heading">{{ heading }}</h1>
      <p>{{ message }}</p>
      <div class="error-page__actions">
        <el-button icon="House" tag="router-link" to="/index" type="primary">返回首页</el-button>
        <slot />
      </div>
    </section>
  </main>
</template>

<script setup>
defineProps({
  code: { type: String, required: true },
  heading: { type: String, required: true },
  message: { type: String, required: true }
})
</script>

<style scoped>
.error-page {
  display: grid;
  place-items: center;
  min-height: 100dvh;
  padding: 24px;
  background: var(--el-bg-color-page);
}

.error-page__panel {
  width: min(100%, 448px);
  padding: clamp(24px, 5vw, 40px);
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 12px;
  background: var(--el-bg-color);
  color: var(--el-text-color-primary);
}

.error-page__code {
  font-size: 14px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--el-text-color-secondary);
}

h1 {
  margin: 12px 0 8px;
  font-size: 24px;
}

p {
  margin: 0;
  color: var(--el-text-color-regular);
  line-height: 1.6;
}

.error-page__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 24px;
}

.error-page__actions :deep(.el-button + .el-button) {
  margin-inline-start: 0;
}
</style>
