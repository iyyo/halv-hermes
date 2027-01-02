import { computed, onMounted, ref, toRaw } from 'vue'
import { ElMessage } from 'element-plus'
import request from '@/utils/request'

const base = '/cad/manage/skill-groups'

export function useDesktopSkillGroups() {
  const rows = ref([])
  const form = ref(null)
  const visible = ref(false)
  const loading = ref(false)
  const saving = ref(false)
  const previewVisible = ref(false)
  const previewRow = ref(null)
  const packages = ref([])
  const revisionPick = ref(null)
  const examplesText = ref('')
  const exclusionsText = ref('')
  const canSave = computed(() => !!form.value?.definition.name.trim() && !!form.value?.definition.routeDescription.trim())

  async function load() {
    loading.value = true
    try {
      const results = await Promise.all([request({ url: base }), request({ url: '/cad/manage/skill-packages' })])
      rows.value = results[0].data
      packages.value = results[1].data
    } finally { loading.value = false }
  }

  function memberKey(member) { return member.skillId + '@' + member.version }

  function createGroup() {
    form.value = { groupId: '', latestRevision: 0, publishedRevision: null, revisions: [], isNew: true,
      definition: { name: '', routeDescription: '', examples: [], exclusions: [], automaticRouting: false,
        sortOrder: rows.value.length + 1, members: [] } }
    examplesText.value = ''
    exclusionsText.value = ''
    revisionPick.value = null
    visible.value = true
  }

  function edit(row) {
    form.value = structuredClone(toRaw(row))
    examplesText.value = form.value.definition.examples.join('\n')
    exclusionsText.value = form.value.definition.exclusions.join('\n')
    revisionPick.value = null
    visible.value = true
  }

  function bind(member, key) {
    const selected = packages.value.find(item => memberKey(item.manifest) === key)
    if (!selected) return
    member.skillId = selected.manifest.skillId
    member.version = selected.manifest.version
    member.routeDescription = selected.manifest.description || selected.manifest.name
  }

  function addMember() {
    if (!packages.value.length) { ElMessage.warning('请先导入技能包'); return }
    const manifest = packages.value[0].manifest
    form.value.definition.members.push({ skillId: manifest.skillId, version: manifest.version,
      routeDescription: manifest.description || manifest.name, automaticRouting: false })
  }

  function payload() {
    const definition = structuredClone(toRaw(form.value.definition))
    definition.examples = examplesText.value.split('\n').map(value => value.trim()).filter(Boolean)
    definition.exclusions = exclusionsText.value.split('\n').map(value => value.trim()).filter(Boolean)
    return definition
  }

  function validGroupId() {
    const valid = /^[a-z][a-z0-9-]{0,63}$/.test(form.value.groupId)
    if (!valid) ElMessage.error('技能组标识格式无效')
    return valid
  }

  async function save() {
    if (!canSave.value || saving.value || !validGroupId()) return
    saving.value = true
    try {
      const response = await request({ url: base + '/' + form.value.groupId, method: 'put', data: payload() })
      form.value.isNew = false
      form.value.latestRevision = response.data
      form.value.revisions.unshift(response.data)
      rows.value = (await request({ url: base })).data
      ElMessage.success('技能组草稿已保存')
    } finally { saving.value = false }
  }

  async function publish() {
    if (!canSave.value || saving.value || !validGroupId()) return
    saving.value = true
    try {
      const groupId = form.value.groupId
      const response = await request({ url: base + '/' + groupId, method: 'put', data: payload() })
      const revision = response.data
      form.value.isNew = false
      form.value.latestRevision = revision
      form.value.revisions.unshift(revision)
      await request({ url: base + '/' + groupId + '/revisions/' + revision + '/publish', method: 'post' })
      await load()
      edit(rows.value.find(row => row.groupId === groupId))
      ElMessage.success('技能组已发布')
    } finally { saving.value = false }
  }

  async function preview(row) {
    const definition = (await request({ url: base + '/' + row.groupId + '/revisions/' + row.publishedRevision })).data
    previewRow.value = { ...row, definition }
    previewVisible.value = true
  }

  function previewDraft() {
    previewRow.value = { groupId: form.value.groupId, definition: payload() }
    previewVisible.value = true
  }

  async function rollback() {
    if (!revisionPick.value || saving.value) return
    saving.value = true
    try {
      await request({ url: base + '/' + form.value.groupId + '/revisions/' + revisionPick.value + '/rollback', method: 'post' })
      const groupId = form.value.groupId
      await load()
      edit(rows.value.find(row => row.groupId === groupId))
      ElMessage.success('修订内容已发布')
    } finally { saving.value = false }
  }

  async function withdraw(row) {
    await request({ url: base + '/' + row.groupId + '/withdraw', method: 'post' })
    await load()
    ElMessage.success('技能组已撤回')
  }

  onMounted(load)
  return { rows, form, visible, loading, saving, previewVisible, previewRow, packages, revisionPick,
    examplesText, exclusionsText, canSave, load, memberKey, createGroup, edit, bind, addMember, save,
    publish, preview, previewDraft, rollback, withdraw }
}
