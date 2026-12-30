package com.ruoyi.web.controller.cad;

import com.ruoyi.web.controller.cad.DrawingReportRequest.Create;
import com.ruoyi.web.controller.cad.DrawingReportService.Access;
import java.math.BigDecimal;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * 在图版归档锁内核对气泡、测点和实测快照，供检验草稿使用。
 * @author wwj
 */
record DrawingReportSnapshot(JsonNode plan, Map<String, JsonNode> measurements)
{
    private static final Pattern HOLE_POSITION = Pattern.compile(
        "/(?:g([1-9][0-9]{0,5})-)?(?:counterbore-|countersink-)?hole-([0-9]{1,4})-of-([1-9][0-9]{0,3})$");
    private static final Pattern HOLE_LABEL = Pattern.compile(
        "(?:G([1-9][0-9]{0,5}) )?(?:孔|通孔|盲孔|锥销孔|沉孔|圆柱沉孔|锥形沉孔) ([0-9]+)");
    private static final Pattern HOLE_COUNT = Pattern.compile(
        "(?:G([1-9][0-9]{0,5}) +)?([0-9]+) *× *(?:通孔|锥销孔|(?:正面|背面)盲孔|Ø[0-9])");
    private static final Pattern GROUP_PATH = Pattern.compile("(g[1-9][0-9]{0,5})/");

    static DrawingReportSnapshot capture(JdbcTemplate jdbc, JsonMapper json, Access access, Create request)
    {
        var plan = jdbc.query(DrawingBalloonService.SELECT + " order by revision desc limit 1", (row, index) -> {
            ObjectNode result = json.valueToTree(access.target());
            result.put("revision", row.getLong("revision"));
            DrawingBalloonScope.unpack(result, json.readTree(row.getString("rows_json")));
            return result;
        }, access.parameters()).stream().findFirst().orElseThrow(() -> conflict("请先保存气泡排布"));
        if (plan.get("revision").longValue() != request.revision())
            throw conflict("气泡修订已变化，请重新读取排布");
        var selected = DrawingInspectionArchive.verifyReport(jdbc, access, plan.get("itemIds"), request.points());
        // 限定范围时，孔型和端部几何已用整份归档核对。单独加工孔深的工序无需再提交孔径。
        if (selected.isEmpty()) verifyPlan(json, plan.get("rows"), request);
        else verifyBalloons(json, plan.get("rows"), request);
        return new DrawingReportSnapshot(plan, DrawingReportMeasurements.load(jdbc, json, access, request, selected));
    }

    static void verifyPlan(JsonMapper json, JsonNode rows, Create request)
    {
        verifyBalloons(json, rows, request);
        verifyPatterns(request.points());
        verifyHoleLabels(request.points());
    }

