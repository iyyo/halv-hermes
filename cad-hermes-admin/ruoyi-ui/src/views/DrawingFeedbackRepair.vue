<template>
  <el-text tag="div">修复版本 {{ repair.jobId }}</el-text>
  <el-text tag="div" type="info">归档时间 {{ parseTime(repair.createdAt) }}</el-text>
  <el-table :data="repair.changes" size="small" border max-height="240" empty-text="未检测到检验项变化">
    <el-table-column prop="name" label="检验项" />
    <el-table-column prop="before" label="原图" />
    <el-table-column prop="after" label="修复后" />
  </el-table>
  <template v-if="repair.regression">
    <el-text tag="div">回归结果</el-text>
    <el-input type="textarea" :model-value="repair.regression" readonly :autosize="{ minRows: 1, maxRows: 6 }" />
  </template>
</template>

<script setup>
import { parseTime } from '@/utils/ruoyi'

defineProps({ repair: { type: Object, required: true } })
</script>
