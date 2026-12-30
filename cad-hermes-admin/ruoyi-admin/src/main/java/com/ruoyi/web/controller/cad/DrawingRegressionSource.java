package com.ruoyi.web.controller.cad;

import java.util.Optional;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * 仅从验证通过事件的上一次提交取图。工单重开或前后任一图版失去授权会立即断开关联。
 * @author wwj
 */
final class DrawingRegressionSource
{
    record Candidate(DrawingRegressionSample sample, String fingerprint) {}

    private static final String CURRENT = """
        from cad_drawing_feedback f
        join cad_feedback_member m on m.tenant_id=f.tenant_id and m.user_id=f.user_id
        join sys_user u on u.user_id=m.user_id and u.status='0' and u.del_flag='0'
        join cad_feedback_event e on e.ticket_id=f.id and e.tenant_id=f.tenant_id
            and e.revision=f.revision and e.action='ACCEPT' and e.actor_id<>f.assignee
        join cad_feedback_event s on s.ticket_id=f.id and s.tenant_id=f.tenant_id
            and s.revision=e.revision-1 and s.action='SUBMIT' and s.actor_id=f.assignee
        join cad_feedback_repair r on r.ticket_id=f.id and r.tenant_id=f.tenant_id and r.revision=s.revision
        join cad_desktop_drawing_archive a on a.id=f.drawing_id and a.user_id=f.user_id
        join cad_drawing_revision v on v.parent_id=a.id and v.job_id=r.repair_job_id and v.job_id<>v.parent_id
        join cad_desktop_drawing_archive b on b.id=v.job_id and b.user_id=a.user_id
            and b.device_fingerprint=a.device_fingerprint and b.created_at=r.job_created_at
        join cad_drawing_inspection_archive original_sheet on original_sheet.job_id=a.id
        join cad_drawing_inspection_archive repaired_sheet on repaired_sheet.job_id=b.id
        where f.tenant_id=? and f.state='RESOLVED' and f.category='孔位'
            and m.valid_from<=current_timestamp(3) and f.created_at>=m.valid_from
            and a.created_at>=m.valid_from and b.created_at>=m.valid_from
        """;

    // 先分页。仅在库内核对本页两版原始清单的摘要，避免向管理端返回失效样本。
    private static final String HISTORY = """
        select c.ticket_id,c.accepted_revision,c.created_at,c.digest,c.sample_json,
               case when live.id is not null then %s end as fingerprint
        from (select * from cad_feedback_regression where tenant_id=?
              order by created_at desc,ticket_id desc,accepted_revision desc limit ? offset ?) c
        left join (select f.id,f.revision,original_sheet.manifest_json as original_json,
                          repaired_sheet.manifest_json as repaired_json
        """ + CURRENT + """
        ) live on live.id=c.ticket_id and live.revision=c.accepted_revision
            and c.submitted_revision=c.accepted_revision-1
        order by c.created_at desc,c.ticket_id desc,c.accepted_revision desc
        """;

    private final JdbcTemplate jdbc;
    private final JsonMapper json;

    DrawingRegressionSource(JdbcTemplate jdbc, JsonMapper json)
    {
        this.jdbc = jdbc;
        this.json = json;
    }

    String history()
    {
        return HISTORY.formatted(fingerprint("live.original_json", "live.repaired_json"));
    }

    private String fingerprint(String original, String repaired)
    {
        boolean h2 = jdbc.execute((ConnectionCallback<Boolean>) connection ->
            "H2".equals(connection.getMetaData().getDatabaseProductName()));
        String hash = h2 ? "lower(rawtohex(hash('SHA-256', stringtoutf8(%s))))" : "sha2(%s, 256)";
        return "concat(" + hash.formatted(original) + "," + hash.formatted(repaired) + ")";
    }

    Optional<Candidate> sample(long tenant, String ticket, int revision)
    {
        String hash = fingerprint("original_sheet.manifest_json", "repaired_sheet.manifest_json");
        return jdbc.query("select a.id,original_sheet.manifest_json,b.id,repaired_sheet.manifest_json," + hash + " "
            + CURRENT + " and f.id=? and f.revision=?", row -> {
                if (!row.next()) return Optional.empty();
                try {
                    var before = manifest(row.getString(1), row.getString(2));
                    var after = manifest(row.getString(3), row.getString(4));
                    var sample = DrawingRegressionSample.extract(before, after);
                    String digest = row.getString(5);
                    if (sample == null || digest == null) return Optional.empty();
                    return Optional.of(new Candidate(sample, digest));
                } catch (ResponseStatusException | JacksonException invalid) {
                    return Optional.empty();
                }
            }, tenant, ticket, revision);
    }

    private JsonNode manifest(String job, String source)
    {
        return json.readTree(DrawingInspectionArchive.parse(job, source).manifest());
    }
}