    private static void verifyBalloons(JsonMapper json, JsonNode rows, Create request)
    {
        JsonNode first = request.points().get(0).get("design");
        var active = new HashMap<String, JsonNode>();
        var keys = new HashSet<String>();
        var numbers = new HashSet<Integer>();
        var centers = new HashSet<List<BigDecimal>>();
        for (JsonNode row : rows)
        {
            // 历史排布也要保留停用编号，不能让重复键被 Map 静默覆盖。
            boolean retired = row.get("retired").booleanValue();
            String key = row.get("key").stringValue();
            if (retired) key = retiredKey(json, key, first, request.target().mode());
            if (!keys.add(key) || !numbers.add(row.get("number").intValue()))
                throw conflict("已保存的气泡存在重复标识或编号");
            if (retired) continue;
            JsonNode center = row.get("center");
            if (center.isNull()) throw conflict("请先放置全部有效气泡并保存排布");
            // 草稿允许待调整项。归档时同一圆心只能显示一个有效编号，坐标 25 和 25.0 等价。
            if (!centers.add(List.of(center.get(0).decimalValue().stripTrailingZeros(),
                center.get(1).decimalValue().stripTrailingZeros())))
                throw conflict("有效气泡中心重合，请调整后保存排布");
            active.put(key, row);
        }

        var changes = new HashMap<String, String>();
        var designs = new HashMap<String, JsonNode>();
        var dimensions = new HashSet<String>();
        var handles = new HashSet<Long>();
        var positions = new DrawingReportPositions();
        for (JsonNode point : request.points())
        {
            String key = point.get("key").stringValue();
            JsonNode row = active.get(key);
            if (row == null || row.get("number").intValue() != point.get("number").intValue()
                || !row.get("signature").equals(point.get("signature")))
                throw conflict("测点与已保存的气泡编号或签名不符");
            String change = point.get("change").stringValue();
            String prior = changes.putIfAbsent(key, change);
            if (prior != null && !change.equals(prior)) throw conflict("同一气泡的变更状态不一致");

            ObjectNode design = (ObjectNode) point.get("design");
            if (!first.get("drawingId").equals(design.get("drawingId")) || !first.get("part").equals(design.get("part"))
                || !first.get("ruleVersion").equals(design.get("ruleVersion")))
                throw conflict("检验草稿包含不同图纸或规则版本");
            verifyKey(json, request.target().mode(), point, design);
            positions.verify(point, design);
            ObjectNode shared = design.deepCopy();
            shared.remove("positionLabel");
            JsonNode previous = designs.putIfAbsent(point.get("itemId").stringValue(), shared);
            if (previous == null)
            {
                if (!dimensions.add(design.get("dimensionId").stringValue()))
                    throw conflict("不同检验特性不能重复引用同一标注");
                String handle = design.get("handle").stringValue("");
                if (DrawingMeasurementRequest.CAD_HANDLE.matcher(handle).matches()
                    && !handles.add(Long.parseUnsignedLong(handle, 16)))
                    throw conflict("不同检验特性不能共用同一图元句柄");
            }
            else if (!previous.equals(DrawingMeasurementService::compareDesign, shared))
                throw conflict("同一检验特性的设计数据不一致");
        }
        if (changes.size() != active.size()) throw conflict("检验草稿缺少有效气泡的测点");
        positions.verifySquareSides();
    }

    static void verifyHoleLabels(JsonNode points)
    {
        if (!"flange".equals(points.get(0).get("design").get("part").stringValue())) return;
        // 隔孔漏报仍可组成均布圈。按特性统计孔数，避免将同一孔的直径、深度等重复计数。
        var counts = new HashMap<String, Integer>();
        for (JsonNode point : points) counts.merge(point.get("itemId").stringValue(), 1, Integer::sum);
        for (JsonNode point : points)
        {
            var hole = HOLE_POSITION.matcher(point.get("positionId").stringValue());
            if (!hole.find()) continue;
            int count = counts.get(point.get("itemId").stringValue());
            JsonNode design = point.get("design");
            var statement = HOLE_COUNT.matcher(design.get("statement").stringValue());
            if (statement.lookingAt())
            {
                if (!statement.group(2).equals(Integer.toString(count)))
                    throw conflict("孔组测点数量与图纸注法不符");
                String group = hole.group(1) == null ? "1" : hole.group(1);
                if (statement.group(1) != null && !statement.group(1).equals(group))
                    throw conflict("测点孔组与图纸注法不符");
            }

            // 桌面孔位 ID 是从首孔起的最简分数。只核对标准孔号，兼容历史自定义标签和乱序行。
            var label = HOLE_LABEL.matcher(design.get("positionLabel").stringValue());
            if (!label.matches()) continue;
            int number = 1 + count * Integer.parseInt(hole.group(2)) / Integer.parseInt(hole.group(3));
            if (!label.group(2).equals(Integer.toString(number))
                || (label.group(1) != null && !label.group(1).equals(hole.group(1))))
                throw conflict("检验表孔组或孔号与测点位置不符");
        }
    }

