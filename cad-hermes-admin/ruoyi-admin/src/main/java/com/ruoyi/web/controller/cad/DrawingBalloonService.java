package com.ruoyi.web.controller.cad;

import com.ruoyi.web.controller.cad.DrawingBalloonRequest.Save;
import com.ruoyi.web.controller.cad.DrawingBalloonRequest.Target;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Member;
import java.util.ArrayList;
import java.util.List;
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
 * 每个图版、工序和标泡模式独立修订。归档行锁覆盖请求重放、版本校验及追加快照。
 * @author wwj
 */
@Service
public class DrawingBalloonService
{
    static final String SELECT = """
        select revision, rows_json from cad_drawing_balloon
        where tenant_id=? and user_id=? and device_fingerprint=? and job_id=?
          and operation_name=? and mode=? and created_at>=?
        """;

    private final JdbcTemplate jdbc;
    private final JsonMapper json;
    private final DrawingFeedbackService feedback;

    public DrawingBalloonService(JdbcTemplate jdbc, JsonMapper json, DrawingFeedbackService feedback)
    {
        this.jdbc = jdbc;
        this.json = json;
        this.feedback = feedback;
    }

    private record Access(Member owner, String device, Target target) {}
    private record Snapshot(long revision, JsonNode stored) {}

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public JsonNode read(long user, String device, JsonNode body)
    {
        Target target = DrawingBalloonRequest.read(body);
        Access access = authorize(user, device, target, false);
        return plan(target, latest(access));
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public JsonNode save(long user, String device, JsonNode body)
    {
        Save request = DrawingBalloonRequest.save(body);
        Access access = authorize(user, device, request.target(), true);
        JsonNode stored = DrawingBalloonScope.pack(json, request);
        // 旧请求可能在后续修订完成后重放，先查原回执，再核对当前修订。
        Snapshot replay = find(access, request.requestId());
        if (replay != null)
        {
            if (request.revision() != replay.revision() - 1
                || !replay.stored().equals(DrawingBalloonService::compareValues, stored))
                throw conflict("请求标识已用于其他气泡排布");
            return plan(access.target(), replay);
        }

        Snapshot current = latest(access);
        if (request.revision() != current.revision()) throw conflict("气泡排布已更新，请刷新后再保存");
        for (JsonNode row : DrawingBalloonScope.rows(current.stored()))
        {
            var updated = request.byKey().get(row.get("key").stringValue());
            if (updated == null || updated.get("number").intValue() != row.get("number").intValue())
                throw conflict("请保留已有气泡编号，将移除的气泡标为停用");
            // 停用时沿用原行，恢复后仍可手动移动和解锁。
            if (updated.get("retired").booleanValue()
                && (!row.get("signature").equals(updated.get("signature"))
                    || !row.get("locked").equals(updated.get("locked"))
                    || !row.get("center").equals(DrawingBalloonService::compareValues, updated.get("center"))))
                throw conflict("停用气泡须保留原签名、位置和锁定状态");
        }
        if (request.itemIds() != null)
            DrawingBalloonScope.verify(json, request, DrawingInspectionArchive.load(jdbc, access.target().jobId()));
        Snapshot next = new Snapshot(current.revision() + 1, stored);
        append(access, request.requestId(), next);
        return plan(access.target(), next);
    }

    private Access authorize(long user, String device, Target target, boolean lock)
    {
        Member owner = feedback.member(user, false);
        feedback.requireArchive(owner, device, target.jobId(), lock);
        return new Access(owner, device, target);
    }

    private Snapshot latest(Access access)
    {
        Snapshot current = find(access, null);
        return current == null ? new Snapshot(0, json.createArrayNode()) : current;
    }

    private Snapshot find(Access access, String requestId)
    {
        Member owner = access.owner();
        Target target = access.target();
        var args = new ArrayList<Object>(List.of(owner.tenant(), owner.user(), access.device(), target.jobId(),
            target.operation(), target.mode(), owner.since()));
        String suffix = " order by revision desc limit 1";
        if (requestId != null)
        {
            suffix = " and request_id=?";
            args.add(requestId);
        }
        return jdbc.query(SELECT + suffix, (row, index) ->
            new Snapshot(row.getLong("revision"), json.readTree(row.getString("rows_json"))), args.toArray())
            .stream().findFirst().orElse(null);
    }

    private void append(Access access, String requestId, Snapshot next)
    {
        Target target = access.target();
        try
        {
            jdbc.update("""
                insert into cad_drawing_balloon
                  (tenant_id,user_id,device_fingerprint,job_id,operation_name,mode,revision,request_id,rows_json)
                values (?,?,?,?,?,?,?,?,?)
                """, access.owner().tenant(), access.owner().user(), access.device(), target.jobId(),
                target.operation(), target.mode(), next.revision(), requestId, json.writeValueAsString(next.stored()));
        }
        catch (DuplicateKeyException duplicate)
        {
            throw conflict("气泡修订号或请求标识已被使用，请刷新后核对");
        }
    }

    private ObjectNode plan(Target target, Snapshot snapshot)
    {
        ObjectNode result = json.valueToTree(target);
        result.put("revision", snapshot.revision());
        DrawingBalloonScope.unpack(result, snapshot.stored());
        return result;
    }

    private static int compareValues(JsonNode left, JsonNode right)
    {
        if (left.isNumber() && right.isNumber()) return left.decimalValue().compareTo(right.decimalValue());
        return left.equals(right) ? 0 : 1;
    }

    private static ResponseStatusException conflict(String message)
    {
        return new ResponseStatusException(HttpStatus.CONFLICT, message);
    }
}
