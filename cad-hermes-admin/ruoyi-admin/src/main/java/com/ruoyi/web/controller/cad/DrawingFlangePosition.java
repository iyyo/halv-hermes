package com.ruoyi.web.controller.cad;

import java.math.BigDecimal;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

/**
 * 位置度框对应一个受控孔组。快照按原顺序保存基准注法，逐孔关联位置偏差。
 * @author wwj
 */
final class DrawingFlangePosition
{
    static final String PARAMETER = "position.tolerance";
    static final String DIMENSION = "position-dimension";
    private static final Pattern HOLE = Pattern.compile("(?:(G[1-9][0-9]{0,5}) )?(?:通孔|盲孔|孔) ([1-9][0-9]{0,3})");
    private static final Pattern DATUM = Pattern.compile(
        "([A-Z]{1,2}) (基体正面|基体背面|内孔轴线|外圆轴线|(G[1-9][0-9]{0,5}) 定位孔轴线)");

    private record Datums(String axis, String locator) {}

    private DrawingFlangePosition() {}

    static void checkPoint(JsonNode design, String prefix)
    {
        String group = prefix.isEmpty() ? "G1" : prefix.substring(0, prefix.length() - 1).toUpperCase(Locale.ROOT);
        var label = HOLE.matcher(design.get("positionLabel").stringValue());
        if (!(group + " 孔组位置度").equals(design.get("name").stringValue()) || !label.matches()
            || !Objects.equals(prefix.isEmpty() ? null : group, label.group(1)) || Integer.parseInt(label.group(2)) > 1994)
            throw invalid("位置度名称和孔号须与受控孔组一致");

        BigDecimal tolerance = design.get("nominal").decimalValue().stripTrailingZeros();
        if (!"mm".equals(design.get("unit").stringValue()) || tolerance.signum() <= 0
            || tolerance.compareTo(BigDecimal.valueOf(1_000_000)) > 0 || tolerance.scale() > 6)
            throw invalid("位置度公差带直径须大于 0 且不超过 1000000 mm，最多六位小数");
        if (!design.get("lowerLimit").isNull() || !design.get("upperLimit").isNull())
            throw invalid("位置度的线性尺寸上下限须为空");
        JsonNode value = design.get("cadValue");
        if (value.isNull() || value.decimalValue().compareTo(tolerance) != 0
            || !DrawingMeasurementRequest.CAD_HANDLE.matcher(design.get("handle").stringValue("")).matches())
            throw invalid("位置度须提供与公差带直径一致的 CAD 回读值和数值格文字句柄");
        datums(design);
    }

    private static Datums datums(JsonNode design)
    {
        String name = design.get("name").stringValue();
        String value = design.get("nominal").decimalValue().stripTrailingZeros().toPlainString();
        String[] terms = design.get("statement").stringValue().split(" · ", -1);
        if (terms.length < 2 || terms.length > 4 || !terms[0].equals(name + " Ø" + value + " mm"))
            throw invalid("位置度注法须包含受控孔组、公差带直径和一至三个有序基准");

        var labels = new HashSet<String>();
        boolean face = false;
        String axis = null;
        String locator = null;
        for (int i = 1; i < terms.length; i++)
        {
            var datum = DATUM.matcher(terms[i]);
            if (!datum.matches() || !labels.add(datum.group(1))) throw invalid("位置度基准代号重复或基准注法无效");
            switch (datum.group(2))
            {
                case "基体正面", "基体背面" -> {
                    if (face) throw invalid("位置度只能指定一个基体端面基准");
                    face = true;
                }
                case "内孔轴线", "外圆轴线" -> {
                    if (axis != null) throw invalid("位置度只能指定一个回转轴线基准");
                    axis = "内孔轴线".equals(datum.group(2)) ? "boreDiameter" : "outerDiameter";
                }
                default -> {
                    String group = datum.group(3);
                    if (locator != null || name.equals(group + " 孔组位置度"))
                        throw invalid("位置度只能指定一个独立于受控孔组的定位孔基准");
                    locator = "G1".equals(group) ? "holes" : group.toLowerCase(Locale.ROOT) + "-holes";
                }
            }
        }
        return new Datums(axis, locator);
    }

    static void checkReport(JsonNode points, JsonNode position, Map<String, DrawingReportSnapshot.HolePattern> patterns)
    {
        JsonNode design = position.get("design");
        Datums refs = datums(design);
        var controlled = patterns.get(design.get("featureId").stringValue());
        if (controlled.datum == null || !validSize(controlled.datum) || controlled.other != null
            || DrawingFlangePoint.hasTaperName(controlled.datum))
            throw conflict("位置度须关联实际圆柱孔组的孔径");
        if (refs.locator() != null)
        {
            var locator = patterns.get(refs.locator());
            if (locator == null || locator.diameters.size() != 1 || locator.recess != null || !locator.depths.isEmpty()
                || locator.other != null || !validSize(locator.datum) || locator.datum.get("name").stringValue().contains("盲孔")
                || locator.datum.get("positionLabel").stringValue().contains("盲孔"))
                throw conflict("位置度定位孔基准须关联独立单孔通孔组，不能带沉孔、锥度或盲孔");
        }

        String item = position.get("itemId").stringValue();
        String diameter = item.substring(0, item.length() - PARAMETER.length()) + "holeDiameter";
        String drawing = design.get("drawingId").stringValue() + "/";
        var holes = new HashMap<String, String>();
        var deviations = new HashMap<String, String>();
        boolean thickness = false;
        boolean axis = refs.axis() == null;
        for (JsonNode point : points)
        {
            String id = point.get("itemId").stringValue();
            JsonNode current = point.get("design");
            if (id.equals(drawing + "thickness")) thickness = validSize(current);
            if (refs.axis() != null && id.equals(drawing + refs.axis())) axis = validSize(current);
            if (id.equals(item) || id.equals(diameter))
            {
                String instance = point.get("positionId").stringValue().substring(id.length() + 1);
                var labels = id.equals(item) ? deviations : holes;
                labels.put(instance, current.get("positionLabel").stringValue());
            }
        }
        if (!thickness || !axis) throw conflict("法兰位置度须同时归档有效的基体净厚和指定的轴线基准尺寸");
        if (!deviations.equals(holes)) throw conflict("位置度与受控组孔径的测点和孔号须逐孔一致");
    }

    private static boolean validSize(JsonNode design)
    {
        double nominal = design.get("nominal").asDouble();
        return "mm".equals(design.get("unit").stringValue()) && nominal > 0 && nominal <= 1_000_000;
    }

    static void checkRetired(String item, JsonNode instance, JsonNode design, String mode)
    {
        if (!item.contains("/position")) return;
        var point = DrawingFlangePoint.parse(item);
        if (point == null || !PARAMETER.equals(point.parameter()) || !"flange".equals(design.get("part").stringValue())
            || "hole".equals(mode) != instance.isString())
            throw conflict("停用位置度气泡须保留原受控孔组及对应标泡方式的孔位");
    }

    private static ResponseStatusException invalid(String reason)
    {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, reason);
    }

    private static ResponseStatusException conflict(String reason)
    {
        return new ResponseStatusException(HttpStatus.CONFLICT, reason);
    }
}
