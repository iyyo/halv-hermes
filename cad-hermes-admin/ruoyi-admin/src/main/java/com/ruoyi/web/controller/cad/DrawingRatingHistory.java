package com.ruoyi.web.controller.cad;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Member;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;

/**
 * 每次写入由调用方在同一事务中锁定图版，事件序号决定最新评价。
 * @author wwj
 */
public final class DrawingRatingHistory
{
    private static final String ACTIONS = "PASS|ISSUE|WITHDRAW";

    public record Request(@NotNull @Pattern(regexp = DrawingJobController.JOB_ID) String requestId,
        @NotNull @Pattern(regexp = ACTIONS) String rating) {}

    public record Result(String drawingId, @JsonInclude(JsonInclude.Include.ALWAYS) String rating)
    {
        public Result
        {
            if ("WITHDRAW".equals(rating)) rating = null;
        }
    }

    private final JdbcTemplate jdbc;

    DrawingRatingHistory(JdbcTemplate jdbc)
    {
        this.jdbc = jdbc;
    }

    Result current(Member owner, String device, String drawingId, boolean lock)
    {
        var rows = jdbc.queryForList("""
            select rating from cad_drawing_rating_event
            where tenant_id=? and user_id=? and drawing_id=? and device_fingerprint=? and created_at>=?
            order by event_id desc limit 1
            """ + (lock ? " for update" : ""), String.class, owner.tenant(), owner.user(), drawingId, device, owner.since());
        return new Result(drawingId, rows.isEmpty() ? null : rows.get(0));
    }

    Result append(Member owner, String device, String drawingId, Request input, String ticketId)
    {
        if (input.requestId() == null || !input.requestId().matches(DrawingJobController.JOB_ID)
            || input.rating() == null || !input.rating().matches(ACTIONS))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请核对评价和请求标识");
        try {
            jdbc.update("""
                insert into cad_drawing_rating_event
                  (tenant_id,user_id,device_fingerprint,drawing_id,request_id,rating,ticket_id)
                values (?,?,?,?,?,?,?)
                """, owner.tenant(), owner.user(), device, drawingId, input.requestId(), input.rating(), ticketId);
            return new Result(drawingId, input.rating());
        } catch (DuplicateKeyException duplicate) {
            // 工单重试在创建入口已返回原单，只有独立评价能在此重放。
            if (ticketId != null || !sameRequest(owner, device, drawingId, input))
                throw new ResponseStatusException(HttpStatus.CONFLICT, "评价请求标识已用于其他提交");
            return current(owner, device, drawingId, true);
        }
    }

    private boolean sameRequest(Member owner, String device, String drawingId, Request input)
    {
        return !jdbc.queryForList("""
            select event_id from cad_drawing_rating_event
            where tenant_id=? and user_id=? and request_id=? and drawing_id=? and device_fingerprint=?
              and rating=? and ticket_id is null and created_at>=? for update
            """, Long.class, owner.tenant(), owner.user(), input.requestId(), drawingId, device,
            input.rating(), owner.since()).isEmpty();
    }
}
