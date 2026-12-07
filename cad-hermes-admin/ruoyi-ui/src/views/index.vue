<template>
  <main class="app-container">
    <h2>{{ title }}</h2>
  </main>
</template>

<script setup>
const title = import.meta.env.VITE_APP_TITLE
</script>
