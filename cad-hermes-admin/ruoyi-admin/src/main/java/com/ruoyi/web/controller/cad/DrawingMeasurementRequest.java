package com.ruoyi.web.controller.cad;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * 先校验字段集合和 JSON 原始类型，保留显式空值、读数符号及小数尾零。
 * @author wwj
 */
final class DrawingMeasurementRequest
{
    private static final Pattern DECIMAL = Pattern.compile("[+-]?[0-9]{1,12}(?:\\.[0-9]{1,12})?");
    private static final Pattern STEM_SEGMENT = Pattern.compile("segment-[\\p{L}\\p{N}_-]{1,40}");
    static final Pattern CAD_HANDLE = Pattern.compile("(?!0+$)[0-9A-Fa-f]{1,16}");
    private static final Pattern HOLE_INSTANCE = Pattern.compile("hole-(0|[1-9][0-9]*)-of-([1-9][0-9]*)");
    static final Pattern UUID = Pattern.compile(
        "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
        + "|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff");

    record Scope(String operation, String batch, String piece) {}
    record Target(String jobId, String itemId, String positionId, Scope scope) {}
    record History(Target target, int page) {}
    record Submission(Target target, String requestId, String previousId, ObjectNode input, ObjectNode design,
                      LocalDate validUntil) {}

    private DrawingMeasurementRequest() {}

    static History history(JsonNode body)
    {
        fields(body, "jobId", "itemId", "positionId", "scope", "page");
        JsonNode page = body.get("page");
        if (!page.isIntegralNumber() || !page.canConvertToInt() || page.intValue() < 1)
            throw invalid("实测历史页码必须为正整数");
        return new History(target(body), page.intValue());
    }

    static Submission submission(JsonNode body)
    {
        fields(body, "jobId", "itemId", "positionId", "scope", "requestId", "previousId", "input", "design");
        Target target = target(body);
        String requestId = uuid(body.get("requestId"));
        String previousId = body.get("previousId").isNull() ? null : uuid(body.get("previousId"));
        ObjectNode input = fields(body.get("input"), "instrument", "gaugeId", "validUntil", "environment", "reading");
        checkReading(input.get("reading"));
        LocalDate validUntil = calibration(input.get("validUntil"));
        ObjectNode normalized = input.deepCopy();
        normalized.put("instrument", text(input.get("instrument"), 64));
        normalized.put("gaugeId", text(input.get("gaugeId"), 64));
        if (!input.get("environment").isNull()) normalized.put("environment", text(input.get("environment"), 256));
        var snapshot = design(body.get("design"), target.itemId(), target.positionId());
        if (!DrawingFlangePoint.validIdentity(snapshot, target.itemId(), target.positionId()))
            throw invalid("实测特性与法兰孔组不符");
        if (DrawingFlangePosition.DIMENSION.equals(snapshot.get("dimensionId").stringValue()))
        {
            JsonNode reading = input.get("reading");
            if (!"NUMBER".equals(reading.get("kind").stringValue()) || new BigDecimal(reading.get("value").stringValue()).signum() < 0)
                throw invalid("位置度实测须填写非负的位置偏差值（mm）");
        }
        return new Submission(target, requestId, previousId, normalized, snapshot, validUntil);
    }

    private static Target target(JsonNode body)
    {
        ObjectNode scope = fields(body.get("scope"), "operation", "batch", "piece");
        String item = text(body.get("itemId"), 512);
        String position = text(body.get("positionId"), 512);
        DrawingFlangeFlatness.checkTarget(item, position);
        DrawingFlangePoint.checkTarget(item, position);
        return new Target(uuid(body.get("jobId")), item, position,
            new Scope(text(scope.get("operation"), 64), text(scope.get("batch"), 64), text(scope.get("piece"), 64)));
    }

    private static void checkReading(JsonNode reading)
    {
        JsonNode kind = reading.path("kind");
        if (kind.isString() && "NUMBER".equals(kind.stringValue()))
        {
            fields(reading, "kind", "value");
            JsonNode value = reading.get("value");
            if (!value.isString() || !DECIMAL.matcher(value.stringValue()).matches())
                throw invalid("原始读数须为十进制字符串，整数和小数各最多 12 位");
        }
        else if (kind.isString() && "GAUGE".equals(kind.stringValue()))
        {
            fields(reading, "kind", "go", "noGo");
            if (!reading.get("go").isBoolean() || !reading.get("noGo").isBoolean())
                throw invalid("请分别选择通端、止端是否通过");
        }
        else throw invalid("请选择数值或通止规读数");
    }

