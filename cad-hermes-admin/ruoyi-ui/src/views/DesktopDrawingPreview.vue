<template>
  <div>
    <p v-if="!region">图元预览 · 毫米</p>
    <canvas v-if="shapes.length" ref="canvas" width="1200" height="900"
      :aria-label="region ? '端视图圈选位置' : '图纸图元预览'" role="img" />
    <el-empty v-else description="没有可预览的图元" />
  </div>
</template>

<script setup>
import { computed, ref, watchPostEffect } from 'vue'

const props = defineProps({ operations: { type: Array, required: true }, region: Object })
const canvas = ref(null)
const finite = value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e9
const point = value => Array.isArray(value) && value.length === 2 && value.every(finite)
const shapes = computed(() => props.operations.slice(0, 2000).flatMap(operation => {
  if (operation?.type === 'circle' && point(operation.center) && finite(operation.radius) && operation.radius > 0) {
    const [x, y] = operation.center
    const r = operation.radius
    return [{ ...operation, bounds: [[x - r, y - r], [x + r, y + r]] }]
  }
  if (operation?.type === 'dimension' && point(operation.start) && point(operation.end)
      && finite(operation.offset) && ['x', 'y'].includes(operation.axis)) {
    const [a, b] = [operation.start, operation.end]
    const horizontal = operation.axis === 'x'
    const c = horizontal ? [a[0], operation.offset] : [operation.offset, a[1]]
    const d = horizontal ? [b[0], operation.offset] : [operation.offset, b[1]]
    return [{ ...operation, bounds: [a, b, c, d] }]
  }
  return []
}))

watchPostEffect(() => {
  const element = canvas.value
  if (!element || !shapes.value.length) return
  const ctx = element.getContext('2d')
  if (!ctx) return
  const points = shapes.value.flatMap(shape => shape.bounds)
  const minX = Math.min(...points.map(p => p[0]))
  const maxX = Math.max(...points.map(p => p[0]))
  const minY = Math.min(...points.map(p => p[1]))
  const maxY = Math.max(...points.map(p => p[1]))
  const scale = Math.min(1000 / Math.max(maxX - minX, 1), 700 / Math.max(maxY - minY, 1))
  const project = ([x, y]) => [600 + (x - (minX + maxX) / 2) * scale, 450 - (y - (minY + maxY) / 2) * scale]
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, element.width, element.height)
  ctx.lineWidth = props.region ? 10 : 2
  ctx.font = '22px sans-serif'
  ctx.textAlign = 'center'
  for (const shape of shapes.value) {
    ctx.beginPath()
    if (shape.type === 'circle') {
      ctx.strokeStyle = '#20262e'
      ctx.arc(...project(shape.center), shape.radius * scale, 0, 2 * Math.PI)
    } else {
      const [a, b, c, d] = shape.bounds.map(project)
      ctx.strokeStyle = '#526574'
      ctx.moveTo(...a)
      ctx.lineTo(...c)
      ctx.lineTo(...d)
      ctx.lineTo(...b)
      const index = shape.axis === 'x' ? 0 : 1
      const value = Math.abs(shape.start[index] - shape.end[index])
      ctx.fillStyle = '#344553'
      ctx.fillText(Number(value.toFixed(3)).toString(), (c[0] + d[0]) / 2, (c[1] + d[1]) / 2 - 8)
    }
    ctx.stroke()
  }
  if (props.region) {
    // 反馈坐标以图元外接矩形左上角为原点，向下为正。
    const [left, top] = project([minX, maxY])
    const width = (maxX - minX) * scale
    const height = (maxY - minY) * scale
    const box = props.region
    ctx.strokeStyle = getComputedStyle(element).getPropertyValue('--el-color-primary').trim()
    ctx.lineWidth = 16
    ctx.strokeRect(left + box.x * width, top + box.y * height, box.width * width, box.height * height)
  }
})
</script>

<style scoped>
canvas { display: block; width: 100%; height: auto; border: 1px solid var(--el-border-color); }
</style>
