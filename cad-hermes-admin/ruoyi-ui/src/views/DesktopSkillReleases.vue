<template>
  <div class="app-container">
    <el-tabs v-model="tab">
      <el-tab-pane label="技能包" name="packages"><desktop-skill-packages v-model="importing" /></el-tab-pane>
      <el-tab-pane label="技能意图路由" name="groups"><desktop-skill-groups /></el-tab-pane>
    </el-tabs>
  </div>
</template>

<script setup>
import { ref } from 'vue'
import DesktopSkillPackages from './DesktopSkillPackages.vue'
import DesktopSkillGroups from './DesktopSkillGroups.vue'
const importing = ref(false)
const tab = ref('packages')
</script>