    private static String retiredKey(JsonMapper json, String key, JsonNode design, String mode)
    {
        // 旧版不透明键只保留编号。桌面结构化键会直接作为改版清单的特性来源。
        if (!key.startsWith("[")) return key;
        JsonNode parts;
        try
        {
            parts = json.readTree(key);
        }
        catch (JacksonException legacy)
        {
            return key;
        }
        if (!parts.isArray() || parts.size() != 2 || !parts.get(0).isString()
            || !(parts.get(1).isNull() || parts.get(1).isString())) return key;
        String item = parts.get(0).stringValue();
        String prefix = design.get("drawingId").stringValue() + "/";
        if (!item.startsWith(prefix) || item.length() == prefix.length())
            throw conflict("停用气泡标识与图纸不符");
        DrawingFlangeFlatness.checkRetired(item, parts.get(1), design);
        DrawingFlangePosition.checkRetired(item, parts.get(1), design, mode);
        if (parts.get(1).isString())
        {
            String hole = parts.get(1).stringValue();
            var group = GROUP_PATH.matcher(item.substring(prefix.length()));
            String holePrefix = group.lookingAt() ? group.group(1) + "-" : "";
            if (!"hole".equals(mode) || !"flange".equals(design.get("part").stringValue())
                || "g1-".equals(holePrefix) || !hole.startsWith(holePrefix)
                || !DrawingMeasurementRequest.validHoleInstance(hole.substring(holePrefix.length())))
                throw conflict("停用气泡的孔位与编号方式或孔组不符");
        }
        // 只在判重时消除 JSON 空格等差异，留档沿用保存时的原始键。
        return json.writeValueAsString(parts);
    }

    static void verifyPatterns(JsonNode points)
    {
        DrawingStemEnds.checkReport(points);
        DrawingFlangeFlatness.checkReport(points);
        var patterns = new HashMap<String, HolePattern>();
        JsonNode position = null;
        for (JsonNode point : points)
        {
            String item = point.get("itemId").stringValue();
            String instance = point.get("positionId").stringValue().substring(item.length() + 1);
            JsonNode design = point.get("design");
            if (!"flange".equals(design.get("part").stringValue())) continue;
            if (DrawingFlangePosition.DIMENSION.equals(design.get("dimensionId").stringValue())) position = point;
            String feature = design.get("featureId").stringValue();
            if ("holes".equals(feature) || feature.endsWith("-holes"))
                patterns.computeIfAbsent(feature, ignored -> new HolePattern()).addHole(item, instance, design);
            else if ("counterbores".equals(feature) || "countersinks".equals(feature))
                patterns.computeIfAbsent("holes", ignored -> new HolePattern()).addRecess(feature, item, instance);
            else if (feature.endsWith("-counterbores") || feature.endsWith("-countersinks"))
            {
                String key = feature.substring(0, feature.indexOf('-')) + "-holes";
                patterns.computeIfAbsent(key, ignored -> new HolePattern()).addRecess(feature, item, instance);
            }
        }
        int total = 0;
        for (var pattern : patterns.values())
        {
            var holes = pattern.diameters;
            if (pattern.recess != null)
            {
                // 旧版首组可以只归档沉孔。此时仍按孔位逐一核对大径与深度或全角。
                if (holes.isEmpty() && ("counterbores".equals(pattern.recess) || "countersinks".equals(pattern.recess)))
                    holes = pattern.mouths;
                if (!pattern.depths.isEmpty() || !pattern.mouths.equals(holes) || !pattern.shoulders.equals(holes))
                    throw conflict("同组通孔、沉孔直径和深度或全角的测点须逐孔对应");
            }
            int count = holes.size();
            total += count;
            if (holes.stream().anyMatch(id -> !DrawingFlangePoint.onPattern(id, count)))
                throw conflict("孔径测点未组成完整的均布孔组");
            if ((!pattern.depths.isEmpty() && !pattern.depths.equals(pattern.diameters))
                || (!pattern.tips.isEmpty() && !pattern.tips.equals(pattern.depths)))
                throw conflict("同组盲孔直径、圆柱深和钻尖深的测点须逐孔对应");
            pattern.verifyTaperPin();
        }
        if (total > 1994) throw conflict("法兰各组孔数合计不能超过 1994");
        if (position != null) DrawingFlangePosition.checkReport(points, position, patterns);
    }

