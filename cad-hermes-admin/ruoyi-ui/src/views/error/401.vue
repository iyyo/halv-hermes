<template>
  <error-page code="401" heading="无权访问此页面" message="如需访问，请联系管理员开通权限。">
    <el-button icon="Back" plain @click="back">返回上一页</el-button>
  </error-page>
</template>

<script setup>
import ErrorPage from './ErrorPage.vue'
import { useRoute, useRouter } from 'vue-router'

const route = useRoute()
const router = useRouter()

function back() {
  if (route.query.noGoBack) {
    router.push('/')
  } else {
    router.go(-1)
  }
}
</script>
