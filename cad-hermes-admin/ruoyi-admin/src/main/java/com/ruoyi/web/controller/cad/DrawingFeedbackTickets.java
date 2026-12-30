package com.ruoyi.web.controller.cad;

import com.ruoyi.web.controller.cad.DrawingFeedbackService.Category;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Create;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Member;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Region;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.State;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Ticket;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.Arrays;
import java.util.Base64;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;

/** @author wwj */
final class DrawingFeedbackTickets
{
    static final String SELECT = """
        select id,drawing_id,category,feature_id,description,state,revision,assignee,created_at,
               region_json,expected,rating,attachment_name
        """;

    private final JdbcTemplate jdbc;
    private final JsonMapper json;

    DrawingFeedbackTickets(JdbcTemplate jdbc, JsonMapper json)
    {
        this.jdbc = jdbc;
        this.json = json;
    }

    Ticket read(ResultSet row, int index) throws SQLException
    {
        String region = row.getString("region_json");
        // 原有端视定位保持原 JSON 结构。气泡使用带类型的定位，与端视选区互斥。
        DrawingFeedbackBalloon balloon = null;
        if (region != null && Category.气泡.name().equals(row.getString("category"))) {
            var location = json.readTree(region);
            if (location.has("balloon")) balloon = DrawingFeedbackBalloon.decode(location.get("balloon"));
        }
        return new Ticket(row.getString("id"), row.getString("drawing_id"), Category.valueOf(row.getString("category")),
            row.getString("feature_id"), row.getString("description"), State.valueOf(row.getString("state")),
            row.getInt("revision"), row.getObject("assignee", Long.class), row.getTimestamp("created_at").toLocalDateTime(),
            region == null || balloon != null ? null : json.readValue(region, Region.class),
            row.getString("expected"), row.getString("rating"), row.getString("attachment_name"), balloon);
    }

    private Optional<Ticket> byRequest(Member owner, Create input)
    {
        return jdbc.query(SELECT + """
            from cad_drawing_feedback where tenant_id=? and user_id=? and request_id=? and drawing_id=?
              and created_at>=? for update
            """, this::read, owner.tenant(), owner.user(), input.requestId(), input.drawingId(), owner.since())
            .stream().findFirst();
    }

    Ticket insertOrReplay(Member owner, String device, Create input, String id)
    {
        var balloon = input.balloon();
        if ((input.category() == Category.气泡) != (balloon != null))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "气泡反馈须绑定已保存的气泡");
        String location = input.region() == null ? null : json.writeValueAsString(input.region());
        if (balloon != null) {
            balloon.requireLocation(input, json);
            // 排布更新后只允许原请求重放，下方仍逐项比对原工单内容。
            if (!balloon.current(jdbc, json, owner, device, input.drawingId()) && byRequest(owner, input).isEmpty())
                throw DrawingFeedbackService.conflict();
            location = json.writeValueAsString(Map.of("balloon", balloon));
        }
        var file = input.attachment();
        byte[] bytes = file == null ? null : file.validatedBytes();
        String name = file == null ? null : file.name();
        jdbc.update("""
            insert into cad_drawing_feedback
              (id,tenant_id,user_id,request_id,drawing_id,category,feature_id,description,region_json,expected,rating,
               attachment_name,attachment_mime,attachment_data,state)
            values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'NEW') on duplicate key update id=id
            """, id, owner.tenant(), owner.user(), input.requestId(), input.drawingId(), input.category().name(),
            input.featureId(), input.description(), location,
            input.expected(), input.rating(), name, file == null ? null : file.mime(), bytes);
        var result = byRequest(owner, input).orElseThrow(DrawingFeedbackService::conflict);
        if (!result.drawingId().equals(input.drawingId()) || !Objects.equals(result.featureId(), input.featureId())
            || result.category() != input.category() || !result.description().equals(input.description())
            || !Objects.equals(result.balloon(), balloon)
            || !Objects.equals(result.region(), input.region()) || !Objects.equals(result.expected(), input.expected())
            || !Objects.equals(result.rating(), input.rating()) || !Objects.equals(result.attachmentName(), name))
            throw DrawingFeedbackService.conflict();
        if (file != null && !id.equals(result.id())) {
            var stored = image(owner, result, true);
            if (!file.mime().equals(stored.mime()) || !Arrays.equals(bytes, stored.bytes()))
                throw DrawingFeedbackService.conflict();
        }
        return result;
    }

    DrawingFeedbackAttachment attachment(Member member, Ticket ticket)
    {
        if (ticket.attachmentName() == null) return null;
        var stored = image(member, ticket, false);
        return new DrawingFeedbackAttachment(ticket.attachmentName(), stored.mime(),
            Base64.getEncoder().encodeToString(stored.bytes()));
    }

    private record Image(String mime, byte[] bytes) {}

    private Image image(Member member, Ticket ticket, boolean lock)
    {
        return jdbc.queryForObject("""
            select attachment_mime,attachment_data from cad_drawing_feedback where tenant_id=? and id=?
            """ + (lock ? " for update" : ""), (row, index) -> new Image(row.getString(1), row.getBytes(2)),
            member.tenant(), ticket.id());
    }
}
