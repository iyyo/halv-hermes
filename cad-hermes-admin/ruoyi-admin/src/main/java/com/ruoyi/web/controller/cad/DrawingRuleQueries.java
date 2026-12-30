package com.ruoyi.web.controller.cad;

import com.ruoyi.web.controller.cad.DrawingRuleRequest.Scope;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;
import static com.ruoyi.web.controller.cad.DrawingRuleRequest.*;

/** @author wwj */
final class DrawingRuleQueries
{
    private static final String SCOPE = "tenant_id=? and series=? and operation_name=? and end_side=?";
    private static final String RELEASE = """
        select r.*, not exists (
            select 1 from cad_rule_release newer
            where newer.tenant_id=r.tenant_id and newer.series=r.series and newer.operation_name=r.operation_name
              and newer.end_side=r.end_side and newer.version>r.version
        ) as is_latest
        """;
    private static final Set<String> STATES = Set.of("PENDING", "REJECTED", "APPROVED", "REPLACED", "PUBLISHED");

    private final JdbcTemplate jdbc;
    private final JsonMapper json;

    DrawingRuleQueries(JdbcTemplate jdbc, JsonMapper json)
    {
        this.jdbc = jdbc;
        this.json = json;
    }

    static LocalDate today()
    {
        return LocalDate.now(ZoneId.of("Asia/Shanghai"));
    }

