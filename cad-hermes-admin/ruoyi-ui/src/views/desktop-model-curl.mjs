export function parseModelCurl(source) {
  const command = source.replace(/(?:\\|\^|`)\r?\n/g, '').trim()
  const tokens = command.match(/(?:'[^']*'|"(?:\\.|[^"\\])*"|[^\s'"])+/g) ?? []
  if (!/^curl(?:\.exe)?$/i.test(tokens.shift() ?? '')) throw new Error('请输入 cURL 命令')

  const headers = new Map()
  let address = ''
  let payload = ''
  const unquote = value => {
    if (value?.startsWith("'") && value.endsWith("'")) return value.slice(1, -1)
    if (value?.startsWith('"') && value.endsWith('"')) return value.slice(1, -1).replace(/\\(["\\])/g, '$1')
    return value ?? ''
  }
  while (tokens.length) {
    const argument = tokens.shift()
    const [option, inline] = argument.startsWith('--') ? argument.split(/=(.*)/s, 2) : [argument]
    const readValue = () => unquote(inline ?? tokens.shift())
    if (['-H', '--header'].includes(option)) {
      const header = readValue()
      const separator = header.indexOf(':')
      if (separator > 0) headers.set(header.slice(0, separator).trim().toLowerCase(), header.slice(separator + 1).trim())
    } else if (['-d', '--data', '--data-raw', '--data-binary', '--json'].includes(option)) {
      payload = readValue()
    } else if (option === '--url') {
      address = readValue()
    } else if (['-X', '--request'].includes(option)) {
      if (readValue().toUpperCase() !== 'POST') throw new Error('请使用 POST 聊天补全请求')
    } else if (/^['"]?https:\/\//i.test(option)) {
      address = unquote(option)
    }
  }

  let model
  try { model = JSON.parse(payload)?.model } catch { throw new Error('请求体必须是包含 model 的 JSON') }
  if (typeof model !== 'string' || !model.trim() || model.length > 200) throw new Error('请提供有效的上游模型 ID')
  let url
  try { url = new URL(address) } catch { throw new Error('请提供完整的 HTTPS 聊天补全地址') }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.href.length > 2048)
    throw new Error('请提供不带查询参数、片段或账号信息的 HTTPS 地址')
  const key = /^Bearer\s+([!-~]{1,2048})$/i.exec(headers.get('authorization') ?? '')?.[1]
  const modelKey = model.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 120)
  return {
    upstreamUrl: url.href, upstreamModel: model.trim(), upstreamApiKey: key ?? '',
    displayName: model.trim().slice(0, 120), modelKey,
  }
}
