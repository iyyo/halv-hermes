package com.ruoyi.web.controller.cad;

import com.ruoyi.web.controller.cad.DrawingRuleRequest.Draft;
import com.ruoyi.web.controller.cad.DrawingRuleRequest.Publication;
import com.ruoyi.web.controller.cad.DrawingRuleRequest.Review;
import com.ruoyi.web.controller.cad.DrawingRuleRequest.Scope;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDate;
import java.util.HexFormat;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;
import static com.ruoyi.web.controller.cad.DrawingRuleRequest.conflict;

/**
 * 企业阀杆方头对边规则。审核引用不可变提案，版本按租户、系列、工序、端侧独立递增。
 * @author wwj
 */
@Service
@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
public class DrawingRuleService
{
    private final JdbcTemplate jdbc;
    private final JsonMapper json;
    private final DrawingFeedbackService feedback;
    private final DrawingRuleQueries queries;

    public DrawingRuleService(JdbcTemplate jdbc, JsonMapper json, DrawingFeedbackService feedback)
    {
        this.jdbc = jdbc;
        this.json = json;
        this.feedback = feedback;
        this.queries = new DrawingRuleQueries(jdbc, json);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public JsonNode create(long user, JsonNode body)
    {
        Draft draft = DrawingRuleRequest.draft(body);
        String hash = hash(draft);
        long tenant = lockManagers(user);
        var replay = queries.replayCandidate(tenant, user, draft.requestId(), hash, false);
        if (replay != null) return replay;

        Scope scope = draft.scope();
        requireVersion(queries.current(tenant, scope), draft.baseVersion());
        requireOrigin(tenant, scope.series(), draft.sourceId(), draft.feedbackId());
        if (draft.supersedes() != null)
        {
            int changed = jdbc.update("""
                update cad_rule_candidate set state='REPLACED'
                where tenant_id=? and id=? and state in ('PENDING','APPROVED','REJECTED')
                """, tenant, draft.supersedes());
            if (changed != 1) throw conflict("原候选已发布、已被替换或不可用，请刷新");
        }

        String id = UUID.randomUUID().toString();
        write("""
            insert into cad_rule_candidate
              (id,tenant_id,series,operation_name,end_side,side,source_id,feedback_id,location,excerpt,
               valid_from,valid_until,exceptions,example,regression,passed,base_version,supersedes,
               author_id,request_id,request_hash,state)
            values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'PENDING')
            """, id, tenant, scope.series(), scope.operation(), scope.end(), draft.side(), draft.sourceId(),
            draft.feedbackId(), draft.location(), draft.excerpt(), draft.validFrom(), draft.validUntil(),
            draft.exceptions(), draft.example(), draft.regression(), draft.passed(), draft.baseVersion(),
            draft.supersedes(), user, draft.requestId(), hash);
        return queries.candidate(tenant, id);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public JsonNode review(long user, String id, JsonNode body)
    {
        Review review = DrawingRuleRequest.review(id, body);
        String hash = hash(review);
        long tenant = lockManagers(user);
        var replay = queries.replayCandidate(tenant, user, review.requestId(), hash, true);
        if (replay != null) return replay;

        var candidate = queries.candidate(tenant, review.candidateId());
        if (!"PENDING".equals(candidate.get("state").stringValue())) throw conflict("只能审核待审候选");
        if (review.approve())
        {
            int baseVersion = candidate.get("baseVersion").intValue();
            requireVersion(queries.current(tenant, Scope.from(candidate)), baseVersion);
            requireReady(tenant, candidate, baseVersion);
        }
        write("""
            update cad_rule_candidate set state=?,reviewer_id=?,review_note=?,reviewed_at=current_timestamp(3),
              review_approved=?,review_request_id=?,review_hash=? where tenant_id=? and id=? and state='PENDING'
            """, review.approve() ? "APPROVED" : "REJECTED", user, review.note(), review.approve(), review.requestId(),
            hash, tenant, review.candidateId());
        return queries.candidate(tenant, review.candidateId());
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public JsonNode release(long user, JsonNode body)
    {
        Publication request = DrawingRuleRequest.publication(body);
        String hash = hash(request);
        long tenant = lockManagers(user);
        var replay = queries.replayRelease(tenant, user, request.requestId(), hash);
        if (replay != null) return replay;

        ObjectNode candidate = queries.candidate(tenant, request.candidateId());
        Scope scope = Scope.from(candidate);
        var current = queries.current(tenant, scope);
        requireVersion(current, request.baseVersion());
        if (request.baseVersion() == Integer.MAX_VALUE) throw conflict("发布版号已达上限");
        if (request.rollbackTo() == null)
        {
            if (!"APPROVED".equals(candidate.get("state").stringValue())
                || candidate.get("baseVersion").intValue() != request.baseVersion())
                throw conflict("请选择基于当前版本审核通过的候选");
            requireReady(tenant, candidate, request.baseVersion());
            write("""
                update cad_rule_candidate set state='PUBLISHED'
                where tenant_id=? and id=? and state='APPROVED' and base_version=?
                """, tenant, request.candidateId(), request.baseVersion());
        }
        else
        {
            candidate = rollbackTarget(tenant, scope, request, current, candidate);
        }
        boolean cancel = Integer.valueOf(0).equals(request.rollbackTo());
        write("""
            insert into cad_rule_release
              (id,tenant_id,series,operation_name,end_side,version,candidate_id,side,valid_from,valid_until,
               rollback_to,author_id,note,request_id,request_hash)
            values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """, UUID.randomUUID().toString(), tenant, scope.series(), scope.operation(), scope.end(),
            request.baseVersion() + 1, candidate.get("id").stringValue(),
            cancel ? null : candidate.get("side").decimalValue(), candidate.get("validFrom").stringValue(),
            candidate.get("validUntil").stringValue(null), request.rollbackTo(), user, request.note(),
            request.requestId(), hash);
        return queries.current(tenant, scope);
    }

    private ObjectNode rollbackTarget(long tenant, Scope scope, Publication request, ObjectNode current,
        ObjectNode candidate)
    {
        if (current == null || !request.candidateId().equals(current.get("candidateId").stringValue())
            || request.rollbackTo() >= request.baseVersion()) throw conflict("请核对当前候选和回滚目标版号");
        if (request.rollbackTo() == 0)
        {
            if (current.get("side").isNull()) throw conflict("当前版本已撤销");
            return candidate;
        }
        String id = queries.historicalCandidate(tenant, scope, request.rollbackTo());
        var target = queries.candidate(tenant, id);
        if (!"PUBLISHED".equals(target.get("state").stringValue()) || !scope.equals(Scope.from(target)))
            throw conflict("历史审核快照不可用");
        requireReady(tenant, target, request.baseVersion());
        return target;
    }

    private void requireReady(long tenant, ObjectNode candidate, int baseVersion)
    {
        if (!candidate.get("passed").booleanValue()) throw conflict("样图回归未通过");
        String until = candidate.get("validUntil").stringValue(null);
        if (until != null && LocalDate.parse(until).isBefore(DrawingRuleQueries.today()))
            throw conflict("规则已过期，请重新提交候选");
        requireOrigin(tenant, candidate.get("series").stringValue(), candidate.get("sourceId").stringValue(null),
            candidate.get("feedbackId").stringValue(null));
        if (!queries.conflicts(tenant, candidate, baseVersion).isEmpty())
            throw conflict("存在其他尺寸的重叠候选，请先处理冲突");
    }

    private void requireOrigin(long tenant, String series, String sourceId, String feedbackId)
    {
        if (sourceId != null)
        {
            DrawingRuleSourceService.requireSource(jdbc, tenant, sourceId, series);
            return;
        }
        var tickets = jdbc.queryForList("""
            select id from cad_drawing_feedback where tenant_id=? and id=? and state in ('RESOLVED','CLOSED') for update
            """, String.class, tenant, feedbackId);
        if (tickets.isEmpty()) throw DrawingRuleRequest.invalid("请选用本企业已解决或已关闭的工单");
    }

    private long lockManagers(long user)
    {
        long tenant = feedback.member(user, true).tenant();
        // 首版尚无发布行可锁。同企业按固定顺序锁管理成员，等待后再读请求回执、候选与最新版本。
        var managers = jdbc.queryForList("""
            select user_id from cad_feedback_member where tenant_id=? and can_manage=true order by user_id for update
            """, Long.class, tenant);
        if (!managers.contains(user)) throw conflict("企业成员权限已变化，请重新登录");
        return tenant;
    }

    private static int currentVersion(ObjectNode current)
    {
        return current == null ? 0 : current.get("version").intValue();
    }

    private static void requireVersion(ObjectNode current, int expected)
    {
        if (currentVersion(current) != expected) throw conflict("规则版本已变化，请刷新并核对最新版本");
    }

    private void write(String sql, Object... args)
    {
        try
        {
            if (jdbc.update(sql, args) != 1) throw conflict("候选状态已变化，请刷新");
        }
        catch (DuplicateKeyException duplicate)
        {
            throw conflict("规则请求或版号已使用，请刷新核对");
        }
    }

    private String hash(Object request)
    {
        try
        {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(json.writeValueAsBytes(request)));
        }
        catch (NoSuchAlgorithmException error)
        {
            throw new IllegalStateException(error);
        }
    }

    public JsonNode candidates(long user, String state, int pageNum, int pageSize)
    {
        return queries.candidates(feedback.member(user, true).tenant(), state, pageNum, pageSize);
    }

    public JsonNode releases(long user, String series, String operation, String end, int pageNum, int pageSize)
    {
        return queries.releases(feedback.member(user, true).tenant(), series, operation, end, pageNum, pageSize);
    }

    public JsonNode usage(long user, String releaseId, int pageNum, int pageSize)
    {
        return queries.usage(feedback.member(user, true).tenant(), releaseId, pageNum, pageSize);
    }

    public JsonNode detail(long user, String id)
    {
        long tenant = feedback.member(user, true).tenant();
        var candidate = queries.candidate(tenant, DrawingRuleRequest.uuid(id));
        Scope scope = Scope.from(candidate);
        var result = json.createObjectNode();
        result.set("candidate", candidate);
        var current = queries.current(tenant, scope);
        result.set("current", current);
        result.putArray("conflicts").addAll(queries.conflicts(tenant, candidate, currentVersion(current)));
        var affected = result.putArray("affected");
        queries.affected(tenant, scope).forEach(affected::add);
        return result;
    }

    public JsonNode current(long user, String series, String operation, String end)
    {
        long tenant = feedback.member(user, true).tenant();
        var result = json.createObjectNode();
        result.set("current", queries.current(tenant, new Scope(series, operation, end)));
        return result;
    }

    public JsonNode resolve(long user, JsonNode body)
    {
        long tenant = feedback.member(user, false).tenant();
        var release = queries.current(tenant, DrawingRuleRequest.resolve(body));
        var result = json.createObjectNode().putNull("rule");
        if (release == null || !release.get("active").booleanValue()) return result;
        var candidate = queries.candidate(tenant, release.get("candidateId").stringValue());
        var rule = result.putObject("rule").put("releaseId", release.get("id").stringValue())
            .put("location", candidate.get("location").stringValue());
        for (String key : new String[] { "series", "operation", "end", "version", "side", "validFrom", "validUntil" })
            rule.set(key, release.get(key));
        return result;
    }
}
