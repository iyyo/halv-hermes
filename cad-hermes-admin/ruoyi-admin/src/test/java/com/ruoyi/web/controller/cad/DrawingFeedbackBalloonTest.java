package com.ruoyi.web.controller.cad;

import com.ruoyi.web.controller.cad.DrawingFeedbackService.Category;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Create;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
class DrawingFeedbackBalloonTest
{
    private static final String DEVICE = "d".repeat(64);
    private static final String HOLE = "hole-0-of-1";
    private final JsonMapper json = new JsonMapper();
    private final String job = UUID.randomUUID().toString();
    private final String request = UUID.randomUUID().toString();
    private JdbcTemplate jdbc;
    private DrawingFeedbackService feedback;
    private DrawingBalloonService plans;

    @BeforeEach
    void prepare() throws Exception
    {
        jdbc = DrawingFeedbackTest.feedbackDatabase(job, DEVICE);
        jdbc.execute(Files.readString(Path.of("../sql/cad_hermes_drawing_balloon.sql")));
        feedback = new DrawingFeedbackService(jdbc, json);
        plans = new DrawingBalloonService(jdbc, json, feedback);
    }

    private ObjectNode target(String hole)
    {
        String item = job + (hole == null ? "/segment-1-length" : "/holeDiameter");
        return json.createObjectNode().put("operation", "精车").put("mode", hole == null ? "group" : "hole")
            .put("revision", 1).put("number", 7).put("signature", "v1-test").put("itemId", item)
            .put("key", json.writeValueAsString(new String[] { item, hole })).put("problem", "重复");
    }

    private void save(ObjectNode balloon, boolean retired)
    {
        var input = json.createObjectNode().put("jobId", job).put("operation", balloon.path("operation").stringValue())
            .put("mode", balloon.path("mode").stringValue()).put("requestId", UUID.randomUUID().toString())
            .put("revision", balloon.path("revision").intValue() - 1);
        var row = input.putArray("rows").addObject();
        row.put("key", balloon.path("key").stringValue()).put("number", 7).put("signature", "v1-test")
            .put("retired", retired).put("locked", false).putNull("center");
        plans.save(1, DEVICE, input);
    }

    private ObjectNode payload(ObjectNode balloon, String hole)
    {
        var input = json.createObjectNode().put("requestId", request).put("drawingId", job)
            .put("description", "请复核标泡").put("category", Category.气泡.name());
        if (hole != null) input.put("featureId", hole);
        input.set("balloon", balloon);
        return input;
    }

    private Create read(ObjectNode balloon, String hole)
    {
        return json.treeToValue(payload(balloon, hole), Create.class);
    }

    private void reject(int status, Create input)
    {
        var error = assertThrows(ResponseStatusException.class, () -> feedback.create(1, DEVICE, input));
        assertEquals(status, error.getStatusCode().value());
    }

    @Test
    void preservesOriginalStemRevisionAndReplaysAfterAnotherSave()
    {
        var balloon = target(null);
        var original = read(balloon, null);
        reject(409, original);
        save(balloon, false);
        var ticket = feedback.create(1, DEVICE, original);
        assertEquals(original.balloon(), ticket.balloon());
        assertNull(ticket.region());
        save(balloon.put("revision", 2), false);
        assertEquals(ticket, feedback.create(1, DEVICE, original));
        reject(409, read(balloon, null));
        var stale = payload(target(null), null).put("requestId", UUID.randomUUID().toString());
        reject(409, json.treeToValue(stale, Create.class));
        assertEquals(1, feedback.own(1, DEVICE, job, 1).total());
        assertEquals(ticket, feedback.own(1, DEVICE, job, 1).rows().get(0));
        assertEquals(ticket, feedback.desktopDetail(1, DEVICE, job, ticket.id()).ticket());
        assertEquals(ticket, feedback.detail(2, ticket.id(), true).ticket());
        assertThrows(ResponseStatusException.class, () -> feedback.detail(3, ticket.id(), true));
    }

    @Test
    void validatesFlangeHoleModeItemNumberAndSignatureAgainstTheSavedRow()
    {
        var balloon = target(HOLE).put("problem", "错误");
        save(balloon, false);
        reject(400, read(balloon, "hole-1-of-4"));
        reject(400, read(balloon.deepCopy().put("itemId", "另一特性"), HOLE));
        reject(400, read(balloon.deepCopy().put("mode", "group"), HOLE));
        reject(409, read(balloon.deepCopy().put("operation", "磨削"), HOLE));
        reject(409, read(balloon.deepCopy().put("revision", 2), HOLE));
        reject(409, read(balloon.deepCopy().put("number", 8), HOLE));
        reject(409, read(balloon.deepCopy().put("signature", "不同"), HOLE));
        assertEquals(0, feedback.own(1, DEVICE, job, 1).total());
        var ticket = feedback.create(1, DEVICE, read(balloon, HOLE));
        assertEquals(HOLE, ticket.featureId());
        assertEquals("错误", ticket.balloon().problem());
        assertEquals(ticket, feedback.list(2, null, 1, 10).rows().get(0));
        reject(409, read(balloon.deepCopy().put("problem", "重复"), HOLE));
    }

    @Test
    void blocksRetiredAndForeignLayouts()
    {
        var balloon = target(null);
        var input = read(balloon, null);
        save(balloon, true);
        reject(409, input);
        save(balloon.put("revision", 2), false);
        var next = read(balloon, null);
        assertThrows(ResponseStatusException.class, () -> feedback.create(1, "other", next));
        assertThrows(ResponseStatusException.class, () -> feedback.create(2, DEVICE, next));
        jdbc.update("update cad_feedback_member set tenant_id=11 where user_id=1");
        reject(409, next);
        jdbc.update("update cad_feedback_member set tenant_id=10 where user_id=1");
        jdbc.update("update cad_drawing_balloon set created_at='2000-01-01'");
        reject(409, next);
        assertEquals(0, feedback.own(1, DEVICE, job, 1).total());
    }

    @Test
    void rejectsUnboundCategoryAndCoercedNumbers()
    {
        var input = payload(target(null), null);
        reject(400, new Create(request, job, Category.气泡, null, "缺少定位"));
        reject(400, json.treeToValue(input.put("category", "孔位"), Create.class));
        for (var patch : new ObjectNode[] { target(null).put("revision", 0), target(null).put("number", "7"),
                target(null).put("revision", 1.2), target(null).put("mode", "other"), target(null).put("problem", "未知") })
            assertThrows(JacksonException.class, () -> read(patch, null));
    }
}
