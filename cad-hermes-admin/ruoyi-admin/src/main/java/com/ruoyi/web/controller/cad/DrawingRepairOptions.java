package com.ruoyi.web.controller.cad;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * 修复候选以已授权工单的图版为起点，只比较归档时固化的检验清单。
 * @author wwj
 */
public class DrawingRepairOptions
{
    public record Change(String name, String before, String after) {}
    public record Option(String jobId, LocalDateTime createdAt, List<Change> changes) {}
    private record Source(String job, long owner, String device, LocalDateTime since, JsonNode sheet) {}

    private static final JsonMapper JSON = new JsonMapper();
    private final JdbcTemplate jdbc;

    DrawingRepairOptions(JdbcTemplate jdbc)
    {
        this.jdbc = jdbc;
    }

    List<Option> list(long tenantId, String ticketId)
    {
        return candidates(tenantId, ticketId, null);
    }

    Option require(long tenantId, String ticketId, String jobId)
    {
        if (jobId == null || !jobId.matches(DrawingJobController.JOB_ID))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请选择有效的修复版本");
        return candidates(tenantId, ticketId, jobId).stream().findFirst()
            .orElseThrow(() -> new ResponseStatusException(HttpStatus.CONFLICT, "修复版不可用，请刷新后选择原图的直接改版"));
    }

    private Source source(long tenantId, String ticketId)
    {
        return jdbc.query("""
            select a.id, a.user_id, a.device_fingerprint, m.valid_from, i.manifest_json
            from cad_drawing_feedback t
            join cad_feedback_member m on m.user_id=t.user_id and m.tenant_id=t.tenant_id
            join sys_user u on u.user_id=t.user_id and u.status='0' and u.del_flag='0'
            join cad_desktop_drawing_archive a on a.id=t.drawing_id and a.user_id=t.user_id
            join cad_drawing_inspection_archive i on i.job_id=a.id
            where t.tenant_id=? and t.id=? and m.valid_from<=current_timestamp(3)
              and t.created_at>=m.valid_from and a.created_at>=m.valid_from
            """, (row, index) -> new Source(row.getString(1), row.getLong(2), row.getString(3),
                row.getTimestamp(4).toLocalDateTime(), JSON.readTree(row.getString(5))), tenantId, ticketId)
            .stream().findFirst().orElse(null);
    }

    private List<Option> candidates(long tenantId, String ticketId, String requested)
    {
        Source source = source(tenantId, ticketId);
        if (source == null || !source.job.equals(source.sheet.path("jobId").stringValue())) return List.of();
        var original = characteristics(source.sheet);
        var result = new ArrayList<Option>();
        jdbc.query("""
            select a.id, a.created_at, i.manifest_json
            from cad_drawing_revision r
            join cad_desktop_drawing_archive a on a.id=r.job_id
            join cad_drawing_inspection_archive i on i.job_id=r.job_id
            where r.parent_id=? and a.user_id=? and a.device_fingerprint=? and a.created_at>=?
              and r.job_id<>r.parent_id and (? is null or r.job_id=?)
            order by a.created_at desc, a.id
            """, row -> {
                String jobId = row.getString(1);
                JsonNode sheet = JSON.readTree(row.getString(3));
                if (!jobId.equals(sheet.path("jobId").stringValue())
                    || !source.job.equals(sheet.path("parentId").stringValue())) return;
                // 归档校验保证同一清单内的全部特性属于同一图纸族和零件。
                JsonNode first = source.sheet.at("/items/0/design");
                JsonNode second = sheet.at("/items/0/design");
                if (!first.get("drawingId").equals(second.get("drawingId"))
                    || !first.get("part").equals(second.get("part"))) return;
                result.add(new Option(jobId, row.getTimestamp(2).toLocalDateTime(),
                    differences(original, characteristics(sheet))));
            }, source.job, source.owner, source.device, source.since, requested, requested);
        return result;
    }

    private record Value(String name, String statement, String nominal, String limits)
    {
        String describe(boolean showNominal)
        {
            return statement + (showNominal ? "（" + nominal + "）" : "") + limits;
        }
    }

    private static String number(JsonNode value)
    {
        return value.isNull() ? "待核" : value.decimalValue().stripTrailingZeros().toPlainString();
    }

    private static Map<String, Value> characteristics(JsonNode sheet)
    {
        var result = new LinkedHashMap<String, Value>();
        for (var item : sheet.get("items"))
        {
            String id = item.get("itemId").stringValue();
            JsonNode design = item.get("design");
            String name = design.get("name").stringValue();
            String unit = design.get("unit").stringValue();
            String nominal = number(design.get("nominal")) + " " + unit;
            var lower = design.get("lowerLimit");
            var upper = design.get("upperLimit");
            String limits = lower.isNull() && upper.isNull() ? ""
                : "，极限 " + number(lower) + " ～ " + number(upper) + " " + unit;
            result.put(id, new Value(name, design.get("statement").stringValue(), nominal, limits));
            // 孔径每孔一个测点，分度圆及沉孔等关联尺寸不重复计数。
            if ("flange".equals(design.get("part").stringValue()) && id.endsWith("/holeDiameter"))
            {
                String[] path = id.split("/");
                String group = path.length == 3 ? path[1].toUpperCase(java.util.Locale.ROOT) + " " : "";
                String count = item.get("positions").size() + " 个";
                result.put(id + "/count", new Value(group + "孔数", count, count, ""));
            }
        }
        return result;
    }

    private static List<Change> differences(Map<String, Value> original, Map<String, Value> revised)
    {
        var changes = new ArrayList<Change>();
        original.forEach((id, before) -> {
            var after = revised.remove(id);
            if (before.equals(after)) return;
            if (after == null)
            {
                changes.add(new Change(before.name, before.describe(false), "已移除"));
                return;
            }
            boolean showNominal = before.statement.equals(after.statement) && !before.nominal.equals(after.nominal);
            String name = before.name.equals(after.name) ? before.name : before.name + " → " + after.name;
            changes.add(new Change(name, before.describe(showNominal), after.describe(showNominal)));
        });
        revised.values().forEach(value -> changes.add(new Change(value.name, "原版无此项", value.describe(false))));
        return changes;
    }
}
