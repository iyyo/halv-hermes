<template>
  <main class="app-container admin-home">
    <header class="admin-home__heading">
      <h1>管理工作台</h1>
    </header>
    <section v-if="sections.length" class="admin-home__grid" aria-label="管理入口">
      <article v-for="section in sections" :key="section.title" class="admin-home__section" :class="{ 'admin-home__section--featured': section.featured }">
        <h2><el-icon aria-hidden="true"><component :is="section.icon" /></el-icon>{{ section.title }}</h2>
        <RouterLink v-for="entry in section.entries" :key="entry.path" :to="entry.path" class="admin-home__link">
          {{ entry.title }}
          <el-icon aria-hidden="true"><ArrowRight /></el-icon>
        </RouterLink>
      </article>
    </section>
    <el-empty v-else description="暂无可访问的管理模块" />
  </main>
</template>

<script setup>
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { ArrowRight, Monitor, Setting, DataAnalysis, Tools } from '@element-plus/icons-vue'
import usePermissionStore from '@/store/modules/permission'

const router = useRouter()
const permission = usePermissionStore()
const modules = [
  { title: '桌面端', icon: Monitor, featured: true, paths: ['/desktop-management'] },
  { title: '系统管理', icon: Setting, paths: ['/system/user', '/system/role', '/system/menu', '/system/config'] },
  { title: '系统监控', icon: DataAnalysis, paths: ['/monitor/online', '/monitor/job', '/monitor/server'] },
  { title: '系统工具', icon: Tools, paths: ['/tool/build', '/tool/gen', '/tool/swagger'] },
]

const sections = computed(() => {
  if (!permission.addRoutes.length) return []
  const routes = new Map(router.getRoutes().map(route => [route.path, route]))
  return modules.map(({ title, icon, featured, paths }) => ({
    title,
    icon,
    featured,
    entries: paths.flatMap(path => {
      const route = routes.get(path)
      return route?.meta.title ? [{ path, title: route.meta.title }] : []
    }),
  })).filter(section => section.entries.length)
})
</script>
