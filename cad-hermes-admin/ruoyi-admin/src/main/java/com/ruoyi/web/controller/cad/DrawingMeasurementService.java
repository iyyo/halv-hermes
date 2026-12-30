package com.ruoyi.web.controller.cad;

import com.ruoyi.web.controller.cad.DrawingFeedbackService.Member;
import com.ruoyi.web.controller.cad.DrawingMeasurementRequest.Scope;
import com.ruoyi.web.controller.cad.DrawingMeasurementRequest.Submission;
import com.ruoyi.web.controller.cad.DrawingMeasurementRequest.Target;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * 按图版、工件与测点追加读数。复测指向上一条记录，保留各次提交时的图纸快照和待复核原因。
 * @author wwj
 */
@Service
public class DrawingMeasurementService
{
    private static final ZoneId BUSINESS_ZONE = ZoneId.of("Asia/Shanghai");
    static final String SELECT = """
        select id, user_id, job_id, item_id, position_id, operation_name, batch_no, piece_no,
               request_id, previous_id, input_json, design_json, recorded_ms, reason
        """;
    private static final String FILTER = """
         from cad_drawing_measurement
         where tenant_id=? and user_id=? and device_fingerprint=? and job_id=? and target_hash=? and created_at>=?
        """;

    private final JdbcTemplate jdbc;
    private final JsonMapper json;
    private final DrawingFeedbackService feedback;

    public DrawingMeasurementService(JdbcTemplate jdbc, JsonMapper json, DrawingFeedbackService feedback)
    {
        this.jdbc = jdbc;
        this.json = json;
        this.feedback = feedback;
    }

    private record Access(Member owner, String device, Target target, String hash)
    {
        Object[] parameters(Object... extra)
        {
            var args = new ArrayList<Object>(List.of(owner.tenant(), owner.user(), device, target.jobId(), hash, owner.since()));
            args.addAll(List.of(extra));
            return args.toArray();
        }
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public JsonNode history(long user, String device, JsonNode body)
    {
        var request = DrawingMeasurementRequest.history(body);
        var access = authorize(user, device, request.target(), false);
        long total = jdbc.queryForObject("select count(*)" + FILTER, Long.class, access.parameters());
        var rows = jdbc.query(SELECT + FILTER + " order by event_id desc limit 10 offset ?",
            this::read, access.parameters((request.page() - 1L) * 10));
        ObjectNode result = json.valueToTree(request.target());
        result.put("page", request.page()).put("total", total);
        var records = result.putArray("rows");
        rows.forEach(records::add);
        return result;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public JsonNode save(long user, String device, JsonNode body)
    {
        var request = DrawingMeasurementRequest.submission(body);
        var access = authorize(user, device, request.target(), true);
        // 先识别旧请求，再校验复测链。重放首测时，即使已有复测也应返回原始回执。
        ObjectNode existing = byRequest(access, request.requestId());
        if (existing != null)
        {
            if (!sameRequest(existing, request)) throw conflict("请求标识已用于其他实测内容");
            return existing;
        }
        if (DrawingFlangePosition.DIMENSION.equals(request.design().get("dimensionId").stringValue()))
        {
            var archive = DrawingInspectionArchive.load(jdbc, request.target().jobId());
            if (archive != null) archive.verifyMeasurement(request);
        }
        String latest = jdbc.queryForList("select id" + FILTER + " order by event_id desc limit 1 for update",
            String.class, access.parameters()).stream().findFirst().orElse(null);
        if (!Objects.equals(latest, request.previousId())) throw conflict("该测点已有新记录，请刷新后复测");
        insert(access, request);
        ObjectNode saved = byRequest(access, request.requestId());
        if (saved == null) throw conflict("实测记录写入失败，请刷新后重试");
        return saved;
    }

    private Access authorize(long user, String device, Target target, boolean lock)
    {
        Member owner = feedback.member(user, false);
        feedback.requireArchive(owner, device, target.jobId(), lock);
        return new Access(owner, device, target, targetHash(target));
    }

    static String targetHash(Target target)
    {
        // 原始 ID 最长各 512 字符。按 UTF-8 精确区分大小写，避免超长联合索引及数据库排序规则合并件号。
        Scope scope = target.scope();
        String key = String.join("\0", target.itemId(), target.positionId(), scope.operation(), scope.batch(), scope.piece());
        try
        {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(key.getBytes(StandardCharsets.UTF_8)));
        }
        catch (NoSuchAlgorithmException error)
        {
            throw new IllegalStateException("无法生成测点索引", error);
        }
    }

