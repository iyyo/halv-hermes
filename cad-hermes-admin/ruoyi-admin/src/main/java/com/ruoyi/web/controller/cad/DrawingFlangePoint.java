package com.ruoyi.web.controller.cad;

import java.util.Map;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

/**
 * 同一张图的孔组由特性路径确定，首组沿用无前缀的历史 ID。
 * @author wwj
 */
record DrawingFlangePoint(String prefix, String parameter)
{
    private static final Pattern ITEM = Pattern.compile("[^/]+/(?:(g[1-9][0-9]{0,5})/)?([^/]+)");
    private static final Pattern EXTRA = Pattern.compile("(?:^|/)g[0-9]+(?:-|/)");
    private static final Pattern TAPER_NAME = Pattern.compile("(?:G[1-9][0-9]{0,5} )?锥销孔");
    private static final Map<String, String> DIMENSIONS = Map.of(
        "counterbore.diameter", "counterbore-diameter-dimension", "counterbore.depth", "counterbore-depth-dimension",
        "countersink.diameter", "countersink-diameter-dimension", "countersink.angleDegrees", "countersink-angle-dimension",
        "holeDiameter", "hole-dimension", "pitchDiameter", "pitch-dimension",
        DrawingFlangePosition.PARAMETER, DrawingFlangePosition.DIMENSION,
        "taperPin.otherDiameter", "taper-other-dimension",
        "blindHole.depth", "blind-depth-dimension", "blindHole.tipDepth", "blind-tip-depth-dimension");

    static DrawingFlangePoint parse(String item)
    {
        var match = ITEM.matcher(item);
        if (!match.matches() || "g1".equals(match.group(1)) || !DIMENSIONS.containsKey(match.group(2))) return null;
        return new DrawingFlangePoint(match.group(1) == null ? "" : match.group(1) + "-", match.group(2));
    }

    static void checkTarget(String item, String position)
    {
        var point = parse(item);
        if (point == null && !EXTRA.matcher(position).find() && !EXTRA.matcher(item).find()
            && !item.contains("/position") && !position.contains("/position")
            && !DIMENSIONS.containsKey(item.substring(item.lastIndexOf('/') + 1))) return;
        if (point == null || !point.matchesPosition(item, position))
            throw invalid("实测特性与孔组或测点不符");
    }

    private boolean matchesPosition(String item, String position)
    {
        if ("pitchDiameter".equals(parameter)) return position.equals(item + "/group");
        if (DrawingFlangePosition.PARAMETER.equals(parameter)
            && !DrawingMeasurementRequest.UUID.matcher(item.substring(0, item.indexOf('/'))).matches()) return false;
        String start = item + "/" + prefix + (recess() ? kind() + "-" : "");
        return position.startsWith(start) && DrawingMeasurementRequest.validHoleInstance(position.substring(start.length()));
    }

    private boolean recess()
    {
        return parameter.startsWith("counterbore.") || parameter.startsWith("countersink.");
    }

    private String kind()
    {
        return parameter.substring(0, parameter.indexOf('.'));
    }

    static String throughHole(String instance)
    {
        return instance.replaceFirst("^(g[1-9][0-9]{0,5}-)?(?:counterbore|countersink)-", "$1");
    }

    static boolean onPattern(String instance, int count)
    {
        // 已校验最简分数和唯一性。完整均布孔组的每个分母都必须整除孔数。
        int denominator = Integer.parseInt(instance.substring(instance.lastIndexOf('-') + 1));
        return count % denominator == 0;
    }

    static boolean hasTaperName(JsonNode design)
    {
        // 基准端与通孔共用 holeDiameter，单次实测靠特性名称区分，组号仍取自特性路径。
        return TAPER_NAME.matcher(design.get("name").stringValue()).lookingAt();
    }

    static void checkDesign(JsonNode design, String item, String position)
    {
        String feature = design.get("featureId").stringValue();
        String dimension = design.get("dimensionId").stringValue();
        var point = parse(item);
        if (item.contains("/position") || position.contains("/position") || dimension.endsWith(DrawingFlangePosition.DIMENSION)
            || design.get("name").stringValue().contains("孔组位置度") || design.get("statement").stringValue().contains("孔组位置度"))
        {
            if (point == null || !DrawingFlangePosition.PARAMETER.equals(point.parameter)
                || !point.matchesDesign(design, item, position))
                throw invalid("位置度须关联同一法兰的受控孔组、位置度标注和逐孔测点");
            DrawingFlangePosition.checkPoint(design, point.prefix);
            return;
        }
        boolean extra = EXTRA.matcher(feature).find() || EXTRA.matcher(dimension).find()
            || EXTRA.matcher(item).find() || EXTRA.matcher(position).find();
        boolean depth = dimension.startsWith("blind-") || item.endsWith("/blindHole.depth")
            || item.endsWith("/blindHole.tipDepth");
        boolean taper = item.endsWith("/taperPin.otherDiameter") || "taper-other-dimension".equals(dimension)
            || hasTaperName(design);
        if (!extra && !depth && !taper) return;
        if (point == null || !point.matchesDesign(design, item, position))
            throw invalid("法兰孔组、尺寸标注与检验测点不符");
        if (taper)
        {
            if (!"holeDiameter".equals(point.parameter) && !"taperPin.otherDiameter".equals(point.parameter))
                throw invalid("锥销孔端径须关联同一法兰孔组及对应端的标注");
            DrawingMeasurementRequest.checkTaperDiameter(design);
            return;
        }
        if (point.parameter.startsWith("blindHole."))
        {
            DrawingMeasurementRequest.checkBlindDepth(design);
            return;
        }
        double nominal = design.get("nominal").asDouble();
        boolean angle = "countersink.angleDegrees".equals(point.parameter);
        String unit = angle ? "°" : "mm";
        if (!unit.equals(design.get("unit").stringValue()) || nominal <= 0 || (angle ? nominal >= 180 : nominal > 1_000_000))
            throw invalid("法兰孔组尺寸或单位有误，请核对直径、深度和全角");
        JsonNode value = design.get("cadValue");
        JsonNode handle = design.get("handle");
        if (value.isNull() && handle.isNull() && !point.recess()) return;
        if (value.isNull() || value.asDouble() <= 0 || Math.abs(value.asDouble() - nominal) > 1e-9
            || !DrawingMeasurementRequest.CAD_HANDLE.matcher(handle.stringValue("")).matches())
            throw invalid("孔组尺寸 CAD 回读值或图元句柄与标注不符");
    }

    private boolean matchesDesign(JsonNode design, String item, String position)
    {
        // 一张法兰图只有一个位置度框。附加组的特性与孔实例仍按组区分。
        String dimension = DrawingFlangePosition.PARAMETER.equals(parameter)
            ? DrawingFlangePosition.DIMENSION : prefix + DIMENSIONS.get(parameter);
        return "flange".equals(design.get("part").stringValue())
            && item.startsWith(design.get("drawingId").stringValue() + "/")
            && (prefix + (recess() ? kind() + "s" : "holes")).equals(design.get("featureId").stringValue())
            && dimension.equals(design.get("dimensionId").stringValue())
            && matchesPosition(item, position);
    }

    static boolean validIdentity(JsonNode design, String item, String position)
    {
        var point = parse(item);
        if (point != null) return point.matchesDesign(design, item, position);
        return !"holes".equals(design.get("featureId").stringValue())
            && !DIMENSIONS.containsValue(design.get("dimensionId").stringValue())
            && !DIMENSIONS.containsKey(item.substring(item.lastIndexOf('/') + 1));
    }

    private static ResponseStatusException invalid(String reason)
    {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, reason);
    }
}
