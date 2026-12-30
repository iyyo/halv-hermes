package com.ruoyi.web.controller.cad;

import java.math.BigDecimal;
import java.util.Map;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

/**
 * 阀杆 B 型中心孔。图纸族用于测点命名，当前图版由归档 jobId 绑定。
 * @author wwj
 */
final class DrawingCenterHole
{
    static final Pattern FEATURE = Pattern.compile("stem-detail-([1-9][0-9]{0,2})-centerHole");
    private static final Pattern MARKER = Pattern.compile("(?:^|/)stem-detail-[^/]*-centerHole(?:$|[-/])");
    private static final Map<String, String> PARAMETERS = Map.of(
        "diameter", "中心孔小径", "outerDiameter", "保护锥大径", "seatDiameter", "工作锥大径",
        "depth", "端面至圆柱末端深度", "tipDepth", "钻尖深度");

    private DrawingCenterHole() {}

    static void checkPoint(JsonNode design, String item, String position)
    {
        String feature = design.get("featureId").stringValue();
        String dimension = design.get("dimensionId").stringValue();
        if (!MARKER.matcher(feature).find() && !MARKER.matcher(dimension).find()
            && !MARKER.matcher(item).find() && !MARKER.matcher(position).find()) return;

        var match = FEATURE.matcher(feature);
        String parameter = item.substring(item.lastIndexOf('/') + 1);
        String drawing = design.get("drawingId").stringValue();
        if (!match.matches() || Integer.parseInt(match.group(1)) > 500
            || !"stem".equals(design.get("part").stringValue())
            || !design.get("name").stringValue().equals(PARAMETERS.get(parameter))
            || !item.equals(drawing + "/" + feature + "/" + parameter)
            || !dimension.equals(feature + "-" + parameter + "-dimension")
            || !position.equals(item + "/" + feature))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "中心孔须关联当前图纸、轴段、参数及对应标注");

        BigDecimal nominal = design.get("nominal").decimalValue();
        if (!"mm".equals(design.get("unit").stringValue()) || nominal.signum() <= 0
            || nominal.compareTo(BigDecimal.valueOf(1_000_000)) >= 0 || nominal.stripTrailingZeros().scale() > 3)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "中心孔尺寸须为正数，单位为 mm，最多三位小数");
        JsonNode value = design.get("cadValue");
        if (value.isNull() || Math.abs(value.asDouble() - nominal.doubleValue()) > 1e-9
            || !DrawingMeasurementRequest.CAD_HANDLE.matcher(design.get("handle").stringValue("")).matches())
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "中心孔 CAD 回读值或图元句柄与标注不符");
    }

    static void checkGeometry(Map<String, BigDecimal> hole, BigDecimal shaft, BigDecimal length)
    {
        if (!hole.keySet().equals(PARAMETERS.keySet())) throw conflict("每端中心孔须包含三项直径和两项深度");
        BigDecimal outer = hole.get("outerDiameter");
        BigDecimal seat = hole.get("seatDiameter");
        BigDecimal diameter = hole.get("diameter");
        BigDecimal depth = hole.get("depth");
        if (shaft.compareTo(outer) <= 0 || outer.compareTo(seat) <= 0 || seat.compareTo(diameter) <= 0)
            throw conflict("轴径、保护锥大径、工作锥大径、中心孔小径须依次减小");
        if (depth.add(hole.get("tipDepth")).compareTo(length) >= 0)
            throw conflict("中心孔深度与钻尖深度之和须小于所在轴段长度");
        double guard = outer.subtract(seat).doubleValue() / (2 * Math.sqrt(3));
        double work = seat.subtract(diameter).doubleValue() * Math.sqrt(3) / 2;
        if (depth.doubleValue() <= guard + work) throw conflict("中心孔两锥面之后须保留圆柱段");
    }

    private static ResponseStatusException conflict(String reason)
    {
        return new ResponseStatusException(HttpStatus.CONFLICT, reason);
    }
}
