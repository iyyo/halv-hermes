# OmniCAD 出图接入

- [x] 确认项目技能发现规则和本机 OmniCAD CLI。
- [x] 接入项目技能与 DXF 生成、校验入口。
- [x] 用真实 `dsh` 会话跑通样例，核对交付文件。

`dsh` 0.2.2-rc.5 通过 Magpie 调用 DeepSeek，加载项目技能并生成样例 DXF。重读核验了毫米单位、外径 160 mm、孔径 12 mm 和直径 120 mm 的六孔分布圆。审计记录仍保留 G1 看图复核项。

本机 `workspace-write` 遇到 Windows ACL 拒绝，试跑改用单次 `danger-full-access`。会话为 `session-63c401f2-2a00-426f-8cfa-8ce11eadffb5`。

- [x] 将技能与配套文件迁入 `cad-hermes/skills`，增加项目启动配置。
- [x] 从 `cad-hermes` 重新跑通技能发现和样例出图。`dsh` 加载了项目内的技能目录，生成的 DXF 哈希与审计记录一致。
