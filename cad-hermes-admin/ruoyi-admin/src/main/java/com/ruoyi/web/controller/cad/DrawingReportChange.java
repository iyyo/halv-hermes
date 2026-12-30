package com.ruoyi.web.controller.cad;

import java.util.HashMap;
import java.util.Map;
import java.util.TreeMap;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * 已核对的排布中每个编号唯一，同一编号的全部测点共享变更状态。
 * @author wwj
 */
record DrawingReportChange(String label, String name, String itemId)
{
    private static final JsonMapper JSON = new JsonMapper();

    static String pointLabel(String change)
    {
        return switch (change)
        {
            case "initial" -> "初始";
            case "same" -> "沿用";
            case "new" -> "新增";
            case "recheck" -> "待复验";
            default -> throw new IllegalArgumentException("气泡变更类型无效");
        };
    }

    static Map<Integer, DrawingReportChange> byNumber(JsonNode points, JsonNode rows)
    {
        var changes = new TreeMap<Integer, DrawingReportChange>();
        var names = new HashMap<String, String>();
        for (JsonNode point : points)
        {
            String item = point.get("itemId").stringValue();
            String name = point.get("design").path("name").stringValue("");
            names.put(item, name);
            String change = point.get("change").stringValue();
            if ("new".equals(change) || "recheck".equals(change))
                changes.putIfAbsent(point.get("number").intValue(), new DrawingReportChange(pointLabel(change), name, item));
        }
        for (JsonNode row : rows)
        {
            if (!row.path("retired").asBoolean(false)) continue;
            String item = retiredItemId(row.path("key").stringValue(""));
            changes.put(row.get("number").intValue(), new DrawingReportChange("停用", names.getOrDefault(item, ""), item));
        }
        return changes;
    }

    // 停用项没有测点。仅从 [特性 ID, 孔实例或 null] 取 ID，旧版不透明键只保留编号。
    private static String retiredItemId(String key)
    {
        if (!key.startsWith("[")) return "";
        try
        {
            JsonNode parts = JSON.readTree(key);
            if (parts.isArray() && parts.size() == 2 && (parts.get(1).isNull() || parts.get(1).isString()))
                return parts.get(0).stringValue("");
            return "";
        }
        catch (JacksonException invalidKey)
        {
            return "";
        }
    }
}
