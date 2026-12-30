import { z } from 'zod'
import { cadManagementOrigin, requestCadManagement } from './cad-management.ts'
import { ruleScope, squareRule, type RuleScope, type SquareRule } from './cad-rule-contract.ts'

const resolution = z.object({ code: z.literal(200), data: z.strictObject({ rule: squareRule.nullable() }) })

/**
 * @param scope The series, operation and end explicitly selected for this drawing.
 * @returns An immutable release snapshot, or null when there is no applicable enterprise rule.
 */
export async function resolveSquareRule(scope: RuleScope): Promise<SquareRule | null> {
  const origin = cadManagementOrigin()
  if (!origin) throw new Error('请连接企业服务后再核对方头规则。')
  const target = ruleScope.parse(scope)
  const response = await requestCadManagement(origin, '/cad/desktop/rules/resolve', {
    body: JSON.stringify(target), signal: AbortSignal.timeout(15_000),
  }).catch((cause: unknown) => {
    throw new Error('企业规则读取失败，请检查连接后重试。', { cause })
  })
  if (response.status === 401 || response.status === 403) throw new Error('请核对桌面授权与企业成员权限。')
  if (!response.ok) throw new Error('无法核对方头规则，请检查系列和工序后重试。')
  const result = resolution.safeParse(await response.json().catch(() => null))
  if (!result.success) throw new Error('企业规则响应无效，请重新读取。')
  const { rule } = result.data.data
  if (rule && (rule.series !== target.series || rule.operation !== target.operation || rule.end !== target.end)) {
    throw new Error('企业规则与当前系列、工序或方头位置不符，请核对后重试。')
  }
  return rule
}
