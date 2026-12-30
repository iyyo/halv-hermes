package com.ruoyi.web.controller.cad;

import java.math.BigDecimal;
import java.util.Map;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

/**
 * 阀杆外圆倒角。轴向尺寸来自原生线性标注，45° 来自详图文字。
 * @author wwj
 */
final class DrawingChamfer
{
    static final Pattern FEATURE = Pattern.compile("stem-detail-([1-9][0-9]{0,2})-chamfer");
    private static final Pattern MARKER = Pattern.compile("(?:^|/)stem-detail-[^/]*-chamfer(?:$|[-/])");
    private static final Map<String, String> PARAMETERS = Map.of("size", "倒角尺寸", "angleDegrees", "倒角角度");

    private DrawingChamfer() {}

    static void checkPoint(JsonNode design, String item, String position)
    {
        String feature = design.get("featureId").stringValue();
        String dimension = design.get("dimensionId").stringValue();
        if (!MARKER.matcher(feature).find() && !MARKER.matcher(dimension).find()
            && !MARKER.matcher(item).find() && !MARKER.matcher(position).find()) return;

        String parameter = item.substring(item.lastIndexOf('/') + 1);
        boolean angle = "angleDegrees".equals(parameter);
        var match = FEATURE.matcher(feature);
        if (!match.matches() || Integer.parseInt(match.group(1)) > 500
            || !"stem".equals(design.get("part").stringValue())
            || !design.get("name").stringValue().equals(PARAMETERS.get(parameter))
            || !item.equals(design.get("drawingId").stringValue() + "/" + feature + "/" + parameter)
            || !dimension.equals(feature + (angle ? "-note-1" : "-size-dimension"))
            || !position.equals(item + "/" + feature))
            throw invalid("外圆倒角须关联当前图纸、轴段、参数及对应标注");

        BigDecimal nominal = design.get("nominal").decimalValue();
        JsonNode value = design.get("cadValue");
        JsonNode handle = design.get("handle");
        String unit = design.get("unit").stringValue();
        if (angle)
        {
            if (!"°".equals(unit) || nominal.compareTo(BigDecimal.valueOf(45)) != 0 || !value.isNull() || !handle.isNull())
                throw invalid("外圆倒角角度须为 45° 文字标注，CAD 回读值和图元句柄须为空");
            return;
        }
        if (!"mm".equals(unit) || nominal.signum() <= 0 || nominal.compareTo(BigDecimal.valueOf(500_000)) >= 0
            || nominal.stripTrailingZeros().scale() > 3)
            throw invalid("外圆倒角尺寸须为正数且小于最大轴段半径，单位为 mm，最多三位小数");
        if (value.isNull() || Math.abs(value.asDouble() - nominal.doubleValue()) > 1e-9
            || !DrawingMeasurementRequest.CAD_HANDLE.matcher(handle.stringValue("")).matches())
            throw invalid("外圆倒角尺寸 CAD 回读值或图元句柄与标注不符");
    }

    static void checkGeometry(Map<String, BigDecimal> parameters, BigDecimal diameter, BigDecimal length)
    {
        if (!parameters.keySet().equals(PARAMETERS.keySet()))
            throw new ResponseStatusException(HttpStatus.CONFLICT, "每端外圆倒角须同时包含尺寸和角度");
        BigDecimal size = parameters.get("size");
        if (size.compareTo(length) >= 0 || size.add(size).compareTo(diameter) >= 0)
            throw new ResponseStatusException(HttpStatus.CONFLICT, "外圆倒角尺寸须小于所在轴段长度和半径");
    }

    private static ResponseStatusException invalid(String reason)
    {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, reason);
    }
}
