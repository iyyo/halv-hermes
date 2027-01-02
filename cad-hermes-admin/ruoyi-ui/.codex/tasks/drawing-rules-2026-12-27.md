# B108 / B109 / U10 管理端

作者 wwj，2026-12-27。复用实施方案 V0.5 §16.6、16.7 的源码走查、方案一与结构自评。范围限 ruoyi-ui。

- [x] 核对动态菜单 CadDrawingRules、权限、AjaxResult、反馈工单和 Element Plus 约束。
- [x] 接入资料提议与工单转入、候选审核、冲突定位和重新送审。
- [x] 接入发布、历史快照、回滚和撤销后恢复。
- [x] 轻量静态核对 Vue SFC、脚本语法、导入、有效行数和新增样式。
- [x] 命中记录抽屉已接线，核对 DrawingRuleController、DrawingRuleService、DrawingRuleQueries 的权限、分页及发布 ID 过滤。
- [x] 按钮检查、管理端构建、隔离联调及两轮截图评审。登录、菜单、公告采用本机夹具，规则和工单接口连接 Spring Boot 与内存 H2。
- [ ] 真实企业账号、菜单分配、生产资料和工程师复核。验收记录及截图见主计划第 15 节。

## 主线联调路径

1. 使用已应用企业成员、反馈、资料、规则、使用记录及菜单增量的本地环境。重新登录管理成员，核对 getRouters 中 CadDrawingRules 对应 DrawingRules。查看账号授予 cad:rule:list，按角色增加 edit、review、publish，工单入口另需 cad:feedback:manage。
2. U09 打开本企业已解决或已关闭工单，转为候选。另一条路径从企业资料查看原文，提为候选。两条路径分别确认 feedbackId、sourceId 只有一个非空。
3. 样例范围为阀杆-A、精铣、左端，尺寸 12.345 mm。核对当前版本，补齐原文、有效期、样图和回归依据。驳回后带 supersedes 重新送审。提交相同范围与重叠日期的不同尺寸，定位冲突、驳回冲突项，返回原候选核对并批准。
4. 发布 V1，桌面端 POST /cad/desktop/rules/resolve 传 {"series":"阀杆-A","operation":"精铣","end":"left"}，核对命中。切换租户或任一范围值核对无命中。归档图版后核对命中记录。合同或原图有异议时保留待复核并检查例外签注。
5. 在发布历史点击当前版回滚，确认取消时 rollbackTo 为 0。再从历史 V1 恢复，基准和 candidateId 取撤销版，新增 V3。核对原图版的 V1 快照、过期版拦截、双击禁重及并发改版后的刷新提示。

使用记录调用 GET /cad/manage/rule-usage?releaseId={uuid}&pageNum=1&pageSize=20，data.rows 含 jobId、releaseId、version、side、createdAt，data.total 为该版命中总数。候选详情的 affected 仅用于展示同范围影响图版，含未命中的记录。
