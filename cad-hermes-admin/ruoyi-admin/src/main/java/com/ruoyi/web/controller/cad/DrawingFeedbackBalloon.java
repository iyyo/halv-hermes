package com.ruoyi.web.controller.cad;

import com.fasterxml.jackson.annotation.JsonCreator;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Create;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Member;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * 工单保留的气泡定位。修订号属于工序草稿，与工单状态修订相互独立。
 * @author wwj
 */
public record DrawingFeedbackBalloon(String operation, String mode, long revision, String key,
    int number, String signature, String itemId, String problem)
{
    public DrawingFeedbackBalloon
    {
        if (!valid(operation, 64) || !valid(key, 1024) || !valid(signature, 128) || !valid(itemId, 512)
            || !("group".equals(mode) || "hole".equals(mode)) || !("重复".equals(problem) || "错误".equals(problem))
            || revision < 1 || revision > 9_007_199_254_740_991L || number < 1 || number > 999999)
            throw new IllegalArgumentException("气泡反馈定位无效");
    }

    private static boolean valid(String text, int limit)
    {
        return text != null && !text.isBlank() && text.equals(text.strip()) && text.length() <= limit
            && text.indexOf('\0') < 0;
    }

    @JsonCreator(mode = JsonCreator.Mode.DELEGATING)
    public static DrawingFeedbackBalloon decode(JsonNode node)
    {
        JsonNode revision = node.path("revision");
        JsonNode number = node.path("number");
        if (!node.isObject() || node.size() != 8 || !revision.isIntegralNumber() || !revision.canConvertToLong()
            || !number.isIntegralNumber() || !number.canConvertToInt())
            throw new IllegalArgumentException("气泡编号和修订号须为整数");
        return new DrawingFeedbackBalloon(node.path("operation").stringValue(), node.path("mode").stringValue(),
            revision.longValue(), node.path("key").stringValue(), number.intValue(),
            node.path("signature").stringValue(), node.path("itemId").stringValue(), node.path("problem").stringValue());
    }

    void requireLocation(Create input, JsonMapper json)
    {
        // 与桌面候选键 [检验特性 ID, 通孔实例 ID 或 null] 完整比对，禁止借用其他特性或孔位。
        if (input.region() != null || ("group".equals(mode) && input.featureId() != null)
            || !key.equals(json.writeValueAsString(new String[] { itemId, input.featureId() })))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请核对气泡的检验特性和孔位");
    }

    // 调用方已锁定同一设备的图版归档。锁定读可见等待期间刚提交的修订。
    boolean current(JdbcTemplate jdbc, JsonMapper json, Member owner, String device, String jobId)
    {
        return jdbc.query("""
            select revision,rows_json from cad_drawing_balloon
            where tenant_id=? and user_id=? and device_fingerprint=? and job_id=?
              and operation_name=? and mode=? and created_at>=?
            order by revision desc limit 1 for update
            """, (row, index) -> row.getLong("revision") == revision && matches(json, row.getString("rows_json")),
            owner.tenant(), owner.user(), device, jobId, operation, mode, owner.since())
            .stream().findFirst().orElse(false);
    }

    private boolean matches(JsonMapper json, String stored)
    {
        var plan = json.createObjectNode();
        DrawingBalloonScope.unpack(plan, json.readTree(stored));
        if (plan.has("itemIds") && plan.get("itemIds").valueStream().noneMatch(id -> itemId.equals(id.stringValue())))
            return false;
        for (JsonNode row : plan.get("rows"))
        {
            if (key.equals(row.path("key").stringValue()))
                return row.path("retired").isBoolean() && !row.path("retired").booleanValue()
                    && row.path("number").isIntegralNumber() && row.path("number").longValue() == number
                    && signature.equals(row.path("signature").stringValue());
        }
        return false;
    }
}
