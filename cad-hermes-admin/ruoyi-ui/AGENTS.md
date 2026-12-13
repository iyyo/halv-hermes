# 后台按钮规范

所有新增及修改的页面遵循此规范，共享样式位于 `src/assets/styles/admin-buttons.scss`。

| 场景 | Element Plus 用法 | 图标示例 |
| --- | --- | --- |
| 查询、新增、保存、确定、提交、发布 | `type="primary"` 实色 | Search、Plus、Check、Upload |
| 修改、导入、导出、刷新、重置、关闭、取消 | 默认类型中性描边 | Edit、Upload、Download、Refresh、Close |
| 工具栏删除、清空、撤销授权 | `type="danger" plain` | Delete、CircleClose |
| 表格普通操作 | `type="primary" link`，图标加可见名称 | View、Edit、CopyDocument |
| 表格删除、停用、下架、强退 | `type="danger" link`，图标加可见名称 | Delete、CircleClose |
| 危险操作二次确认 | `confirmButtonType: 'danger'` 或 `confirm-button-type="danger"` | 确认文字写明删除、停用等动作 |

- 同一区域只突出一个主操作。已有新增按钮的工具栏中，保存排序使用中性描边。
- 普通业务按钮使用图标加文字，文字直接写“确定”“取消”，禁止插空格排版。
- 圆形工具、头像缩放与旋转允许纯图标，必须提供 `aria-label`，配合 tooltip 或 title。
- 表格操作保持一行，列宽应容纳图标、文字与间距。
- 禁用状态统一灰色，使用 `disabled` 或 `loading`，保留权限指令与原事件。
- 使用主题变量适配亮色和暗色，禁止逐页面定义按钮颜色、尺寸、圆角和禁用色。
- 状态的成功、警告、消息颜色用于状态展示。业务动作按钮类型限定为 default、primary、danger。
- 动态上架和下架同时声明动态 `type`、图标和确认按钮类型。
- 合并前运行 `npm run check:buttons`。生产及预发布构建会自动执行该检查。
- 检查覆盖 Vue 页面和共享组件的静态语义。动态动作、主操作数量和实际列宽需人工核验。
