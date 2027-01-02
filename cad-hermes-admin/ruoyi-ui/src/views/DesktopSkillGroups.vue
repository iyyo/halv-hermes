<template>
  <div class="app-container">
    <el-alert title="仅已发布且本机已启用的技能参与语义路由。更换绑定版本后需发布新修订。" type="info" :closable="false" class="mb8" />
    <div class="admin-list-toolbar">
      <el-button icon="Plus" type="primary" :disabled="loading" @click="createGroup">新增技能组</el-button>
      <el-button icon="Refresh" :disabled="loading" @click="load">刷新</el-button>
    </div>
    <el-table v-loading="loading" :data="rows" row-key="groupId" empty-text="暂无技能组">
      <el-table-column prop="definition.name" label="技能组" min-width="160" />
      <el-table-column prop="groupId" label="标识" min-width="170" />
      <el-table-column label="已发布修订" width="130">
        <template #default="{ row }">{{ row.publishedRevision ?? '未发布' }}</template>
      </el-table-column>
      <el-table-column label="自动路由" width="120">
        <template #default="{ row }"><el-tag :type="row.publishedDefinition?.automaticRouting ? 'success' : 'info'" size="small">
          {{ row.publishedDefinition?.automaticRouting ? '开启' : '关闭' }}
        </el-tag></template>
      </el-table-column>
      <el-table-column label="成员" width="90">
        <template #default="{ row }">{{ row.definition.members.length }}</template>
      </el-table-column>
      <el-table-column label="操作" width="270">
        <template #default="{ row }">
          <el-button icon="Edit" link type="primary" @click="edit(row)">编辑</el-button>
          <el-button icon="View" link type="primary" :disabled="!row.publishedRevision" @click="preview(row)">预览</el-button>
          <el-button v-if="row.publishedRevision" icon="CircleClose" link type="danger" :disabled="loading" @click="withdraw(row)">撤回</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-drawer v-model="visible" title="编辑技能组路由" size="760px" destroy-on-close>
      <el-form v-if="form" label-width="112px">
        <el-divider content-position="left">路由说明</el-divider>
        <el-form-item v-if="form.isNew" label="技能组标识"><el-input v-model.trim="form.groupId" maxlength="64" /></el-form-item>
        <el-form-item label="技能组名称"><el-input v-model.trim="form.definition.name" maxlength="120" /></el-form-item>
        <el-form-item label="任务说明"><el-input v-model.trim="form.definition.routeDescription" type="textarea" :rows="3" maxlength="500" /></el-form-item>
        <el-form-item label="典型任务"><el-input v-model="examplesText" type="textarea" :rows="3" placeholder="每行一条" /></el-form-item>
        <el-form-item label="排除场景"><el-input v-model="exclusionsText" type="textarea" :rows="3" placeholder="每行一条" /></el-form-item>
        <el-form-item label="排序"><el-input-number v-model="form.definition.sortOrder" :min="0" :max="100000" :precision="0" /></el-form-item>
        <el-form-item label="自动路由"><el-switch v-model="form.definition.automaticRouting" active-text="开启" inactive-text="关闭" /></el-form-item>
        <el-divider content-position="left">技能成员与精确版本</el-divider>
        <el-table :data="form.definition.members" size="small">
          <el-table-column label="技能与精确版本" min-width="250">
            <template #default="{ row }"><el-select :model-value="memberKey(row)" filterable @change="bind(row, $event)">
              <el-option v-for="item in packages" :key="memberKey(item.manifest)" :label="item.manifest.name + ' · ' + item.manifest.version + (item.online ? '' : ' · 历史')" :value="memberKey(item.manifest)" />
            </el-select></template>
          </el-table-column>
          <el-table-column label="成员路由说明" min-width="210">
            <template #default="{ row }"><el-input v-model.trim="row.routeDescription" maxlength="500" /></template>
          </el-table-column>
          <el-table-column label="自动调用" width="115">
            <template #default="{ row }"><el-switch v-model="row.automaticRouting" /></template>
          </el-table-column>
          <el-table-column label="操作" width="78"><template #default="{ $index }">
            <el-button icon="Delete" link type="danger" @click="form.definition.members.splice($index, 1)">移除</el-button>
          </template></el-table-column>
        </el-table>
        <el-button icon="Plus" class="mt8" @click="addMember">添加技能成员</el-button>
        <el-divider content-position="left">预览与修订</el-divider>
        <el-descriptions :column="1" border>
          <el-descriptions-item label="已发布">{{ form.publishedRevision ?? '无' }}</el-descriptions-item>
          <el-descriptions-item label="当前草稿">{{ form.latestRevision }}</el-descriptions-item>
          <el-descriptions-item label="修订历史">
            <el-select v-model="revisionPick" placeholder="选择修订" style="width: 130px">
              <el-option v-for="revision in form.revisions" :key="revision" :label="'修订 ' + revision" :value="revision" />
            </el-select>
            <el-button class="ml8" icon="RefreshLeft" :disabled="!revisionPick || saving" @click="rollback">发布该修订内容</el-button>
          </el-descriptions-item>
        </el-descriptions>
      </el-form>
      <template #footer>
        <el-button icon="Close" :disabled="saving" @click="visible = false">取消</el-button>
        <el-button icon="View" :disabled="!canSave || saving" @click="previewDraft">预览草稿</el-button>
        <el-button icon="Check" :disabled="saving" @click="save">保存草稿</el-button>
        <el-button icon="Upload" type="primary" :loading="saving" :disabled="!canSave" @click="publish">保存并发布</el-button>
      </template>
    </el-drawer>
    <el-dialog v-model="previewVisible" title="技能意图路由预览" width="620px">
      <el-descriptions v-if="previewRow" :column="1" border>
        <el-descriptions-item label="技能组">{{ previewRow.definition.name }}（{{ previewRow.groupId }}）</el-descriptions-item>
        <el-descriptions-item label="路由说明">{{ previewRow.definition.routeDescription }}</el-descriptions-item>
        <el-descriptions-item label="典型任务">{{ previewRow.definition.examples.join('；') || '未填写' }}</el-descriptions-item>
        <el-descriptions-item label="排除场景">{{ previewRow.definition.exclusions.join('；') || '未填写' }}</el-descriptions-item>
        <el-descriptions-item label="绑定版本">
          <div v-for="member in previewRow.definition.members" :key="memberKey(member)">
            {{ memberKey(member) }} · {{ member.automaticRouting ? '自动调用' : '手动调用' }}
            <div v-if="previewPackage(member)">客户端 ≥ {{ previewPackage(member).minClientVersion }} · {{ previewPackage(member).runtime.tools.join('、') || '无宿主工具' }}</div>
          </div>
          <span v-if="!previewRow.definition.members.length">无</span>
        </el-descriptions-item>
        <el-descriptions-item label="自动路由">{{ previewRow.definition.automaticRouting ? '开启' : '关闭' }}</el-descriptions-item>
      </el-descriptions>
      <template #footer><el-button icon="Close" @click="previewVisible = false">关闭</el-button></template>
    </el-dialog>
  </div>
</template>

<script setup>
import { useDesktopSkillGroups } from './desktop-skill-groups.js'
const { rows, form, visible, loading, saving, previewVisible, previewRow, packages, revisionPick,
  examplesText, exclusionsText, canSave, load, memberKey, createGroup, edit, bind, addMember, save,
  publish, preview, previewDraft, rollback, withdraw } = useDesktopSkillGroups()
const previewPackage = member => packages.value.find(row => memberKey(row.manifest) === memberKey(member))?.manifest
</script>
