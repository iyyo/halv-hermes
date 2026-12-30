package com.ruoyi.web.controller.cad;

import java.math.BigDecimal;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

/**
 * 归档和报告共用的阀杆端部校验。两端可采用不同加工方式，同端只允许一种。
 * @author wwj
 */
final class DrawingStemEnds
{
    private static final Pattern SEGMENT = Pattern.compile("轴段 ([1-9][0-9]{0,2})(长度|轴径)");

    private record End(String feature, Map<String, BigDecimal> parameters) {}

    private DrawingStemEnds() {}

    private static Map<Integer, End> collectEnds(JsonNode points)
    {
        var ends = new HashMap<Integer, End>();
        for (JsonNode point : points)
        {
            JsonNode design = point.get("design");
            String feature = design.get("featureId").stringValue();
            var pattern = feature.endsWith("-chamfer") ? DrawingChamfer.FEATURE : DrawingCenterHole.FEATURE;
            var match = pattern.matcher(feature);
            if (!match.matches()) continue;
            int index = Integer.parseInt(match.group(1));
            String item = point.get("itemId").stringValue();
            String parameter = item.substring(item.lastIndexOf('/') + 1);
            var end = ends.computeIfAbsent(index, ignored -> new End(feature, new HashMap<>()));
            if (end.parameters().put(parameter, design.get("nominal").decimalValue()) != null)
                throw conflict("端部加工的各参数须有独立标注");
        }
        return ends;
    }

    static void checkReport(JsonNode points)
    {
        var ends = collectEnds(points);
        if (ends.isEmpty()) return;
        if (ends.size() > 2) throw conflict("中心孔和外圆倒角只允许位于首末轴段");

        var segments = new HashMap<Integer, String>();
        var sizes = new HashMap<String, BigDecimal>();
        var handleOwners = new HashMap<Long, String>();
        for (JsonNode point : points)
        {
            JsonNode design = point.get("design");
            // 同一特性的多测点可共用标注，verifyPlan 已校验同一 itemId 的设计一致。
            String handle = design.get("handle").stringValue("");
            if (DrawingMeasurementRequest.CAD_HANDLE.matcher(handle).matches())
            {
                String itemId = point.get("itemId").stringValue();
                String owner = handleOwners.putIfAbsent(Long.parseUnsignedLong(handle, 16), itemId);
                if (owner != null && !owner.equals(itemId)) throw conflict("不同检验特性不能共用同一图元句柄");
            }
            String feature = design.get("featureId").stringValue();
            for (var entry : ends.entrySet())
            {
                if (feature.startsWith("stem-detail-" + entry.getKey() + "-") && !feature.equals(entry.getValue().feature()))
                    throw conflict("中心孔或外圆倒角所在轴段不能叠加其他加工特征");
            }
            if (!feature.startsWith("segment-")) continue;
            // 轴段允许自定义 ID，序号取自 stemModel 生成的轴段尺寸名称，与气泡顺序无关。
            var match = SEGMENT.matcher(design.get("name").stringValue());
            if (!match.matches()) continue;
            int index = Integer.parseInt(match.group(1));
            String dimension = feature + ("长度".equals(match.group(2)) ? "-length" : "-diameter");
            String item = design.get("drawingId").stringValue() + "/" + dimension;
            String previous = segments.putIfAbsent(index, feature);
            if ((previous != null && !previous.equals(feature)) || !dimension.equals(design.get("dimensionId").stringValue())
                || !item.equals(point.get("itemId").stringValue()) || !(item + "/" + feature).equals(point.get("positionId").stringValue())
                || !"mm".equals(design.get("unit").stringValue()) || sizes.put(dimension, design.get("nominal").decimalValue()) != null)
                throw conflict("阀杆轴段的轴径、长度与测点不符");
        }
        int count = segments.size();
        if (count < 2 || count > 500 || sizes.size() != count * 2)
            throw conflict("端部加工须核对各轴段的轴径和长度");
        for (int index = 1; index <= count; index++)
            if (!segments.containsKey(index)) throw conflict("端部加工所在图版的轴段序号不连续");
        ends.forEach((index, end) -> {
            if (index != 1 && index != count) throw conflict("中心孔和外圆倒角只允许位于首末轴段");
            String segment = segments.get(index);
            BigDecimal diameter = sizes.get(segment + "-diameter");
            BigDecimal length = sizes.get(segment + "-length");
            if (DrawingChamfer.FEATURE.matcher(end.feature()).matches())
                DrawingChamfer.checkGeometry(end.parameters(), diameter, length);
            else
                DrawingCenterHole.checkGeometry(end.parameters(), diameter, length);
        });
    }

    private static ResponseStatusException conflict(String reason)
    {
        return new ResponseStatusException(HttpStatus.CONFLICT, reason);
    }
}
