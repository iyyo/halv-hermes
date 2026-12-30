package com.ruoyi.web.controller.cad;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.Locale;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

/** @author wwj */
final class DrawingRuleRequest
{
    record Scope(String series, String operation, String end)
    {
        Scope
        {
            series = scopeText(series);
            operation = scopeText(operation);
            if (!"left".equals(end) && !"right".equals(end)) throw invalid("请选择左端或右端");
        }

        static Scope from(JsonNode node)
        {
            return new Scope(node.path("series").stringValue(null), node.path("operation").stringValue(null),
                node.path("end").stringValue(null));
        }

        Object[] args(long tenant)
        {
            return new Object[] { tenant, series, operation, end };
        }
    }

    record Draft(String requestId, Scope scope, BigDecimal side, String sourceId, String feedbackId,
        String location, String excerpt, LocalDate validFrom, LocalDate validUntil, String exceptions,
        String example, String regression, boolean passed, int baseVersion, String supersedes) {}
    record Review(String requestId, String candidateId, boolean approve, String note) {}
    record Publication(String requestId, String candidateId, int baseVersion, Integer rollbackTo, String note) {}

    private DrawingRuleRequest() {}

    static Scope resolve(JsonNode body)
    {
        fields(body, "series", "operation", "end", "requestId");
        if (body.has("requestId")) uuid(body, "requestId");
        return Scope.from(body);
    }

    static Draft draft(JsonNode body)
    {
        fields(body, "requestId", "series", "operation", "end", "side", "sourceId", "feedbackId", "location",
            "excerpt", "validFrom", "validUntil", "exceptions", "example", "regression", "passed", "baseVersion",
            "supersedes");
        String source = optionalId(body, "sourceId");
        String feedback = optionalId(body, "feedbackId");
        if ((source == null) == (feedback == null)) throw invalid("请指定一份企业资料或一张工单");
        LocalDate from = date(body, "validFrom");
        LocalDate until = body.hasNonNull("validUntil") ? date(body, "validUntil") : null;
        if (until != null && until.isBefore(from)) throw invalid("到期日期不能早于生效日期");
        JsonNode number = body.path("side");
        if (!number.isNumber() || !Double.isFinite(number.asDouble())) throw invalid("请输入方头对边尺寸");
        BigDecimal side = number.decimalValue().stripTrailingZeros();
        if (side.signum() <= 0 || side.scale() > 3 || side.compareTo(BigDecimal.valueOf(10000)) > 0)
            throw invalid("对边尺寸须为 0.001 至 10000 mm，最多三位小数");
        return new Draft(uuid(body, "requestId"), Scope.from(body), side, source, feedback,
            text(body, "location", 512), text(body, "excerpt", 8000), from, until,
            text(body, "exceptions", 2000), text(body, "example", 2000), text(body, "regression", 8000),
            flag(body, "passed"), version(body, "baseVersion"), optionalId(body, "supersedes"));
    }

    static Review review(String id, JsonNode body)
    {
        fields(body, "requestId", "approve", "note");
        return new Review(uuid(body, "requestId"), uuid(id), flag(body, "approve"), text(body, "note", 2000));
    }

    static Publication publication(JsonNode body)
    {
        fields(body, "requestId", "candidateId", "baseVersion", "rollbackTo", "note");
        Integer rollback = body.hasNonNull("rollbackTo") ? version(body, "rollbackTo") : null;
        return new Publication(uuid(body, "requestId"), uuid(body, "candidateId"),
            version(body, "baseVersion"), rollback, text(body, "note", 2000));
    }

    static void page(int pageNum, int pageSize)
    {
        if (pageNum < 1 || pageSize < 1 || pageSize > 50) throw invalid("页码须为正整数，每页 1 至 50 条");
    }

    private static void fields(JsonNode body, String... names)
    {
        if (body == null || !body.isObject() || !Set.of(names).containsAll(body.propertyNames()))
            throw invalid("请核对规则请求字段");
    }

    private static int version(JsonNode body, String name)
    {
        JsonNode value = body.path(name);
        if (!value.isIntegralNumber() || !value.canConvertToInt() || value.intValue() < 0)
            throw invalid("版号须为非负整数");
        return value.intValue();
    }

    private static boolean flag(JsonNode body, String name)
    {
        if (!body.path(name).isBoolean()) throw invalid(name + " 须为布尔值");
        return body.get(name).booleanValue();
    }

    private static LocalDate date(JsonNode body, String name)
    {
        String value = text(body, name, 10);
        try
        {
            LocalDate date = LocalDate.parse(value);
            if (date.getYear() < 1000 || value.length() != 10) throw invalid("请使用 YYYY-MM-DD 日期");
            return date;
        }
        catch (DateTimeParseException error)
        {
            throw invalid("请使用有效的 YYYY-MM-DD 日期");
        }
    }

    private static String optionalId(JsonNode body, String name)
    {
        return body.hasNonNull(name) ? uuid(body, name) : null;
    }

    private static String uuid(JsonNode body, String name)
    {
        return uuid(body.path(name).stringValue(null));
    }

    static String uuid(String value)
    {
        if (value == null || !value.toLowerCase(Locale.ROOT).matches(DrawingJobController.JOB_ID))
            throw invalid("请使用有效的 UUID");
        return value.toLowerCase(Locale.ROOT);
    }

    static String scopeText(String raw)
    {
        String value = raw == null ? "" : trim(raw);
        if (value.isEmpty() || !validText(value, 64) || value.chars().anyMatch(Character::isISOControl))
            throw invalid("系列和工序均需填写，最多 64 个字符");
        return value;
    }

    private static String text(JsonNode body, String name, int limit)
    {
        JsonNode value = body.path(name);
        if (!value.isString()) throw invalid(name + " 须为文本");
        String result = trim(value.stringValue());
        if (!validText(result, limit) || result.isEmpty() && !"exceptions".equals(name))
            throw invalid("请核对 " + name + "，最多 " + limit + " 个字符");
        return result;
    }

    // 保留原 strip() 的空白处理，同时去掉桌面 String.trim() 会清除的不换行空格和 BOM。
    static String trim(String raw)
    {
        int start = 0;
        int end = raw.length();
        while (start < end && trimSpace(raw.charAt(start))) start++;
        while (end > start && trimSpace(raw.charAt(end - 1))) end--;
        return raw.substring(start, end);
    }

    private static boolean trimSpace(char value)
    {
        return Character.isWhitespace(value) || Character.isSpaceChar(value) || value == '\uFEFF';
    }

    private static boolean validText(String value, int limit)
    {
        return value.length() <= limit && value.indexOf('\0') < 0 && StandardCharsets.UTF_8.newEncoder().canEncode(value);
    }

    static ResponseStatusException invalid(String reason)
    {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, reason);
    }

    static ResponseStatusException conflict(String reason)
    {
        return new ResponseStatusException(HttpStatus.CONFLICT, reason);
    }
}