    private ObjectNode byRequest(Access access, String requestId)
    {
        return jdbc.query(SELECT + FILTER + " and request_id=? for update", this::read, access.parameters(requestId))
            .stream().findFirst().orElse(null);
    }

    private static boolean sameRequest(ObjectNode existing, Submission request)
    {
        return Objects.equals(existing.get("previousId").stringValue(null), request.previousId())
            && existing.get("input").equals(request.input())
            && existing.get("design").equals(DrawingMeasurementService::compareDesign, request.design());
    }

    static int compareDesign(JsonNode left, JsonNode right)
    {
        if (left.isNumber() && right.isNumber()) return left.decimalValue().compareTo(right.decimalValue());
        return left.equals(right) ? 0 : 1;
    }

    private void insert(Access access, Submission request)
    {
        Target target = access.target();
        Scope scope = target.scope();
        Instant now = Instant.now();
        try
        {
            jdbc.update("""
                insert into cad_drawing_measurement
                  (id,tenant_id,user_id,device_fingerprint,job_id,request_id,previous_id,target_hash,
                   item_id,position_id,operation_name,batch_no,piece_no,input_json,design_json,reason,recorded_ms)
                values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                """, UUID.randomUUID().toString(), access.owner().tenant(), access.owner().user(), access.device(),
                target.jobId(), request.requestId(), request.previousId(), access.hash(), target.itemId(), target.positionId(),
                scope.operation(), scope.batch(), scope.piece(), json.writeValueAsString(request.input()),
                json.writeValueAsString(request.design()), reason(request.validUntil(), now), now.toEpochMilli());
        }
        catch (DuplicateKeyException duplicate)
        {
            // 同一用户从其他设备、图版或测点复用请求号，不能返回该范围之外的记录。
            throw conflict("请求标识已用于其他实测内容");
        }
    }

    private static String reason(LocalDate validUntil, Instant now)
    {
        if (validUntil == null) return "UNKNOWN_CALIBRATION";
        return validUntil.isBefore(LocalDate.ofInstant(now, BUSINESS_ZONE)) ? "EXPIRED" : "RULE_PENDING";
    }

    private ObjectNode read(ResultSet row, int index) throws SQLException
    {
        return recordOf(json, row);
    }

    static ObjectNode recordOf(JsonMapper json, ResultSet row) throws SQLException
    {
        var scope = new Scope(row.getString("operation_name"), row.getString("batch_no"), row.getString("piece_no"));
        var target = new Target(row.getString("job_id"), row.getString("item_id"), row.getString("position_id"), scope);
        ObjectNode result = json.valueToTree(target);
        result.put("id", row.getString("id"));
        result.put("requestId", row.getString("request_id"));
        result.put("previousId", row.getString("previous_id"));
        result.set("input", json.readTree(row.getString("input_json")));
        result.set("design", json.readTree(row.getString("design_json")));
        result.put("operatorId", Long.toString(row.getLong("user_id")));
        result.put("createdAt", Instant.ofEpochMilli(row.getLong("recorded_ms")).toString());
        result.put("reason", row.getString("reason"));
        return result;
    }

    private static ResponseStatusException conflict(String reason)
    {
        return new ResponseStatusException(HttpStatus.CONFLICT, reason);
    }
}
