<template>
  <div class="app-container"><desktop-skill-packages v-model="importing" /></div>
</template>

<script setup>
import { ref } from 'vue'
import DesktopSkillPackages from './DesktopSkillPackages.vue'
const importing = ref(false)
</script>
