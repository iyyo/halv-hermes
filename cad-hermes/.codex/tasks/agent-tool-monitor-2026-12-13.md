# 智能体工具调用排查

- [x] 采集当前会话真实工具输入与失败输出。
- [x] 修订技能说明，统一出图清单，修复 AutoCAD 图层、重试和布局对象处理。
- [x] 原始 254 个图元通过本机 AutoCAD 绘制及独立转换，均生成 DWG 和 PDF。
- [x] 后台发布 omnicad-drafting 1.0.1，并确认桌面端自动拉取、安装和启动技能宿主。
- [x] 回放 254 个图元，AutoCAD 与独立转换均生成 DWG、PDF，转换回读校验通过。

本轮失败根因包括技能未授权附件读取与导入工具、转换脚本把几何清单误送入 OmniCAD 标题栏清单解析器，以及 AutoCAD COM 图层对象访问、忙碌重试计数和绘图过程频繁 Regen。

2026-12-13 CAD 中文乱码修复：确认图纸创建时 `Standard` 文字样式未绑定中文字体，独立转换也没有为 ezdxf 与 Matplotlib 设置中文字体。AutoCAD 新文档现在使用系统 `simhei.ttf`，独立 DXF 的 `Standard` 样式及 PDF 渲染统一使用该字体，可通过 `HALV_CAD_CHINESE_FONT` 覆盖。中文字体缺失时明确失败。原 254 图元 UTF-8 样例经 Python UTF-8 读取后标题为“阀体”，含 59 条文字。独立输出回读为 254 个图元，DXF 文字以 Unicode 转义保存，Standard 字体记录为 `C:\WINDOWS\Fonts\simhei.ttf`；独立 PDF 和 AutoCAD PDF 各 1 页，文字抽取确认“技术要求”“浙江汉莱阀门有限公司”“阀体”等中文字形数据完整。AutoCAD COM 实际回放返回 254 个图元且可见，新 DWG/PDF 写入临时目录成功。当前机器未安装 ODA File Converter，无法对新 DWG 做独立回读；未做页面像素预览。

2026-12-13 17:03 桌面启动后，`cad-requests.jsonl` 记录技能目录 GET 与 `omnicad-drafting/1.0.1` ZIP GET 均为 HTTP 200，随后 `host_spawned`；本机 `active/omnicad-drafting/skill.json` 为 1.0.1，技能偏好目录含启用标记。后台管理页显示 1.0.1 当前版本。

CAD 技能优先使用对话中的图片，宿主工具范围保持为绘图。独立转换用同一份几何清单生成 DXF 和 PDF，再转换并回读 DWG 核对图元类型和数量。原会话于 16:39 用精简图元交付。
