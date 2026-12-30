package com.ruoyi.web.controller.cad;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import org.h2.jdbcx.JdbcDataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;
import static com.ruoyi.web.controller.cad.DrawingFeedbackService.*;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
class DrawingFeedbackTest
{
    private static final String REGION = """
        {"viewId":"end-view","page":1,"x":0.30,"y":0.25,"width":0.7,"height":0.75}
        """;
    private final JsonMapper json = new JsonMapper();
    private DrawingFeedbackService service;
    private final String drawing = UUID.randomUUID().toString();
    private final Create input = new Create(UUID.randomUUID().toString(), drawing, Category.孔位, "hole-0-of-1", "首孔偏移");

    @BeforeEach
    void prepare() throws Exception
    {
        service = new DrawingFeedbackService(feedbackDatabase(drawing, "device"), json);
    }

    static JdbcTemplate feedbackDatabase(String drawing, String device) throws Exception
    {
        var source = new JdbcDataSource();
        source.setURL("jdbc:h2:mem:" + UUID.randomUUID() + ";MODE=MySQL;DB_CLOSE_DELAY=-1");
        var jdbc = new JdbcTemplate(source);
        jdbc.execute("create table sys_user(user_id bigint, status char(1), del_flag char(1))");
        jdbc.execute("create table cad_desktop_drawing_archive(id varchar(36), user_id bigint, device_fingerprint varchar(64), created_at timestamp(3))");
        var file = Path.of("../sql/cad_hermes_drawing_feedback.sql");
        for (String statement : Files.readString(file).split(";")) {
            if (!statement.isBlank()) jdbc.execute(statement);
        }
        jdbc.update("insert into sys_user values (1,'0','0'),(2,'0','0'),(3,'0','0'),(4,'0','0'),(5,'1','0')");
        jdbc.update("insert into cad_feedback_member(user_id,tenant_id,can_manage) values (1,10,false),(2,10,true),(3,11,true),(4,10,true),(5,10,true)");
        jdbc.update("insert into cad_desktop_drawing_archive values (?,1,?,current_timestamp(3))", drawing, device);
        return jdbc;
    }

    private Change action(int version, Action action)
    {
        return new Change(UUID.randomUUID().toString(), version, action, "复核说明");
    }

    private Create submission(String region, String expected)
    {
        return json.readValue("""
            {"requestId":"%s","drawingId":"%s","category":"孔位","description":"首孔偏移","region":%s,"expected":%s}
            """.formatted(input.requestId(), drawing, region, json.writeValueAsString(expected)), Create.class);
    }

    private void assertRejected(int status, Create request)
    {
        var error = assertThrows(ResponseStatusException.class, () -> service.create(1, "device", request));
        assertEquals(status, error.getStatusCode().value());
    }

    @Test
    void keepsRegionAndExpectedOnTheOriginalTicket()
    {
        String expected = "首孔沿正 X 轴\n孔径 Φ18";
        var request = submission(REGION, expected);
        var item = service.create(1, "device", request);
        assertNull(item.featureId());
        assertEquals(request.region(), item.region());
        assertEquals(expected, item.expected());
        var equivalent = submission(REGION.replace("0.30", "0.3"), expected);
        assertEquals(item.id(), service.create(1, "device", equivalent).id());
        assertRejected(409, submission(REGION.replace("0.30", "0.2"), expected));
        assertRejected(409, submission("null", expected));
        assertRejected(409, submission(REGION, "首孔沿负 X 轴"));
        assertRejected(409, submission(REGION, null));
        assertEquals(1, service.list(2, null, 1, 20).total());
        assertEquals(item, service.list(2, null, 1, 20).rows().get(0));
        assertEquals(item, service.own(1, "device", drawing, 1).rows().get(0));
        assertEquals(item, service.desktopDetail(1, "device", drawing, item.id()).ticket());
        assertThrows(ResponseStatusException.class, () -> service.create(1, "other", request));
        assertThrows(ResponseStatusException.class, () -> service.detail(3, item.id(), true));
        var claimed = service.change(2, item.id(), action(1, Action.CLAIM), true);
        assertEquals(item.region(), claimed.region());
        var detail = service.detail(2, item.id(), true);
        var ticket = json.readTree(json.writeValueAsString(detail)).path("ticket");
        assertEquals(expected, ticket.path("expected").asText());
        assertEquals("end-view", ticket.path("region").path("viewId").asText());
        assertEquals(1, ticket.path("region").path("page").asInt());
        assertEquals(0.3, ticket.path("region").path("x").asDouble());
        assertTrue(ticket.path("region").path("width").isNumber());
    }

