---
name: cad-hvac-heating
description: Use when reconstructing Tianzheng (`T20`/`TArch` `TCH_*` / `TDb*`) `ACAD_PROXY_ENTITY` architectural base drawings saved with `PROXYGRAPHICS=0`, modeling multi-story hot-water radiator heating networks (`HeatingNetworkModel`), generating GB/T 50114-2010 HVAC floor plans (`暖施-01~03`), oblique axonometric (`正面斜二测`) system diagrams (`暖施-04`), and equipment/radiator schedules (`暖施-05`), or running HVAC topological and CAD collision audits (`cad_reconstruct_tianzheng`, `cad_generate_hvac`, `cad_audit_hvac`; 天正建筑 PROXYGRAPHICS=0 代理墙柱门窗底图还原、GB/T 50114 综合楼供暖平面图、正面斜二测系统轴测图、设备材料表与暖通审图). Do not use for mechanical part/assembly drafting (use cad-2d-geometry), mechanical GB/T 14689 sheet rules (use cad-gb-standard), bridges/pavements (use cad-civil-bridge-road), electrical substation SLDs (use cad-electrical-sld), WWTP hydraulic profiles (use cad-environmental-water), or surgical edits on general non-HVAC baselines (use cad-revision-and-acceptance).
---

# HVAC Hot-Water Heating & Tianzheng Proxy Reconstruction

**默认交付检查。** 每次交付新绘、转绘或修改的 DXF / DWG，自动检查可选写入字段。没有本次结果时用 `cad-skill clean-copy 成图.dwg --check-only --json`，存在待处理字段时用 `--out 新交付目录` 生成副本并重新核验。无需用户另提要求。核对原生尺寸数量、自动读数和文字覆盖，保留原件、图纸时间和审计记录。

**自动规划工时。** 每次新绘、转绘、套框或修订时直接开始，默认不询问创建时间或累计绘制时长。按本次图幅、视图、主体几何、尺寸和复杂细节估算工时，局改按修改项评估。多图逐张估算后汇总，重试不重复累计。缺少图幅等信息时注明估算依据，不因工时信息不全而暂停绘图。

使用本次报告中的 `drawing_time_plan`。需要提前规划时用 `cad-skill plan-time --sheet A3 --views 3 --geometry 80 --dimensions 12 --details 2 --json`，按已知条件替换示例值。报告未提供工时计划时，自动对各张最终图运行 `cad-skill plan-time 图纸.dxf --json`，同一图纸的 DXF 和 DWG 只计一次。估算仅供排期，不写入图纸的实际编辑时长。默认保留文件真实时间，仅在用户明确指定时对本次工作副本使用 `--created-at` 或 `--drawing-duration`。

Reconstruct Tianzheng (`T20` / `TArch`) binary proxy architectural base maps into editable `ARCH-*` CAD geometry and generate 100% consistent `GB/T 50114-2010` hot-water heating construction drawing sets dynamically adapted to the building's floor count (`1F..NF` floor plans + `正面斜二测` axonometric + notes/material schedule) from a single `HeatingNetworkModel`.

## Portable Companion Reference Resolution

Resolve shared documentation from `../cad-operations/references/` when installed flat (`.agents/skills` / `~/.agents/skills` / `~/.codex/skills` via `python scripts/sync_agent_skills.py --dest .agents/skills` or `--global`), `../../references/` inside the Git repository, or packaged `cad_skill_core/web_assets/docs_bundle/references/`:
- [HVAC Heating CAD & Tianzheng Proxy Guide](../../references/hvac-heating-cad.md)
- [Command Examples](../../references/command-examples.md)
- [Local CAD & LibreDWG Setup](../../references/local-cad-environment.md)

## Workflow (CWD-Independent Global CLI & MCP)

1. **Reconstruct Tianzheng Architectural Base (`cad-skill reconstruct-tianzheng` / MCP `cad_reconstruct_tianzheng`)**:
   - Decodes `ACAD_PROXY_ENTITY` bitstreams (`PROXYGRAPHICS=0`) dynamically via `doc.classes` (`TCH_WALL`/`TDbWall` zero & non-zero elevation XOR endpoints, `TCH_OPENING`/`TDbOpening` doors & windows, `TCH_RECTSTAIR`/`TDbRectStair`, `TCH_COLUMN`/`TDbColumn`, `TCH_TEXT`/`TCH_MTEXT`) onto gray `ARCH-*` layers.
   - Preserves original `.dwg` input files untouched and deletes only `reconstructed_handles` by default so unsupported Tianzheng dimension/axis proxies are never silently lost:
     `cad-skill reconstruct-tianzheng arch_base.dwg --out output/hvac/arch_clean.dxf --json`
2. **Validate Unified Network Model (`HeatingNetworkModel`)**:
   - Capture risers (`L1..Ln`), floor/corridor radiators, directed 3D pipe segments (`supply_main`, `return_main`, `total_return_main`, `riser_*`, `branch_*`), and specialty devices (`thermal_entrance`, `circulating_pump`, `expansion_tank`, `square_compensator`, `balancing_valve`, `air_vent`, `drain_valve`) in one `hvac-network-model/v1` JSON.
   - Verify per-radiator directed supply/return reachability from `THERMAL_ENTRANCE`, nodal/trunk mass-flow conservation, and zero supply-return short circuits via `cad-skill audit-hvac heating_network_model.json --json`.
3. **Generate Dynamic Multi-Sheet `GB/T 50114-2010` Set (`cad-skill generate-hvac` / MCP `cad_generate_hvac`)**:
   - Dynamically groups floor plans from `model` floors (e.g., 2-story -> 4 sheets `暖施-01..04`; 5-story -> 5 sheets `暖施-01` 1F plan, `暖施-02` standard floors plan, `暖施-03` top floor plan, `暖施-04` A0 `正面斜二测` full-system axonometric, and `暖施-05` A1 notes, vector legend & material schedules) atomically with deterministic DXF headers:
     `cad-skill generate-hvac --model heating_network_model.json --base-dxf output/hvac/arch_clean.dxf --out output/hvac/dxf --json`
4. **Closed-Loop HVAC Audit (`cad-skill audit-hvac` / MCP `cad_audit_hvac`)**:
   - Checks `HVAC-PIPE-SUPP` (solid) vs `HVAC-PIPE-RETN` (dashed) B&W print distinction, riser & dynamic `DN*` callout completeness across `TEXT`/`MTEXT`/`ATTRIB`, Unicode glyph coverage (`℃`, `m³`, `Δ`, `～`), zero horizontal `HVAC-TEXT` overlaps, and original DWG SHA-256 integrity:
     `cad-skill audit-hvac heating_network_model.json --dxf-dir output/hvac/dxf --json`

## Scope & Negative Trigger Boundaries (`Do not use for...`)

- **Do not use for**: HVAC air-duct CFD simulation, VAV psychrometric air-handling plant design, chilled-water BIM clash modeling, mechanical part/assembly drafting (`cad-2d-geometry`), mechanical `GB/T 14689` layer presets (`cad-gb-standard`), bridges/pavements (`cad-civil-bridge-road`), substation SLDs (`cad-electrical-sld`), or WWTP process profiles (`cad-environmental-water`).
