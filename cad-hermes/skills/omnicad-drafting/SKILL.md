---
name: omnicad-drafting
description: 根据已确认尺寸绘制并校验可编辑的二维 CAD DXF，支持 OmniCAD 原生图元清单及轴、法兰参数配方。用户要求绘图、出 DXF 或核对 CAD 尺寸时使用。
---

# OmniCAD 二维出图

1. 明确单位、视图和关键尺寸。除非用户已经提供或明确授权样例值，缺项时先询问。把来源和已确认的尺寸写入 OmniCAD JSON 输入。
2. 轴或法兰使用 `-InputKind MechanicalRecipe`。示例 [flange-demo.json](examples/flange-demo.json) 是可直接执行的凸台法兰配方。其他二维图纸使用 `-InputKind Manifest`，先读取 [清单格式](references/manifest.md)。
3. 工具列表中有 `halv_cad_draft` 时，用它提交已确认的 JSON。完成后交付包含 `drawing.dxf` 和 `audit.json` 的 ZIP。命令行独立调用使用下列 PowerShell 命令。把 `<skill-dir>` 替换为技能加载结果中的基准目录，`<input.json>` 替换为已确认的 JSON 文件，`<new-directory>` 替换为用户可访问、父目录已存在的新目录。独立部署时可通过 `OMNICAD_PYTHON` 指定已安装 OmniCAD 的 Python 路径。

   ```powershell
   & '<skill-dir>/scripts/draft-dxf.ps1' -InputFile '<input.json>' -OutputDirectory '<new-directory>' -InputKind MechanicalRecipe
   ```

4. 交付 `drawing.dxf` 和 `audit.json` 的实际路径。命令报错时说明失败阶段。`ReleaseReady` 为 `False` 时按审查报告标记为草图，并指出阻断项。仅在工程师完成核对并提供审查记录后，使用 `-ReviewFile` 将其提交给 OmniCAD 校验。

此流程交付 DXF。原生 DWG/PDF 发布需要有授权的 Windows AutoCAD 和独立的发布验收流程。

Linux 执行环境使用 `python <skill-dir>/scripts/draft_dxf.py <input.json> <new-directory> --kind recipe`。原生图元清单改用 `--kind manifest`。执行环境需预装 OmniCAD 和可用字体。
