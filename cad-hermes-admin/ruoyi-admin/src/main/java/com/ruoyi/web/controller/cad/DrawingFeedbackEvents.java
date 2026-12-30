package com.ruoyi.web.controller.cad;

import com.ruoyi.web.controller.cad.DrawingFeedbackService.Action;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Change;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Event;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Member;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Repair;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.State;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Ticket;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;
import static com.ruoyi.web.controller.cad.DrawingFeedbackService.conflict;

/** @author wwj */
final class DrawingFeedbackEvents
{
    private static final String EVENTS = """
        from cad_feedback_event e
        left join cad_feedback_repair r
          on r.tenant_id=e.tenant_id and r.ticket_id=e.ticket_id and r.revision=e.revision
        where e.tenant_id=? and e.ticket_id=?
        """;

    private final JdbcTemplate jdbc;
    private final JsonMapper json;

    DrawingFeedbackEvents(JdbcTemplate jdbc, JsonMapper json)
    {
        this.jdbc = jdbc;
        this.json = json;
    }

    List<Event> history(long tenant, String ticketId)
    {
        return jdbc.query("""
            select e.revision,e.action,e.note,e.created_at,r.repair_job_id,r.job_created_at,r.changes_json,r.regression
            """ + EVENTS + " order by e.revision", (row, index) -> new Event(row.getInt("revision"),
            Action.valueOf(row.getString("action")), row.getString("note"), row.getTimestamp("created_at").toLocalDateTime(),
            repair(row)), tenant, ticketId);
    }

    private Repair repair(ResultSet row) throws SQLException
    {
        String jobId = row.getString("repair_job_id");
        if (jobId == null) return null;
        var changes = json.readValue(row.getString("changes_json"), DrawingRepairOptions.Change[].class);
        return new Repair(jobId, row.getTimestamp("job_created_at").toLocalDateTime(), List.of(changes),
            row.getString("regression"));
    }

    static void validateRepair(Change input, boolean manage)
    {
        String jobId = input.repairJobId();
        String regression = input.regression();
        if (jobId == null && regression == null) return;
        if (!manage || input.action() != Action.SUBMIT)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "仅管理端提交验证时可关联修复版本");
        if (jobId == null || !jobId.matches(DrawingJobController.JOB_ID)
            || regression == null || regression.isBlank() || regression.length() > 1000)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请选择修复版本并填写 1000 字以内的回归结果");
    }

    boolean replayed(Member member, String ticketId, Change input)
    {
        // 工单加锁后使用当前读，包含等待锁期间刚提交的事件。重试只比对原请求，不重新计算差异。
        var prior = jdbc.query("""
            select e.request_id,e.revision,e.action,e.note,r.repair_job_id,r.regression
            """ + EVENTS + " and e.actor_id=? and e.request_id=? for update",
            (row, index) -> new Change(row.getString("request_id"), row.getInt("revision") - 1,
                Action.valueOf(row.getString("action")), row.getString("note"),
                row.getString("repair_job_id"), row.getString("regression")),
            member.tenant(), ticketId, member.user(), input.requestId());
        if (prior.isEmpty()) return false;
        if (!prior.get(0).equals(input)) throw conflict();
        return true;
    }

    void append(Member member, Ticket item, Change input, State next)
    {
        var repair = input.repairJobId() == null ? null
            : new DrawingRepairOptions(jdbc).require(member.tenant(), item.id(), input.repairJobId());
        Long assignee = input.action() == Action.CLAIM ? Long.valueOf(member.user()) : item.assignee();
        int changed = jdbc.update("""
            update cad_drawing_feedback set state=?,assignee=?,revision=revision+1
            where tenant_id=? and id=? and revision=?
            """, next.name(), assignee, member.tenant(), item.id(), item.revision());
        if (changed != 1) throw conflict();
        int revision = item.revision() + 1;
        jdbc.update("""
            insert into cad_feedback_event(ticket_id,revision,tenant_id,actor_id,request_id,action,note)
            values (?,?,?,?,?,?,?)
            """, item.id(), revision, member.tenant(), member.user(), input.requestId(), input.action().name(), input.note());
        if (repair != null) {
            jdbc.update("""
                insert into cad_feedback_repair(ticket_id,revision,tenant_id,repair_job_id,job_created_at,changes_json,regression)
                values (?,?,?,?,?,?,?)
                """, item.id(), revision, member.tenant(), repair.jobId(), repair.createdAt(),
                json.writeValueAsString(repair.changes()), input.regression());
        }
    }
}
