<template>
  <el-space direction="vertical" alignment="start">
    <el-text>气泡 {{ String(balloon.number).padStart(2, '0') }} {{ balloon.problem }}</el-text>
    <el-text>{{ balloon.operation }} · {{ balloon.mode === 'hole' ? '逐孔' : '按组' }} · 修订 {{ balloon.revision }}</el-text>
    <el-text>特性 ID {{ balloon.itemId }}</el-text>
    <el-text v-if="holeId">孔实例 {{ holeId }}</el-text>
  </el-space>
</template>

<script setup>
defineProps({
  balloon: { type: Object, required: true },
  holeId: String,
})
</script>
