package com.ruoyi.web.controller.cad;

import com.ruoyi.web.controller.cad.DrawingMeasurementRequest.Scope;
import com.ruoyi.web.controller.cad.DrawingMeasurementRequest.Target;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.h2.jdbcx.JdbcDataSource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;

/** @author wwj */
class DrawingReportMeasurementsSqlTest
{
    private static final String JOB = "2677c386-8414-4659-a11e-afe289db217b";
    private static final String DRAWING = "71b2e9fc-9ab4-4c30-87ab-665d0eab40f2";
    private static final String ITEM = DRAWING + "/holeDiameter";
    private static final String DEVICE = "a".repeat(64);
    private static final LocalDateTime SINCE = LocalDateTime.of(2026, 10, 1, 0, 0);
    private static final Scope SCOPE = new Scope("终检", "B1", "01");
    private static final Source CURRENT = new Source(11, 42, DEVICE, JOB, SCOPE, SINCE);

    private record Source(long tenant, long user, String device, String job, Scope scope, LocalDateTime created) {}

    private final JsonMapper json = new JsonMapper();
    private final DrawingReportService.Access access = new DrawingReportService.Access(
        new DrawingFeedbackService.Member(11, 42, SINCE), DEVICE,
        new DrawingBalloonRequest.Target(JOB, SCOPE.operation(), "group"));
    private final JsonNode first = point("hole-0-of-1");
    private final JsonNode second = point("hole-1-of-2");
    private final DrawingReportRequest.Create request = new DrawingReportRequest.Create(access.target(), 1,
        SCOPE.batch(), SCOPE.piece(), UUID.randomUUID().toString(), json.createArrayNode().add(first).add(second));
    private JdbcTemplate jdbc;

    @BeforeEach
    void openDatabase() throws IOException
    {
        var source = new JdbcDataSource();
        source.setURL("jdbc:h2:mem:" + UUID.randomUUID() + ";MODE=MySQL;DB_CLOSE_DELAY=-1");
        jdbc = new JdbcTemplate(source);
        jdbc.execute(Files.readString(Path.of("../sql/cad_hermes_drawing_measurement.sql")));
    }

    @AfterEach
    void closeDatabase()
    {
        jdbc.execute("shutdown");
    }

    private JsonNode point(String hole)
    {
        var point = json.createObjectNode().put("itemId", ITEM).put("positionId", ITEM + "/" + hole);
        point.putObject("design").put("drawingId", DRAWING).put("dimensionId", "hole-dimension")
            .put("positionLabel", hole).put("nominal", 8).put("unit", "mm");
        return point;
    }

    private String insert(Source source, JsonNode point, String previous, String value)
    {
        String id = UUID.randomUUID().toString();
        var scope = source.scope();
        var target = new Target(source.job(), ITEM, point.get("positionId").stringValue(), scope);
        var input = json.createObjectNode().put("instrument", "内径千分尺").put("gaugeId", "G01");
        input.putObject("reading").put("kind", "NUMBER").put("value", value);
        jdbc.update("""
            insert into cad_drawing_measurement
              (id,tenant_id,user_id,device_fingerprint,job_id,request_id,previous_id,target_hash,
               item_id,position_id,operation_name,batch_no,piece_no,input_json,design_json,reason,recorded_ms,created_at)
            values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """, id, source.tenant(), source.user(), source.device(), source.job(), UUID.randomUUID().toString(),
            previous, DrawingMeasurementService.targetHash(target), ITEM, target.positionId(), scope.operation(),
            scope.batch(), scope.piece(), json.writeValueAsString(input), json.writeValueAsString(point.get("design")),
            "RULE_PENDING", 1000L, source.created());
        return id;
    }

    private Map<String, JsonNode> load()
    {
        return DrawingReportMeasurements.load(jdbc, json, access, request);
    }

    @Test
    void selectsLatestEventPerPointAndResolvesBothDirectPredecessorsAtEqualTimestamps()
    {
        String original = insert(CURRENT, first, null, "8.0010");
        String other = insert(CURRENT, second, null, "7.9990");
        String prior = insert(CURRENT, first, original, "8.0020");
        String latest = insert(CURRENT, first, prior, "+8.0030");
        String otherLatest = insert(CURRENT, second, other, "8.0000");

        var records = load();
        assertEquals(2, records.size());
        var a = records.get(DrawingReportRequest.pointKey(first));
        assertEquals(latest, a.get("id").stringValue());
        assertEquals("+8.0030", a.at("/input/reading/value").stringValue());
        assertEquals(prior, a.get("previousId").stringValue());
        assertEquals("8.0020", a.at("/previousReading/value").stringValue());
        var b = records.get(DrawingReportRequest.pointKey(second));
        assertEquals(otherLatest, b.get("id").stringValue());
        assertEquals("8.0000", b.at("/input/reading/value").stringValue());
        assertEquals(other, b.get("previousId").stringValue());
        assertEquals("7.9990", b.at("/previousReading/value").stringValue());
    }

    private static List<Source> outside()
    {
        return List.of(
            new Source(12, 42, DEVICE, JOB, SCOPE, SINCE),
            new Source(11, 43, DEVICE, JOB, SCOPE, SINCE),
            new Source(11, 42, "b".repeat(64), JOB, SCOPE, SINCE),
            new Source(11, 42, DEVICE, DRAWING, SCOPE, SINCE),
            new Source(11, 42, DEVICE, JOB, new Scope("初检", "B1", "01"), SINCE),
            new Source(11, 42, DEVICE, JOB, new Scope("终检", "b1", "01"), SINCE),
            new Source(11, 42, DEVICE, JOB, new Scope("终检", "B1", "02"), SINCE),
            new Source(11, 42, DEVICE, JOB, SCOPE, SINCE.minusNanos(1_000_000)));
    }

    @ParameterizedTest
    @MethodSource("outside")
    void ignoresLaterEventsOutsideScopeAndLeavesOtherPointUnmeasured(Source outside)
    {
        String own = insert(CURRENT, first, null, "8.0010");
        insert(outside, first, null, "9.9000");
        insert(outside, second, null, "9.8000");
        var records = load();
        assertEquals(1, records.size());
        var record = records.get(DrawingReportRequest.pointKey(first));
        assertEquals(own, record.get("id").stringValue());
        assertEquals("8.0010", record.at("/input/reading/value").stringValue());
        assertFalse(record.has("previousReading"));
    }

    @ParameterizedTest
    @MethodSource("outside")
    void rejectsRetestPointingToRecordOutsideScope(Source outside)
    {
        String prior = insert(outside, first, null, "9.9000");
        insert(CURRENT, first, prior, "8.0020");
        var conflict = assertThrows(ResponseStatusException.class, this::load);
        assertEquals(HttpStatus.CONFLICT, conflict.getStatusCode());
    }

    @Test
    void rejectsOrphanEvenWhenReadingCountMatchesPointCount()
    {
        insert(CURRENT, first, null, "8.0010");
        insert(CURRENT, point("hole-1-of-3"), null, "8.0020");
        var conflict = assertThrows(ResponseStatusException.class, this::load);
        assertEquals(HttpStatus.CONFLICT, conflict.getStatusCode());
        assertEquals("存在未关联检验测点的实测记录", conflict.getReason());
    }
}
