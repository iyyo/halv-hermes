package com.ruoyi.web.controller.cad;

import java.math.BigDecimal;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

/**
 * 基体端面以受控面区分特性，框内数值是平面度公差，不能套用线性尺寸上下限。
 * @author wwj
 */
final class DrawingFlangeFlatness
{
    private static final String DIMENSION = "flatness-dimension";
    private static final Map<String, String> NAMES = Map.of(
        "flatness.front", "基体正面平面度", "flatness.back", "基体背面平面度");

    private DrawingFlangeFlatness() {}

    static String checkTarget(String item, String position)
    {
        if (!item.contains("/flatness") && !position.contains("/flatness")) return null;
        int slash = item.indexOf('/');
        String name = NAMES.get(item.substring(slash + 1));
        if (slash <= 0 || name == null || !DrawingMeasurementRequest.UUID.matcher(item.substring(0, slash)).matches()
            || !position.equals(item + "/group"))
            throw invalid("法兰平面度须关联基体正面或背面的单一测点");
        return name;
    }

    static void checkRetired(String item, JsonNode instance, JsonNode design)
    {
        if (item.contains("/flatness") && (!instance.isNull() || !NAMES.containsKey(item.substring(item.indexOf('/') + 1))
            || !"flange".equals(design.get("part").stringValue())))
            throw new ResponseStatusException(HttpStatus.CONFLICT, "停用的法兰平面度气泡须对应基体端面且不带孔位");
    }

    static void checkPoint(JsonNode design, String item, String position)
    {
        String name = checkTarget(item, position);
        String dimension = design.get("dimensionId").stringValue();
        if (name == null && !dimension.endsWith(DIMENSION) && !design.get("name").stringValue().endsWith("平面度")) return;
        if (name == null || !item.startsWith(design.get("drawingId").stringValue() + "/")
            || !"flange".equals(design.get("part").stringValue()) || !"body".equals(design.get("featureId").stringValue())
            || !DIMENSION.equals(dimension) || !name.equals(design.get("name").stringValue())
            || !name.equals(design.get("positionLabel").stringValue()))
            throw invalid("平面度须关联当前法兰基体的受控面、标注和测点");

        BigDecimal tolerance = design.get("nominal").decimalValue().stripTrailingZeros();
        if (!"mm".equals(design.get("unit").stringValue()) || tolerance.signum() <= 0
            || tolerance.compareTo(BigDecimal.valueOf(1_000_000)) > 0 || tolerance.scale() > 6)
            throw invalid("平面度公差须大于 0 且不超过 1000000 mm，最多六位小数");
        if (!(name + " " + tolerance.toPlainString() + " mm").equals(design.get("statement").stringValue())
            || !design.get("lowerLimit").isNull() || !design.get("upperLimit").isNull())
            throw invalid("基体平面度须使用无基准注法，尺寸上下限须为空");
        JsonNode value = design.get("cadValue");
        if (value.isNull() || value.decimalValue().compareTo(tolerance) != 0
            || !DrawingMeasurementRequest.CAD_HANDLE.matcher(design.get("handle").stringValue("")).matches())
            throw invalid("平面度须提供与公差一致的 CAD 回读值和有效的数值文字句柄");
    }

    // 整图归档和全图出表核对净厚。单独检验端面时，工序范围可以省略厚度测点。
    static void checkReport(JsonNode points)
    {
        JsonNode first = points.get(0).get("design");
        if (!"flange".equals(first.get("part").stringValue())) return;
        String thicknessId = first.get("drawingId").stringValue() + "/thickness";
        boolean flatness = false;
        boolean thickness = false;
        for (JsonNode point : points)
        {
            JsonNode design = point.get("design");
            if (DIMENSION.equals(design.get("dimensionId").stringValue())) flatness = true;
            if (thicknessId.equals(point.get("itemId").stringValue()))
            {
                double value = design.get("nominal").asDouble();
                thickness = "mm".equals(design.get("unit").stringValue()) && value > 0 && value <= 1_000_000;
            }
        }
        if (flatness && !thickness)
            throw new ResponseStatusException(HttpStatus.CONFLICT, "法兰基体平面度须同时归档有效的基体净厚");
    }

    private static ResponseStatusException invalid(String reason)
    {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, reason);
    }
}