    @Test
    void acceptsOldRequestsAndIndependentOptionalFields()
    {
        var legacy = json.readValue("""
            {"requestId":"%s","drawingId":"%s","category":"孔位","description":"首孔偏移"}
            """.formatted(input.requestId(), drawing), Create.class);
        var item = service.create(1, "device", legacy);
        assertEquals(item, service.create(1, "device", submission("null", null)));
        assertNull(item.region());
        assertNull(item.expected());
        assertRejected(409, submission(REGION, null));
        var full = json.readValue("""
            {"viewId":"end-view","page":1,"x":0,"y":0,"width":1,"height":1}
            """, Region.class);
        var regionOnly = new Create(UUID.randomUUID().toString(), drawing, input.category(), input.featureId(),
            input.description(), full, null);
        assertEquals(full, service.create(1, "device", regionOnly).region());
        String limit = "孔".repeat(500);
        var expectedOnly = new Create(UUID.randomUUID().toString(), drawing, input.category(), null,
            input.description(), null, limit);
        assertEquals(limit, service.create(1, "device", expectedOnly).expected());
        assertRejected(400, submission("null", limit + "径"));
    }

    @Test
    void acceptsDesktopEdgeSelectionsButRejectsTheNextLargerWidth()
    {
        double x = 1.0 / 491;
        double width = 1 - x;
        String edge = REGION.replace("0.30", Double.toString(x)).replace("0.7,", Double.toString(width) + ",");
        var item = service.create(1, "device", submission(edge, null));
        assertEquals(width, item.region().width().doubleValue());
        assertRejected(400, submission(edge.replace(Double.toString(width), Double.toString(Math.nextUp(width))), null));
    }

    @Test
    void rejectsIncompleteEmptyOrOutOfBoundsRegionsBeforeInserting()
    {
        for (String invalid : new String[] {
            "{}", REGION.replace("end-view", "side-view"), REGION.replace("\"page\":1", "\"page\":2"),
            REGION.replace("\"x\":0.30,", ""), REGION.replace("0.25", "null"),
            REGION.replace("0.30", "-0.01"), REGION.replace("0.25", "-0.01"),
            REGION.replace("0.7,", "0,"), REGION.replace("0.75", "-0.1"),
            REGION.replace("0.30", "0.30000000000000001"), REGION.replace("0.75", "0.751"),
            REGION.replace("0.30", "1e-400"), REGION.replace("0.75", "1e-400")
        }) assertRejected(400, submission(invalid, null));
        assertEquals(0, service.list(2, null, 1, 20).total());
    }

    @Test
    void rejectsImplicitJsonTypeConversions()
    {
        assertThrows(JacksonException.class, () -> submission(REGION.replace("0.30", "\"0.30\""), null));
        assertThrows(JacksonException.class, () -> submission(REGION.replace("\"page\":1", "\"page\":1.5"), null));
        assertThrows(JacksonException.class, () -> json.readValue("{\"expected\":18}", Create.class));
    }

