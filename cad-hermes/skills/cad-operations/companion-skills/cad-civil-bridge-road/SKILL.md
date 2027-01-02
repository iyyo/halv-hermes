---
name: cad-civil-bridge-road
description: Use when computing highway T-girder or continuous small box-girder bridge ULS/SLS envelopes, curved/skewed bridge stakeouts, JTG E1/E2 seismic ductility & 3D tendon collision checks, cross-checking Dr.Bridge/Midas FEM tables, generating multi-sheet A3 bridge CAD albums and Word calculation reports, or drafting layered road pavement cross-sections (土木与道路桥梁制图：公路简支T梁与先简支后连续小箱梁/现浇箱梁验算、平曲线弯桥/斜交桥坐标放样、JTG E1/E2 抗震延性验算、预应力钢束三维防碰撞、22/18张A3施工图册、Word论文与沥青混凝土路面分层断面图). Do not use for mechanical part drafting, building HVAC heating, substation SLDs, or WWTP profiles.
---

# Civil Bridge & Road Pavement CAD

**默认交付检查。** 每次交付新绘、转绘或修改的 DXF / DWG，自动检查可选写入字段。没有本次结果时用 `cad-skill clean-copy 成图.dwg --check-only --json`，存在待处理字段时用 `--out 新交付目录` 生成副本并重新核验。无需用户另提要求。核对原生尺寸数量、自动读数和文字覆盖，保留原件、图纸时间和审计记录。

**自动规划工时。** 每次新绘、转绘、套框或修订时直接开始，默认不询问创建时间或累计绘制时长。按本次图幅、视图、主体几何、尺寸和复杂细节估算工时，局改按修改项评估。多图逐张估算后汇总，重试不重复累计。缺少图幅等信息时注明估算依据，不因工时信息不全而暂停绘图。

使用本次报告中的 `drawing_time_plan`。需要提前规划时用 `cad-skill plan-time --sheet A3 --views 3 --geometry 80 --dimensions 12 --details 2 --json`，按已知条件替换示例值。报告未提供工时计划时，自动对各张最终图运行 `cad-skill plan-time 图纸.dxf --json`，同一图纸的 DXF 和 DWG 只计一次。估算仅供排期，不写入图纸的实际编辑时长。默认保留文件真实时间，仅在用户明确指定时对本次工作副本使用 `--created-at` 或 `--drawing-duration`。

Generate reproducible highway bridge structural checks, multi-sheet A3 construction
drawings, calculation books, and layered road pavement sections from **any working directory**.

> **Engineering Disclaimer**: All structural calculations, prestress/rebar estimates,
> and pile lengths produced by this skill are for preliminary scheme sizing, academic/thesis
> defense, and independent cross-checking only. They are **not** stamped construction design
> documents and must be verified and sealed by a licensed structural engineer before engineering use.

## Workflows (CWD-Independent Global CLI & MCP)

1. **Custom Parameterized Bridge Suite (Any Span / Girder Count / Deck Width)**:
   - Run any custom bridge configuration from any project directory:
     `cad-skill bridge-suite --preset custom --params <bridge_spec.json> --out output/bridge_custom --with-thesis`
   - Run default `4×25m` T-girder full A3 album + calculation book + 300-DPI figures + Word `.docx`:
     `cad-skill bridge-suite --out output/bridge_album --with-thesis`
   - For revised sheets, check the new origin, scale, title, annotation margins and reserved areas. Repeated previews can reuse viewport positions when paper geometry matches. Review the current `packed_sheet_plan` for collisions and overflow on each sheet.
   - Cross-check external Dr.Bridge / Midas Civil results via `cad-skill bridge-calc --mode fem-compare --fem-results <file>` or single-bar provenance via `cad-skill bridge-calc --mode lookup-bar --bar-id EB1`.
   - **Continuous Box-Girder, Curved/Skewed & E1/E2 Seismic Modes (`cad_civil_bridge_calc`)**: Run `mode="box_girder_section"`, `mode="continuous_superstructure"` (`precast_then_continuous` 先简支后连续 or `full_continuous`), `mode="curved_skew_layout"`, `mode="seismic_e1_e2"` (`JTG/T 2231-01-2020`), and `mode="tendon_3d_clash"` (3D spatial duct clearance & cover check).
2. **Road Pavement Layered Cross-Sections**:
   - Generate native `HATCH` + `DIMENSION` pavement structure sheets from layer material/thickness JSON (or default arterial asphalt spec when `--spec` is omitted):
     `cad-skill generate-pavement --spec <pavement_spec.json> --out output/pavement`

## Scope & Negative Trigger Boundaries (`Do not use for...`)

- **Do not use for**: Cable-stayed, suspension, or arch bridge design; mechanical part/assembly drafting (`cad-2d-geometry`); building HVAC & Tianzheng base maps (`cad-hvac-heating`); electrical SLDs (`cad-electrical-sld`); or WWTP process profiles (`cad-environmental-water`).

## References

> Flat install (`.agents/skills/` or `~/.agents/skills/`): run `python scripts/sync_agent_skills.py --dest .agents/skills` (or `--global`) so `../../references/` & `../../examples/` rewrite to `../cad-operations/...`, or read packaged copies under `cad_skill_core/web_assets/docs_bundle/`.

- [Civil Bridge Engineering Workflow](../../references/civil-bridge-engineering.md)
- [Road Pavement Structure CAD](../../references/pavement-structure-cad.md)
- [Standalone 3×30m Bridge Example](../../examples/bridge_3x30m_spec.json)
