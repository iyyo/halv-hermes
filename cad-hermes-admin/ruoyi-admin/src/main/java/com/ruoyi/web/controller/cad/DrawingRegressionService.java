package com.ruoyi.web.controller.cad;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDateTime;
import java.util.HexFormat;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;

/**
 * 每次通过修订只入集一次。预览、审核和下载都从当前归属及原始图版重新计算。
 * @author wwj
 */
@Service
public class DrawingRegressionService
{
    public record Approval(int revision, String digest, Boolean confirmDefect) {}
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record View(int revision, String phase, String reason, String digest, DrawingRegressionSample sample) {}
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record Entry(String ticketId, int revision, boolean active, LocalDateTime createdAt, DrawingRegressionSample sample) {}
    public record Page(List<Entry> rows, long total) {}

    private final JdbcTemplate jdbc;
    private final JsonMapper json;
    private final DrawingRegressionSource source;

    public DrawingRegressionService(JdbcTemplate jdbc, JsonMapper json)
    {
        this.jdbc = jdbc;
        this.json = json;
        this.source = new DrawingRegressionSource(jdbc, json);
    }

    @Transactional(readOnly = true)
    public View preview(long user, String id)
    {
        long tenant = DrawingFeedbackService.member(jdbc, user, true).tenant();
        return current(tenant, id, revision(tenant, id, false));
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public View approve(long user, String id, Approval input)
    {
        long tenant = DrawingFeedbackService.member(jdbc, user, true).tenant();
        if (input == null || input.revision() < 1 || !Boolean.TRUE.equals(input.confirmDefect())
            || input.digest() == null || !input.digest().matches("[0-9a-f]{64}"))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请确认孔数缺陷并授权本企业使用脱敏样本");

        // 和工单流转共用同一行锁。网络重试只返回已确认的同一份样本。
        int revision = revision(tenant, id, true);
        if (revision != input.revision()) throw DrawingFeedbackService.conflict();
        View view = current(tenant, id, revision);
        if (!input.digest().equals(view.digest())) throw stale();
        if ("ACTIVE".equals(view.phase())) return view;
        jdbc.update("""
            insert into cad_feedback_regression
                (tenant_id,ticket_id,accepted_revision,submitted_revision,approved_by,digest,sample_json)
            values (?,?,?,?,?,?,?)
            """, tenant, id, revision, revision - 1, user, view.digest(), json.writeValueAsString(view.sample()));
        return new View(revision, "ACTIVE", "已加入本企业回归集", view.digest(), view.sample());
    }

    @Transactional(readOnly = true)
    public DrawingRegressionSample load(long user, String id, int revision)
    {
        long tenant = DrawingFeedbackService.member(jdbc, user, true).tenant();
        if (revision != revision(tenant, id, false)) throw stale();
        var view = current(tenant, id, revision);
        if (!"ACTIVE".equals(view.phase())) throw stale();
        return view.sample();
    }

    @Transactional(readOnly = true)
    public Page list(long user, int page, int size)
    {
        long tenant = DrawingFeedbackService.member(jdbc, user, true).tenant();
        if (page < 1 || size < 1 || size > 100)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请核对回归集页码和每页数量");
        long total = jdbc.queryForObject("select count(*) from cad_feedback_regression where tenant_id=?", Long.class, tenant);
        var rows = jdbc.query(source.history(), (row, index) -> {
            String id = row.getString("ticket_id");
            int revision = row.getInt("accepted_revision");
            String payload = row.getString("sample_json");
            String fingerprint = row.getString("fingerprint");
            boolean active = fingerprint != null
                && digest(tenant, id, revision, fingerprint, payload).equals(row.getString("digest"));
            var sample = active ? json.readValue(payload, DrawingRegressionSample.class) : null;
            return new Entry(id, revision, active, row.getTimestamp("created_at").toLocalDateTime(), sample);
        }, tenant, size, (page - 1L) * size, tenant);
        return new Page(rows, total);
    }

    private int revision(long tenant, String id, boolean lock)
    {
        if (id == null || !id.matches(DrawingJobController.JOB_ID))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请核对工单号");
        return jdbc.queryForList("select revision from cad_drawing_feedback where tenant_id=? and id=?"
            + (lock ? " for update" : ""), Integer.class, tenant, id).stream().findFirst()
            .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "工单不可用"));
    }

    private View current(long tenant, String id, int revision)
    {
        var candidate = source.sample(tenant, id, revision);
        if (candidate.isEmpty())
            return new View(revision, "UNAVAILABLE", "需验证通过的单组通孔法兰孔数修复，且原图和修复版均有完整回读。", null, null);
        var sample = candidate.get().sample();
        String payload = json.writeValueAsString(sample);
        String digest = digest(tenant, id, revision, candidate.get().fingerprint(), payload);
        var saved = jdbc.query("""
            select digest,sample_json,submitted_revision from cad_feedback_regression
            where tenant_id=? and ticket_id=? and accepted_revision=?
            """, (row, index) -> digest.equals(row.getString(1)) && payload.equals(row.getString(2))
                && row.getInt(3) == revision - 1, tenant, id, revision);
        if (saved.isEmpty()) return new View(revision, "READY", "待审核", digest, sample);
        if (!saved.get(0)) return new View(revision, "UNAVAILABLE", "归档与已审核样本不符，请核对原始图版。", null, null);
        return new View(revision, "ACTIVE", "已加入本企业回归集", digest, sample);
    }

    private static String digest(long tenant, String ticket, int revision, String fingerprint, String payload)
    {
        String key = tenant + "/" + ticket + "/" + revision + "/" + fingerprint + "/" + payload;
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(key.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException(error);
        }
    }

    private static ResponseStatusException stale()
    {
        return new ResponseStatusException(HttpStatus.CONFLICT, "工单或脱敏样本已变化，请刷新后重新核对");
    }
}