    ObjectNode candidate(long tenant, String id)
    {
        return jdbc.query("select * from cad_rule_candidate where tenant_id=? and id=?", this::readCandidate,
            tenant, id).stream().findFirst().orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "规则候选不存在或不可用"));
    }

    ObjectNode current(long tenant, Scope scope)
    {
        return jdbc.query("select r.*, true as is_latest from cad_rule_release r where " + SCOPE
            + " order by version desc limit 1", this::readRelease, scope.args(tenant)).stream().findFirst().orElse(null);
    }

    String historicalCandidate(long tenant, Scope scope, int version)
    {
        LocalDate now = today();
        return jdbc.queryForList("select candidate_id from cad_rule_release where " + SCOPE
            + " and version=? and side is not null and valid_from<=? and (valid_until is null or valid_until>=?)",
            String.class, tenant, scope.series(), scope.operation(), scope.end(), version, now, now)
            .stream().findFirst().orElseThrow(() -> conflict("请选择可恢复的历史发布版本"));
    }

    ObjectNode replayCandidate(long tenant, long user, String requestId, String hash, boolean review)
    {
        String filter = review ? "reviewer_id=? and review_request_id=?" : "author_id=? and request_id=?";
        return jdbc.query("select * from cad_rule_candidate where tenant_id=? and " + filter, (row, index) -> {
            requireSame(hash, row.getString(review ? "review_hash" : "request_hash"));
            ObjectNode result = readCandidate(row, index);
            if (review) return result.put("state", row.getBoolean("review_approved") ? "APPROVED" : "REJECTED");
            return result.put("state", "PENDING").putNull("reviewerId").putNull("reviewNote").putNull("reviewedAt");
        }, tenant, user, requestId).stream().findFirst().orElse(null);
    }

    ObjectNode replayRelease(long tenant, long user, String requestId, String hash)
    {
        return jdbc.query(RELEASE + " from cad_rule_release r where tenant_id=? and author_id=? and request_id=?",
            (row, index) -> {
                requireSame(hash, row.getString("request_hash"));
                return readRelease(row, index);
            }, tenant, user, requestId).stream().findFirst().orElse(null);
    }

    private static void requireSame(String expected, String actual)
    {
        if (!expected.equals(actual)) throw conflict("请求标识已用于其他规则操作内容");
    }

    List<ObjectNode> conflicts(long tenant, ObjectNode candidate, int baseVersion)
    {
        Scope scope = Scope.from(candidate);
        LocalDate until = LocalDate.parse(candidate.get("validUntil").stringValue("9999-12-31"));
        LocalDate start = LocalDate.parse(candidate.get("validFrom").stringValue());
        LocalDate now = today();
        if (until.isBefore(now)) return List.of();
        // 并发落选的旧候选须重新送审。回滚也只与当前基准版上仍可发布的候选比较。
        return jdbc.query("select * from cad_rule_candidate where " + SCOPE + """
             and base_version=? and state in ('PENDING','APPROVED') and id<>? and side<>?
             and valid_from<=? and (valid_until is null or valid_until>=?)
             order by created_at desc,id desc
            """, this::readCandidate, tenant, scope.series(), scope.operation(), scope.end(),
            baseVersion, candidate.get("id").stringValue(), candidate.get("side").decimalValue(), until,
            start.isBefore(now) ? now : start);
    }

    List<String> affected(long tenant, Scope scope)
    {
        return jdbc.queryForList("select distinct job_id from cad_rule_usage where " + SCOPE + " order by job_id",
            String.class, scope.args(tenant));
    }

    JsonNode usage(long tenant, String releaseId, int pageNum, int pageSize)
    {
        var args = new ArrayList<Object>();
        args.add(tenant);
        args.add(DrawingRuleRequest.uuid(releaseId));
        return page("select job_id,release_id,version,side,created_at",
            " from cad_rule_usage where tenant_id=? and release_id=?", args, "created_at desc,job_id desc",
            (row, index) -> json.createObjectNode().put("jobId", row.getString("job_id"))
                .put("releaseId", row.getString("release_id")).put("version", row.getInt("version"))
                .put("side", row.getBigDecimal("side"))
                .put("createdAt", row.getTimestamp("created_at").toLocalDateTime().toString()), pageNum, pageSize);
    }

    JsonNode candidates(long tenant, String state, int pageNum, int pageSize)
    {
        String filter = " from cad_rule_candidate where tenant_id=?";
        var args = new ArrayList<Object>();
        args.add(tenant);
        if (state != null)
        {
            if (!STATES.contains(state)) throw invalid("候选状态无效");
            filter += " and state=?";
            args.add(state);
        }
        return page("select *", filter, args, "created_at desc,id desc", this::readCandidate, pageNum, pageSize);
    }

    JsonNode releases(long tenant, String series, String operation, String end, int pageNum, int pageSize)
    {
        String filter = " from cad_rule_release r where tenant_id=?";
        var args = new ArrayList<Object>();
        args.add(tenant);
        if (series != null)
        {
            filter += " and series=?";
            args.add(scopeText(series));
        }
        if (operation != null)
        {
            filter += " and operation_name=?";
            args.add(scopeText(operation));
        }
        if (end != null)
        {
            if (!Set.of("left", "right").contains(end)) throw invalid("请选择左端或右端");
            filter += " and end_side=?";
            args.add(end);
        }
        String order = args.size() == 4 ? "version desc" : "created_at desc,version desc,id desc";
        return page(RELEASE, filter, args, order, this::readRelease, pageNum, pageSize);
    }

    private ObjectNode page(String select, String filter, List<Object> args, String order, RowMapper<ObjectNode> mapper,
        int pageNum, int pageSize)
    {
        DrawingRuleRequest.page(pageNum, pageSize);
        long count = jdbc.queryForObject("select count(*)" + filter, Long.class, args.toArray());
        args.add(pageSize);
        args.add((pageNum - 1L) * pageSize);
        var rows = jdbc.query(select + filter + " order by " + order + " limit ? offset ?", mapper, args.toArray());
        ObjectNode result = json.createObjectNode().put("total", count);
        result.putArray("rows").addAll(rows);
        return result;
    }

    private ObjectNode shared(ResultSet row) throws SQLException
    {
        return json.createObjectNode().put("id", row.getString("id")).put("series", row.getString("series"))
            .put("operation", row.getString("operation_name")).put("end", row.getString("end_side"))
            .put("side", row.getBigDecimal("side")).put("validFrom", row.getString("valid_from"))
            .put("validUntil", row.getString("valid_until")).put("authorId", row.getString("author_id"))
            .put("createdAt", row.getTimestamp("created_at").toLocalDateTime().toString());
    }

    private ObjectNode readCandidate(ResultSet row, int index) throws SQLException
    {
        var time = row.getTimestamp("reviewed_at");
        return shared(row).put("requestId", row.getString("request_id")).put("state", row.getString("state"))
            .put("sourceId", row.getString("source_id")).put("feedbackId", row.getString("feedback_id"))
            .put("location", row.getString("location")).put("excerpt", row.getString("excerpt"))
            .put("exceptions", row.getString("exceptions")).put("example", row.getString("example"))
            .put("regression", row.getString("regression")).put("passed", row.getBoolean("passed"))
            .put("baseVersion", row.getInt("base_version")).put("supersedes", row.getString("supersedes"))
            .put("reviewerId", row.getString("reviewer_id")).put("reviewNote", row.getString("review_note"))
            .put("reviewedAt", time == null ? null : time.toLocalDateTime().toString());
    }

    private ObjectNode readRelease(ResultSet row, int index) throws SQLException
    {
        LocalDate now = today();
        LocalDate until = row.getObject("valid_until", LocalDate.class);
        boolean active = row.getBoolean("is_latest") && row.getBigDecimal("side") != null
            && !row.getObject("valid_from", LocalDate.class).isAfter(now) && (until == null || !until.isBefore(now));
        return shared(row).put("candidateId", row.getString("candidate_id")).put("version", row.getInt("version"))
            .put("rollbackTo", row.getObject("rollback_to", Integer.class)).put("note", row.getString("note"))
            .put("active", active);
    }
}
