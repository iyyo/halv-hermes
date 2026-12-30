package com.ruoyi.web.controller.cad;

import com.ruoyi.web.controller.cad.DrawingBalloonRequest.Target;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Member;
import com.ruoyi.web.controller.cad.DrawingReportRequest.Create;
import java.io.OutputStream;
import java.security.DigestOutputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.cfg.JsonNodeFeature;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * 检验草稿按提交时的气泡排布和最新实测冻结。后续复测、改图或重排保留原始文件。
 * @author wwj
 */
@Service
public class DrawingReportService
{
    private static final int MAX_XLSX_BYTES = 64 * 1024 * 1024;
    private static final String META = """
        select id, request_id, revision, batch_no, piece_no, recorded_ms, point_count, measured_count
        """;
    private static final String FILTER = """
         from cad_drawing_report
         where tenant_id=? and user_id=? and device_fingerprint=? and job_id=?
           and operation_name=? and mode=? and created_at>=?
        """;

    private final JdbcTemplate jdbc;
    private final JsonMapper json;
    private final DrawingFeedbackService feedback;

    public DrawingReportService(JdbcTemplate jdbc, JsonMapper json, DrawingFeedbackService feedback)
    {
        this.jdbc = jdbc;
        this.json = json;
        this.feedback = feedback;
    }

    record Access(Member owner, String device, Target target)
    {
        Object[] parameters(Object... extra)
        {
            var args = new ArrayList<Object>(List.of(owner.tenant(), owner.user(), device, target.jobId(),
                target.operation(), target.mode(), owner.since()));
            args.addAll(List.of(extra));
            return args.toArray();
        }
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public JsonNode create(long user, String device, JsonNode body)
    {
        Create request = DrawingReportRequest.create(body);
        String hash = pointsHash(request.points());
        Access access = authorize(user, device, request.target(), true);
        // 回执丢失后原样重试，即使气泡或实测已有新版本也只读取第一次冻结的回执。
        ObjectNode replay = replay(access, request, hash);
        if (replay != null) return replay;

        var snapshot = DrawingReportSnapshot.capture(jdbc, json, access, request);
        long now = System.currentTimeMillis();
        String id = UUID.randomUUID().toString();
        ObjectNode meta = json.valueToTree(request.target());
        meta.put("revision", request.revision()).put("batch", request.batch()).put("piece", request.piece());
        meta.put("id", id).put("requestId", request.requestId()).put("createdAt", Instant.ofEpochMilli(now).toString());
        meta.put("pointCount", request.points().size()).put("measuredCount", snapshot.measurements().size());
        byte[] xlsx = DrawingReportWorkbook.write(meta, request.points(), snapshot.measurements(), snapshot.plan());
        if (xlsx.length > MAX_XLSX_BYTES)
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "检验作业表超过 64 MiB 下载上限");
        try
        {
            jdbc.update("""
                insert into cad_drawing_report
                  (id,tenant_id,user_id,device_fingerprint,job_id,operation_name,mode,revision,batch_no,piece_no,
                   request_id,points_hash,point_count,measured_count,recorded_ms,plan_json,xlsx)
                values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                """, id, access.owner().tenant(), user, device, request.target().jobId(), request.target().operation(),
                request.target().mode(), request.revision(), request.batch(), request.piece(), request.requestId(),
                hash, request.points().size(), snapshot.measurements().size(), now, json.writeValueAsString(snapshot.plan()), xlsx);
        }
        catch (DuplicateKeyException duplicate)
        {
            throw conflict();
        }
        return meta;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public JsonNode history(long user, String device, JsonNode body)
    {
        var request = DrawingReportRequest.history(body);
        Access access = authorize(user, device, request.target(), false);
        long total = jdbc.queryForObject("select count(*)" + FILTER, Long.class, access.parameters());
        var rows = jdbc.query(META + FILTER + " order by event_id desc limit 10 offset ?",
            (row, index) -> meta(request.target(), row), access.parameters((request.page() - 1L) * 10));
        ObjectNode result = json.createObjectNode().put("total", total);
        result.putArray("rows").addAll(rows);
        return result;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public JsonNode read(long user, String device, JsonNode body)
    {
        var request = DrawingReportRequest.read(body);
        Access access = authorize(user, device, request.target(), false);
        return jdbc.query(META + ", plan_json, xlsx" + FILTER + " and id=?", (row, index) -> {
            ObjectNode result = json.createObjectNode();
            result.set("meta", meta(request.target(), row));
            result.set("plan", json.readTree(row.getString("plan_json")));
            result.put("xlsx", Base64.getEncoder().encodeToString(row.getBytes("xlsx")));
            return result;
        }, access.parameters(request.id())).stream().findFirst()
            .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "检验草稿不可用"));
    }

    private Access authorize(long user, String device, Target target, boolean lock)
    {
        Member owner = feedback.member(user, false);
        feedback.requireArchive(owner, device, target.jobId(), lock);
        return new Access(owner, device, target);
    }

    private ObjectNode replay(Access access, Create request, String hash)
    {
        return jdbc.query(META + ", points_hash" + FILTER + " and request_id=?", (row, index) -> {
            if (row.getLong("revision") != request.revision() || !request.batch().equals(row.getString("batch_no"))
                || !request.piece().equals(row.getString("piece_no")) || !hash.equals(row.getString("points_hash")))
                throw conflict();
            return meta(access.target(), row);
        }, access.parameters(request.requestId())).stream().findFirst().orElse(null);
    }

    private ObjectNode meta(Target target, ResultSet row) throws SQLException
    {
        ObjectNode result = json.valueToTree(target);
        result.put("id", row.getString("id")).put("requestId", row.getString("request_id"));
        result.put("revision", row.getLong("revision"));
        result.put("batch", row.getString("batch_no")).put("piece", row.getString("piece_no"));
        result.put("createdAt", Instant.ofEpochMilli(row.getLong("recorded_ms")).toString());
        result.put("pointCount", row.getInt("point_count")).put("measuredCount", row.getInt("measured_count"));
        return result;
    }

    // JSON 对象属性顺序不影响重放，测点数组顺序决定检验作业表行序。
    private String pointsHash(JsonNode points)
    {
        try
        {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            var output = new DigestOutputStream(OutputStream.nullOutputStream(), digest);
            json.writer().with(JsonNodeFeature.WRITE_PROPERTIES_SORTED).writeValue(output, points);
            return HexFormat.of().formatHex(digest.digest());
        }
        catch (NoSuchAlgorithmException error)
        {
            throw new IllegalStateException("无法生成检验测点摘要", error);
        }
    }

    private static ResponseStatusException conflict()
    {
        return new ResponseStatusException(HttpStatus.CONFLICT, "请求标识已用于其他检验草稿");
    }
}