    static final class HolePattern
    {
        final HashSet<String> diameters = new HashSet<>();
        final HashSet<String> depths = new HashSet<>();
        final HashSet<String> tips = new HashSet<>();
        final HashSet<String> mouths = new HashSet<>();
        final HashSet<String> shoulders = new HashSet<>();
        final HashSet<String> otherEnds = new HashSet<>();
        JsonNode datum;
        JsonNode other;
        String recess;

        void addHole(String item, String instance, JsonNode design)
        {
            if (item.endsWith("/holeDiameter"))
            {
                diameters.add(instance);
                datum = design;
            }
            else if (item.endsWith("/taperPin.otherDiameter"))
            {
                otherEnds.add(instance);
                other = design;
            }
            else if (item.endsWith("/blindHole.depth")) depths.add(instance);
            else if (item.endsWith("/blindHole.tipDepth")) tips.add(instance);
        }

        void verifyTaperPin()
        {
            if (other == null && (datum == null || !DrawingFlangePoint.hasTaperName(datum))) return;
            if (recess != null || !depths.isEmpty()) throw conflict("锥销孔不能与盲孔或沉孔共用孔组");
            if (datum == null || other == null || !diameters.equals(otherEnds))
                throw conflict("锥销孔两端直径的测点须逐孔对应");
            // 同一特性的设计数据已核对一致。即使基准端名称被改动，也按锥销孔校验。
            DrawingMeasurementRequest.checkTaperDiameter(datum);
            if (datum.get("nominal").asDouble() == other.get("nominal").asDouble()
                || datum.get("handle").stringValue().equalsIgnoreCase(other.get("handle").stringValue()))
                throw conflict("锥销孔两端须有不同的直径和独立的标注句柄");
        }

        void addRecess(String feature, String item, String instance)
        {
            if (recess != null && !recess.equals(feature)) throw conflict("同组不能混用圆柱和锥形沉孔");
            recess = feature;
            var set = item.endsWith(".diameter") ? mouths : shoulders;
            set.add(DrawingFlangePoint.throughHole(instance));
        }
    }

    static void verifyIdentity(String item, String position, JsonNode design)
    {
        if (!item.startsWith(design.get("drawingId").stringValue() + "/")
            || !position.startsWith(item + "/") || position.length() == item.length() + 1
            || !DrawingFlangePoint.validIdentity(design, item, position))
            throw conflict("检验特性或测点与图纸不符");
    }

    // 与桌面按图纸族生成的特性、测点和 JSON 数组形式的气泡 key 对齐。改版时 jobId 会变。
    private static void verifyKey(JsonMapper json, String mode, JsonNode point, JsonNode design)
    {
        String item = point.get("itemId").stringValue();
        String position = point.get("positionId").stringValue();
        verifyIdentity(item, position, design);
        String hole = null;
        if ("hole".equals(mode) && "flange".equals(design.get("part").stringValue()))
        {
            String instance = position.substring(item.length() + 1);
            String feature = design.get("featureId").stringValue();
            // 分度圆在逐孔模式下也只保留一个无孔实例的气泡。
            if (("holes".equals(feature) || feature.endsWith("-holes")) && !item.endsWith("/pitchDiameter"))
                hole = instance;
            if ("counterbores".equals(feature) || "countersinks".equals(feature)
                || feature.endsWith("-counterbores") || feature.endsWith("-countersinks"))
            {
                hole = DrawingFlangePoint.throughHole(instance);
                if (hole.equals(instance)) throw conflict("请核对沉孔测点");
            }
        }
        String key = json.writeValueAsString(new String[] { item, hole });
        if (!key.equals(point.get("key").stringValue())) throw conflict("测点与气泡关联不符");
    }

    private static ResponseStatusException conflict(String message)
    {
        return new ResponseStatusException(HttpStatus.CONFLICT, message);
    }
}