    @Test
    void bindsTheArchivedVersionAndIsolatesTenants()
    {
        var item = service.create(1, "device", input);
        assertEquals(item.id(), service.create(1, "device", input).id());
        assertEquals(1, service.list(2, State.NEW, 1, 20).total());
        assertEquals(0, service.list(3, null, 1, 20).total());
        assertThrows(ResponseStatusException.class, () -> service.list(1, null, 1, 20));
        assertThrows(ResponseStatusException.class, () -> service.list(5, null, 1, 20));
        assertThrows(ResponseStatusException.class, () -> service.create(1, "other", input));
        assertThrows(ResponseStatusException.class, () -> service.create(3, "device", input));
        assertThrows(ResponseStatusException.class, () -> service.detail(3, item.id(), true));
        assertThrows(ResponseStatusException.class, () -> service.detail(2, item.id(), false));
        assertThrows(ResponseStatusException.class, () -> service.change(3, item.id(), action(1, Action.CLAIM), true));
        var changed = new Create(input.requestId(), drawing, Category.公差, null, "不同问题");
        assertThrows(ResponseStatusException.class, () -> service.create(1, "device", changed));
    }

    @Test
    void preservesGroupHoleIdentityAcrossReplayAndArchiveChecks()
    {
        String hole = "g2-hole-1-of-3";
        var request = new Create(input.requestId(), drawing, Category.孔位, hole, input.description());
        var ticket = service.create(1, "device", request);
        assertEquals(hole, ticket.featureId());
        assertEquals(ticket.id(), service.create(1, "device", request).id());
        assertEquals(hole, service.desktopDetail(1, "device", drawing, ticket.id()).ticket().featureId());
        assertEquals(hole, service.list(2, null, 1, 20).rows().get(0).featureId());
        for (String other : new String[] { "hole-1-of-3", "g3-hole-1-of-3" }) {
            assertRejected(409, new Create(input.requestId(), drawing, Category.孔位, other, input.description()));
        }
        assertThrows(ResponseStatusException.class, () -> service.create(1, "other", request));
        assertThrows(ResponseStatusException.class, () -> service.create(3, "device", request));
        assertThrows(ResponseStatusException.class, () -> service.detail(3, ticket.id(), true));
        assertEquals(1, service.own(1, "device", drawing, 1).total());
    }

    @Test
    void bindsHistoryAndRepliesToTheOriginalDrawingAndDevice()
    {
        var id = service.create(1, "device", input).id();
        assertEquals(id, service.own(1, "device", drawing, 1).rows().get(0).id());
        assertTrue(service.own(1, "device", drawing, 2).rows().isEmpty());
        assertThrows(ResponseStatusException.class, () -> service.own(3, "device", drawing, 1));
        assertThrows(ResponseStatusException.class, () -> service.desktopDetail(1, "other", drawing, id));
        service.change(2, id, action(1, Action.CLAIM), true);
        service.change(2, id, action(2, Action.REQUEST_INFO), true);
        var reply = action(3, Action.SUPPLY);
        assertThrows(ResponseStatusException.class, () -> service.desktopChange(1, "other", drawing, id, reply));
        assertThrows(ResponseStatusException.class, () -> service.desktopChange(1, "device", id, id, reply));
        service.desktopChange(1, "device", drawing, id, reply);
        service.desktopChange(1, "device", drawing, id, reply);
        var result = service.desktopDetail(1, "device", drawing, id);
        assertEquals(3, result.events().size());
        assertEquals(State.ACTIVE, result.ticket().state());
    }

    @Test
    void recordsOneEventPerChangeAndRequiresIndependentReview()
    {
        var id = service.create(1, "device", input).id();
        var claim = action(1, Action.CLAIM);
        assertThrows(ResponseStatusException.class, () -> service.change(1, id, claim, false));
        service.change(2, id, claim, true);
        service.change(2, id, claim, true);
        assertThrows(ResponseStatusException.class, () -> service.change(2, id, action(1, Action.CLOSE), true));
        service.change(2, id, action(2, Action.REQUEST_INFO), true);
        service.change(1, id, action(3, Action.SUPPLY), false);
        service.change(2, id, action(4, Action.SUBMIT), true);
        assertThrows(ResponseStatusException.class, () -> service.change(2, id, action(5, Action.ACCEPT), true));
        service.change(4, id, action(5, Action.ACCEPT), true);
        service.change(1, id, action(6, Action.REOPEN), false);
        var result = service.detail(1, id, false);
        assertEquals(6, result.events().size());
        assertEquals(State.ACTIVE, result.ticket().state());
    }
}