    private static LocalDate calibration(JsonNode date)
    {
        if (date.isNull()) return null;
        if (!date.isString() || !date.stringValue().matches("[0-9]{4}-[0-9]{2}-[0-9]{2}"))
            throw invalid("量具有效期格式应为 yyyy-MM-dd");
        try
        {
            return LocalDate.parse(date.stringValue());
        }
        catch (DateTimeParseException error)
        {
            throw invalid("量具有效期日期无效");
        }
    }

    static ObjectNode design(JsonNode value, String itemId, String positionId)
    {
        ObjectNode design = fields(value, "drawingId", "part", "ruleVersion", "featureId", "dimensionId",
            "name", "positionLabel", "statement", "unit", "nominal", "lowerLimit", "upperLimit", "cadValue", "handle");
        JsonNode part = design.get("part");
        if (!part.isString() || !List.of("stem", "flange").contains(part.stringValue()))
            throw invalid("检验零件类型无效");
        for (String key : List.of("nominal", "lowerLimit", "upperLimit", "cadValue"))
        {
            JsonNode number = design.get(key);
            if (number.isNull() && !"nominal".equals(key)) continue;
            if (!number.isNumber() || !Double.isFinite(number.asDouble())) throw invalid("图纸尺寸数据无效");
        }
        ObjectNode normalized = design.deepCopy();
        normalized.put("drawingId", uuid(design.get("drawingId")));
        for (String key : List.of("ruleVersion", "featureId", "dimensionId", "name", "positionLabel", "unit"))
            normalized.put(key, text(design.get(key), 512));
        normalized.put("statement", text(design.get("statement"), 2000));
        if (!design.get("handle").isNull()) normalized.put("handle", text(design.get("handle"), 512));
        checkCountersink(normalized);
        checkRoughness(normalized);
        DrawingCenterHole.checkPoint(normalized, itemId, positionId);
        DrawingChamfer.checkPoint(normalized, itemId, positionId);
        DrawingFlangeFlatness.checkPoint(normalized, itemId, positionId);
        DrawingFlangePoint.checkDesign(normalized, itemId, positionId);
        return normalized;
    }

    static void checkTaperDiameter(JsonNode design)
    {
        // 另一端由基体净厚除以锥度分母推算，可能是循环小数。
        double nominal = design.get("nominal").asDouble();
        if (!"mm".equals(design.get("unit").stringValue()) || nominal <= 0 || nominal > 1_000_000)
            throw invalid("锥销孔端径须大于 0 且不超过 1000000 mm");
        JsonNode value = design.get("cadValue");
        if (value.isNull() || value.asDouble() <= 0 || Math.abs(value.asDouble() - nominal) > 1e-9
            || !CAD_HANDLE.matcher(design.get("handle").stringValue("")).matches())
            throw invalid("锥销孔端径 CAD 回读值或图元句柄与标注不符");
    }

    static void checkBlindDepth(JsonNode design)
    {
        BigDecimal nominal = design.get("nominal").decimalValue();
        if (!"mm".equals(design.get("unit").stringValue()) || nominal.signum() <= 0
            || nominal.compareTo(BigDecimal.valueOf(1_000_000)) >= 0 || nominal.stripTrailingZeros().scale() > 3)
            throw invalid("盲孔圆柱深和钻尖深须为正数，单位为 mm，最多三位小数，平底孔省略钻尖深");
        JsonNode value = design.get("cadValue");
        JsonNode handle = design.get("handle");
        if (value.isNull() || !CAD_HANDLE.matcher(handle.stringValue("")).matches()
            || Math.abs(value.asDouble() - nominal.doubleValue()) > 1e-9)
            throw invalid("盲孔深度 CAD 回读值或图元句柄与标注不符");
    }

    static boolean validHoleInstance(String instance)
    {
        var match = HOLE_INSTANCE.matcher(instance);
        if (!match.matches()) return false;
        // 孔位按一圈的最简分数标识，首孔为 0/1，避免同一孔产生多个测点。
        var numerator = new BigInteger(match.group(1));
        var denominator = new BigInteger(match.group(2));
        return denominator.compareTo(BigInteger.valueOf(1994)) <= 0
            && numerator.compareTo(denominator) < 0 && numerator.gcd(denominator).equals(BigInteger.ONE);
    }

