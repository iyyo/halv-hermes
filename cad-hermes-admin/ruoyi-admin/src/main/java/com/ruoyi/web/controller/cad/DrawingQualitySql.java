package com.ruoyi.web.controller.cad;

import java.nio.charset.StandardCharsets;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.json.JsonMapper;

/**
 * 归档入口已保证清单内所有检验项属于同一图纸族和规则版本。只在库内取第一项的标识。
 * @author wwj
 */
final class DrawingQualitySql
{
    private static final String ARCHIVES = """
        select a.id, a.created_at, a.user_id, a.device_fingerprint, m.tenant_id, m.valid_from,
               r.parent_id, %s as sheet
        from cad_feedback_member m
        join sys_user u on u.user_id=m.user_id and u.status='0' and u.del_flag='0'
        join cad_desktop_drawing_archive a on a.user_id=m.user_id and a.created_at>=m.valid_from
        join cad_drawing_inspection_archive i on i.job_id=a.id
        left join cad_drawing_revision r on r.job_id=a.id
        where m.tenant_id=? and m.valid_from<=current_timestamp(3)
        """;

    private static final String SAMPLE = """
        select d.id, d.created_at, d.user_id, d.tenant_id, d.valid_from,
               %s as rule_version,
               case when d.parent_id is null and %s then 1 else 0 end as is_first,
               (select e.rating from cad_drawing_rating_event e
                where e.tenant_id=d.tenant_id and e.user_id=d.user_id and e.drawing_id=d.id
                  and e.device_fingerprint=d.device_fingerprint and e.created_at>=d.valid_from
                order by e.event_id desc limit 1) as rating
        from (%s) d
        where %s
        """;

    private static final String TICKETS = """
        join cad_drawing_feedback t on t.tenant_id=s.tenant_id and t.user_id=s.user_id
           and t.drawing_id=s.id and t.created_at>=s.valid_from
        """;

    private static final String FIRST = "s.is_first=1";
    private static final String RATED = FIRST + " and s.rating in ('PASS','ISSUE')";
    private static final String PASSED = FIRST + " and s.rating='PASS'";
    private static final String RESOLVED = "t.state='RESOLVED'";

    private final boolean h2;
    private final String sample;
    private final List<Object> args = new ArrayList<>();

    DrawingQualitySql(JdbcTemplate jdbc, long tenant, LocalDate from, LocalDate to)
    {
        h2 = jdbc.execute((ConnectionCallback<Boolean>) connection ->
            "H2".equals(connection.getMetaData().getDatabaseProductName()));
        args.add(tenant);
        String archives = ARCHIVES.formatted(h2
            ? "(case when i.manifest_json is json then i.manifest_json else '{}' end format json)"
            : "case when json_valid(i.manifest_json) then i.manifest_json else '{}' end");
        if (from != null)
        {
            archives += " and a.created_at>=?";
            args.add(from.atStartOfDay());
        }
        if (to != null && !to.equals(LocalDate.of(9999, 12, 31)))
        {
            archives += " and a.created_at<?";
            args.add(to.plusDays(1).atStartOfDay());
        }
        sample = " from (" + (h2 ? h2Sample(archives) : mysqlSample(archives)) + ") s ";
    }

    private static String mysqlSample(String archives)
    {
        String version = "json_extract(d.sheet,'$.items[0].design.ruleVersion')";
        // 按 UTF-8 字节分组和筛选，避免库默认排序规则合并大小写或尾空格不同的版本。
        return SAMPLE.formatted("cast(json_unquote(" + version + ") as binary)",
            """
            json_extract(d.sheet,'$.parentId') is null
            and lower(json_unquote(json_extract(d.sheet,'$.items[0].design.drawingId')))=d.id
            """, archives,
            "json_unquote(json_extract(d.sheet,'$.jobId'))=d.id and json_type(" + version + ")='STRING'");
    }

    private static String h2Sample(String archives)
    {
        String version = """
            ((d.sheet)."items"[1])."design"."ruleVersion"
            """;
        return SAMPLE.formatted(version, """
            (d.sheet)."parentId" is null
            and lower(cast(((d.sheet)."items"[1])."design"."drawingId" as varchar))=concat('"',d.id,'"')
            """, archives, """
            (d.sheet)."jobId"=d.id and cast(%s as varchar) like '"%%"'
            """.formatted(version));
    }

    String version(ResultSet row, JsonMapper json) throws SQLException
    {
        return h2 ? json.readValue(row.getString("rule_version"), String.class)
            : new String(row.getBytes("rule_version"), StandardCharsets.UTF_8);
    }

    Object[] arguments()
    {
        return args.toArray();
    }

    String summary()
    {
        // 一张图版可以有多张工单，首版按图版去重，工单按单计数。
        return """
            select s.rule_version,
                count(distinct case when %s then s.id end) as first_count,
                count(distinct case when %s then s.id end) as rated_count,
                count(distinct case when %s then s.id end) as passed_count,
                count(t.id) as feedback_count,
                count(case when %s then t.id end) as resolved_count
            """.formatted(FIRST, RATED, PASSED, RESOLVED)
            + sample + "left " + TICKETS + " where s.rule_version<>'' group by s.rule_version";
    }

    String details(DrawingQualityService.Metric metric, boolean filterVersion)
    {
        boolean tickets = metric.tickets();
        String condition = switch (metric)
        {
            case FIRST -> FIRST;
            case RATED -> RATED;
            case PASSED -> PASSED;
            case FEEDBACK -> "t.id is not null";
            case RESOLVED -> RESOLVED;
        };
        return "select s.id, s.created_at, s.rule_version, s.rating"
            + (tickets ? ", t.id as ticket_id, t.state" : "")
            + sample + (tickets ? TICKETS : "")
            + " where s.rule_version<>'' and " + condition + (filterVersion ? " and s.rule_version=?" : "")
            + " order by s.created_at desc,s.id desc" + (tickets ? ",t.id desc" : "") + " limit ? offset ?";
    }

    Object[] pageArguments(String version, int page, int size)
    {
        var parameters = new ArrayList<>(args);
        if (version != null) parameters.add(h2 ? version : version.getBytes(StandardCharsets.UTF_8));
        parameters.add(size);
        parameters.add((page - 1L) * size);
        return parameters.toArray();
    }
}
