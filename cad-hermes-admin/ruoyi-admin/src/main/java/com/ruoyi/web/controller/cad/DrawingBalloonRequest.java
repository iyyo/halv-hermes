package com.ruoyi.web.controller.cad;

import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * 只接受图版、工序、标泡模式及排布草稿，保留待调整项的空中心。
 * @author wwj
 */
final class DrawingBalloonRequest
{
    static final long MAX_REVISION = 9_007_199_254_740_991L;
    private static final Pattern UUID = Pattern.compile(
        "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
        + "|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff");

    record Target(String jobId, String operation, String mode) {}
    record Save(Target target, String requestId, long revision, JsonNode rows, Map<String, ObjectNode> byKey,
        List<String> itemIds) {}

    private DrawingBalloonRequest() {}

    static Target read(JsonNode body)
    {
        fields(body, "jobId", "operation", "mode");
        return target(body);
    }

    static Save save(JsonNode body)
    {
        if (body != null && body.has("itemIds"))
            fields(body, "jobId", "operation", "mode", "revision", "rows", "requestId", "itemIds");
        else fields(body, "jobId", "operation", "mode", "revision", "rows", "requestId");
        Target target = target(body);
        List<String> itemIds = itemIds(body.get("itemIds"));
        String requestId = uuid(body.get("requestId"));
        JsonNode revision = body.get("revision");
        if (!revision.isIntegralNumber() || !revision.canConvertToLong()
            || revision.longValue() < 0 || revision.longValue() > MAX_REVISION)
            throw invalid("气泡修订号必须为非负安全整数");
        JsonNode source = body.get("rows");
        if (!source.isArray() || source.isEmpty() || source.size() > 2048)
            throw invalid("每次须保存 1 至 2048 个气泡");

        JsonNode rows = source.deepCopy();
        var byKey = new HashMap<String, ObjectNode>();
        var used = new HashSet<Integer>();
        for (JsonNode node : rows)
        {
            ObjectNode row = fields(node, "key", "number", "signature", "center", "locked", "retired");
            String key = text(row.get("key"), 1024);
            row.put("key", key);
            row.put("signature", text(row.get("signature"), 128));
            JsonNode number = row.get("number");
            if (!number.isIntegralNumber() || !number.canConvertToInt()
                || number.intValue() < 1 || number.intValue() > 999999)
                throw invalid("气泡编号必须为 1 至 999999 的整数");
            if (byKey.put(key, row) != null || !used.add(number.intValue()))
                throw invalid("气泡标识或编号重复，停用项也须保留独立编号");
            checkPosition(row);
        }
        return new Save(target, requestId, revision.longValue(), rows, byKey, itemIds);
    }

    private static List<String> itemIds(JsonNode ids)
    {
        if (ids == null) return null;
        if (!ids.isArray() || ids.isEmpty() || ids.size() > 2048)
            throw invalid("工序检验范围须包含 1 至 2048 个特性");
        var selected = new LinkedHashSet<String>();
        for (JsonNode id : ids)
            if (!selected.add(text(id, 512))) throw invalid("工序检验特性不能重复");
        return List.copyOf(selected);
    }

    static Target target(JsonNode body)
    {
        JsonNode mode = body.get("mode");
        if (!mode.isString() || !("group".equals(mode.stringValue()) || "hole".equals(mode.stringValue())))
            throw invalid("请选择按组或逐孔标泡");
        return new Target(uuid(body.get("jobId")), text(body.get("operation"), 64), mode.stringValue());
    }

    private static void checkPosition(ObjectNode row)
    {
        JsonNode locked = row.get("locked");
        if (!locked.isBoolean() || !row.get("retired").isBoolean())
            throw invalid("气泡锁定和停用状态须为布尔值");
        JsonNode center = row.get("center");
        if (center.isNull())
        {
            if (locked.booleanValue()) throw invalid("锁定气泡前请先指定中心位置");
            return;
        }
        if (!center.isArray() || center.size() != 2) throw invalid("气泡中心须包含两个坐标");
        for (JsonNode coordinate : center)
        {
            if (!coordinate.isNumber() || !Double.isFinite(coordinate.asDouble()) || Math.abs(coordinate.asDouble()) > 1e8)
                throw invalid("气泡中心坐标超出有效范围");
        }
    }

    static ObjectNode fields(JsonNode node, String... names)
    {
        if (!(node instanceof ObjectNode object) || object.size() != names.length)
            throw invalid("气泡请求字段缺失或包含未允许的字段");
        for (String name : names)
            if (!object.has(name)) throw invalid("气泡请求缺少字段 " + name);
        return object;
    }

    static String uuid(JsonNode node)
    {
        if (!node.isString()) throw invalid("图版或请求标识无效");
        String value = node.stringValue().toLowerCase(Locale.ROOT);
        if (!UUID.matcher(value).matches()) throw invalid("图版或请求标识无效");
        return value;
    }

    static String text(JsonNode node, int max)
    {
        if (!node.isString()) throw invalid("工序、气泡标识和签名须为文本");
        String raw = node.stringValue();
        int start = 0;
        int end = raw.length();
        while (start < end && trimSpace(raw.charAt(start))) start++;
        while (end > start && trimSpace(raw.charAt(end - 1))) end--;
        if (start == end || end - start > max)
            throw invalid("气泡文本不能为空，最多 " + max + " 个字符");
        String value = raw.substring(start, end);
        if (value.indexOf('\0') >= 0 || !StandardCharsets.UTF_8.newEncoder().canEncode(value))
            throw invalid("气泡文本包含无效字符");
        return value;
    }

    // 工序和稳定标识按桌面 String.trim() 处理，包括不换行空格和 BOM。
    private static boolean trimSpace(char value)
    {
        return Character.isSpaceChar(value) || (value >= '\t' && value <= '\r') || value == '\uFEFF';
    }

    private static ResponseStatusException invalid(String reason)
    {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, reason);
    }
}
