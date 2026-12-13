import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { parse } from 'vue/compiler-sfc'

const root = fileURLToPath(new URL('../', import.meta.url))
const errors = []
let buttonCount = 0

function attribute(node, name) {
  return node.props.find(prop => prop.type === 6 && prop.name === name)
}

function binding(node, name) {
  return node.props.find(prop => prop.type === 7 && prop.name === 'bind' && prop.arg?.content === name)
}

function textContent(node) {
  if (node.type === 2) return node.content
  return (node.children || []).map(textContent).join('')
}

function containsTag(node, tag) {
  return node.tag === tag || (node.children || []).some(child => containsTag(child, tag))
}

function check(node, file) {
  if (node.type === 1 && node.tag === 'el-button') {
    buttonCount++
    const type = attribute(node, 'type')?.value?.content
    const label = textContent(node).trim()
    const fail = message => errors.push(`${file}:${node.loc.start.line} ${message}`)
    if (['success', 'warning', 'info', 'text'].includes(type)) fail('按钮类型仅使用 default、primary 或 danger')
    if (type === 'primary' && attribute(node, 'plain')) fail('主操作使用 primary 实色')
    if (/^(删除|清空|清理|清理全部|停用|强退|取消授权|批量取消授权)$/.test(label) && type !== 'danger') {
      fail('危险操作必须使用 danger')
    }
    if (/^(查询|新增|确定|保存|提交)$/.test(label) && type !== 'primary') fail('主操作必须使用 primary')
    if (/^(修改|编辑|导入|导出|刷新|刷新缓存|取消|关闭|重置)$/.test(label) && !attribute(node, 'link') && type) {
      fail('普通操作使用中性描边')
    }
    if (/(确\s+定|取\s+消|提\s+交|登\s+录|注\s+册)/.test(label)) fail('按钮文字禁止人为插空格')
    if (!attribute(node, 'icon') && !binding(node, 'icon') && !containsTag(node, 'el-icon')) fail('按钮必须带语义图标')
    if (!label && !node.children.some(child => child.type === 5) && !attribute(node, 'aria-label') && !binding(node, 'aria-label')) {
      fail('纯图标工具按钮必须提供 aria-label')
    }
  }
  if (node.type === 1 && node.tag === 'el-popconfirm') {
    const label = attribute(node, 'confirm-button-text')?.value?.content
    if (/^(删除|停用|下架|清空)$/.test(label || '') && attribute(node, 'confirm-button-type')?.value?.content !== 'danger') {
      errors.push(`${file}:${node.loc.start.line} 危险确认按钮必须使用 danger`)
    }
  }
  for (const child of node.children || []) check(child, file)
}

async function scan(directory) {
  for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
    const file = path.join(directory, entry.name)
    if (entry.isDirectory()) await scan(file)
    else if (entry.name.endsWith('.vue')) {
      const source = await readFile(path.join(root, file), 'utf8')
      const { descriptor, errors: parseErrors } = parse(source, { filename: file })
      for (const error of parseErrors) errors.push(`${file} ${error.message || error}`)
      if (descriptor.template?.ast) check(descriptor.template.ast, file)
    }
  }
}

await scan('src/views')
await scan('src/components')
if (errors.length) {
  console.error(errors.join('\n'))
  process.exitCode = 1
} else console.log(`按钮规范检查通过，共 ${buttonCount} 个按钮`)