    private static void checkRoughness(JsonNode design)
    {
        String feature = design.get("featureId").stringValue();
        String dimension = design.get("dimensionId").stringValue();
        String unit = design.get("unit").stringValue();
        // 桌面快照省略 parameter，轴段的 μm 特性也须核对标注后缀。
        if (!dimension.endsWith("-roughness") && !(feature.startsWith("segment-") && "μm".equals(unit))) return;
        if (!"stem".equals(design.get("part").stringValue()) || !STEM_SEGMENT.matcher(feature).matches()
            || !dimension.equals(feature + "-roughness"))
            throw invalid("外圆粗糙度须关联阀杆同一轴段的标注");
        BigDecimal nominal = design.get("nominal").decimalValue();
        if (!"μm".equals(unit) || nominal.signum() <= 0 || nominal.compareTo(BigDecimal.valueOf(1_000_000)) > 0
            || nominal.stripTrailingZeros().scale() > 6)
            throw invalid("外圆粗糙度须大于 0 且不超过 1000000 μm，最多六位小数，单位为 μm");

        JsonNode value = design.get("cadValue");
        if (value.isNull() || !CAD_HANDLE.matcher(design.get("handle").stringValue("")).matches())
            throw invalid("外圆粗糙度须同时提供 CAD 回读值和有效图元句柄");
        if (value.asDouble() <= 0 || Math.abs(value.asDouble() - nominal.doubleValue()) > 1e-9)
            throw invalid("外圆粗糙度 CAD 回读值与设计值不一致");
    }

    private static void checkCountersink(JsonNode design)
    {
        String dimension = design.get("dimensionId").stringValue();
        boolean angle = "countersink-angle-dimension".equals(dimension);
        boolean diameter = "countersink-diameter-dimension".equals(dimension);
        boolean countersink = "countersinks".equals(design.get("featureId").stringValue());
        if (countersink != (angle || diameter))
            throw invalid("锥形沉孔特征与标注不符");
        if (!countersink) return;
        if (!"flange".equals(design.get("part").stringValue())) throw invalid("锥形沉孔须关联法兰图纸");
        String unit = design.get("unit").stringValue();
        double nominal = design.get("nominal").asDouble();
        if (angle && (!"°".equals(unit) || nominal <= 0 || nominal >= 180))
            throw invalid("锥形沉孔全角须大于 0° 且小于 180°，单位为 °");
        if (angle) checkAngleReading(design, nominal);
        if (diameter && (!"mm".equals(unit) || nominal <= 0))
            throw invalid("锥形沉孔大径须为正数，单位为 mm");
    }

    private static void checkAngleReading(JsonNode design, double nominal)
    {
        JsonNode value = design.get("cadValue");
        JsonNode handle = design.get("handle");
        // 历史清单只存锥角文字，新版同时保留原生读数和句柄。
        if (value.isNull() && handle.isNull()) return;
        if (value.isNull() || !CAD_HANDLE.matcher(handle.stringValue("")).matches())
            throw invalid("锥形沉孔全角须同时提供 CAD 回读值和有效图元句柄");
        double degrees = value.asDouble();
        if (degrees <= 0 || degrees >= 180 || Math.abs(degrees - nominal) > 1e-9)
            throw invalid("锥形沉孔 CAD 回读值与标注全角不一致，请核对角度单位");
    }

    private static ObjectNode fields(JsonNode node, String... names)
    {
        if (!(node instanceof ObjectNode object) || object.size() != names.length)
            throw invalid("实测请求字段缺失或包含未允许的字段");
        for (String name : names)
            if (!object.has(name)) throw invalid("实测请求缺少字段 " + name);
        return object;
    }

    private static String uuid(JsonNode node)
    {
        if (!node.isString()) throw invalid("实测请求的标识格式无效");
        String value = node.stringValue().toLowerCase(Locale.ROOT);
        if (!UUID.matcher(value).matches()) throw invalid("实测请求的标识格式无效");
        return value;
    }

    private static String text(JsonNode node, int max)
    {
        if (!node.isString()) throw invalid("实测字段须为文本");
        String value = trimText(node.stringValue());
        if (value.isEmpty() || value.length() > max)
            throw invalid("实测文本不能为空，最多 " + max + " 个字符");
        if (value.indexOf('\0') >= 0 || !StandardCharsets.UTF_8.newEncoder().canEncode(value))
            throw invalid("实测文本包含无效字符");
        return value;
    }

    static String trimText(String raw)
    {
        int start = 0;
        int end = raw.length();
        while (start < end && trimSpace(raw.charAt(start))) start++;
        while (end > start && trimSpace(raw.charAt(end - 1))) end--;
        return raw.substring(start, end);
    }

    // 与桌面 String.trim() 一致，包括不换行空格和 BOM，避免同一件号落入不同复测链。
    private static boolean trimSpace(char value)
    {
        return Character.isSpaceChar(value) || (value >= '\t' && value <= '\r') || value == '\uFEFF';
    }

    private static ResponseStatusException invalid(String reason)
    {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, reason);
    }
}
