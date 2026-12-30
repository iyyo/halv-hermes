package com.ruoyi.web.controller.cad;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.h2.jdbcx.JdbcDataSource;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.web.server.context.WebServerApplicationContext;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class DrawingMeasurementTest
{
    private static final String SAVE = "/cad/desktop/measurements";
    private static final String HISTORY = SAVE + "/history";
    private static final String DEVICE = "a".repeat(64);
    private static final String KEY = "cad_" + "m".repeat(43);
    private final HttpClient http = HttpClient.newHttpClient();
    private final String job = UUID.randomUUID().toString();
    private final String drawing = UUID.randomUUID().toString();
    private ConfigurableApplicationContext context;
    private String origin;
    private JsonMapper json;
    private JdbcTemplate jdbc;

    @Configuration(proxyBeanMethods = false)
    @Import({DrawingMeasurementController.class, DrawingMeasurementService.class, DrawingFeedbackService.class})
    static class Config extends DrawingToolHttpTest.Config
    {
        @Bean
        @Override
        JdbcDataSource dataSource(Environment env) throws Exception
        {
            var database = DrawingFeedbackTest.feedbackDatabase(env.getRequiredProperty("fixture.job"), DEVICE);
            return (JdbcDataSource) database.getDataSource();
        }
    }

    @BeforeAll
    void start() throws Exception
    {
        context = new SpringApplication(Config.class).run("--spring.config.location=optional:classpath:/cad-tool-http-test.yml",
            "--server.address=127.0.0.1", "--server.port=0", "--spring.devtools.restart.enabled=false",
            "--token.header=Authorization", "--token.secret=" + UUID.randomUUID(), "--token.expireTime=30", "--fixture.job=" + job);
        origin = "http://127.0.0.1:" + ((WebServerApplicationContext) context).getWebServer().getPort();
        json = context.getBean(JsonMapper.class);
        jdbc = context.getBean(JdbcTemplate.class);
        jdbc.execute(Files.readString(Path.of("../sql/cad_hermes_drawing_measurement.sql")));
        jdbc.execute("""
            create table cad_desktop_key(user_id bigint, key_digest varchar(64), device_fingerprint varchar(64),
              revoked boolean, expires_at timestamp)
            """);
        jdbc.update("insert into cad_desktop_key values (1,?,?,false,null)", DesktopKeys.digest(KEY), DEVICE);
    }

    @BeforeEach
    void resetRecords()
    {
        jdbc.update("delete from cad_drawing_measurement");
        jdbc.update("update cad_desktop_key set user_id=1,expires_at=null");
        jdbc.update("update cad_feedback_member set tenant_id=10 where user_id=1");
        jdbc.update("update cad_desktop_drawing_archive set device_fingerprint=?,created_at=current_timestamp(3) where id=?", DEVICE, job);
    }

    @AfterAll
    void closeDatabase()
    {
        if (context != null) context.close();
        if (jdbc != null) jdbc.execute("shutdown");
    }

    private ObjectNode target()
    {
        var body = json.createObjectNode().put("jobId", job).put("itemId", "hole:diameter").put("positionId", "hole-2-of-4");
        body.putObject("scope").put("operation", "精加工").put("batch", "B01").put("piece", "001");
        return body;
    }

    private ObjectNode submission(String previous, String value)
    {
        var body = target().put("requestId", UUID.randomUUID().toString()).put("previousId", previous);
        body.putObject("input").put("instrument", "内径千分尺").put("gaugeId", "G01").put("validUntil", "2099-12-31")
            .put("environment", "20 ℃").putObject("reading").put("kind", "NUMBER").put("value", value);
        body.putObject("design").put("drawingId", drawing).put("part", "flange").put("ruleVersion", "v1")
            .put("featureId", "hole-group").put("dimensionId", "hole-diameter").put("name", "通孔直径")
            .put("positionLabel", "通孔 3").put("statement", "4×Ø18±0.02").put("unit", "mm").put("nominal", 18)
            .put("lowerLimit", 17.98).put("upperLimit", 18.02).put("cadValue", 17.999).put("handle", "A83");
        return body;
    }

    private JsonNode exchange(String path, ObjectNode request) throws Exception
    {
        var message = HttpRequest.newBuilder(URI.create(origin + path)).timeout(Duration.ofSeconds(10))
            .header("X-Cad-Desktop-Key", KEY).header("X-Cad-Desktop-Device", DEVICE).header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofByteArray(json.writeValueAsBytes(request))).build();
        var response = http.send(message, HttpResponse.BodyHandlers.ofByteArray());
        var body = json.readTree(response.body());
        assertEquals(response.statusCode(), body.path("code").asInt());
        if (response.statusCode() != 200) {
            assertTrue(body.path("msg").asString("").matches(".*[一-龥].*"));
            assertFalse(body.hasNonNull("data"));
        }
        return body;
    }

    private JsonNode expect(String path, ObjectNode request, int status) throws Exception
    {
        var body = exchange(path, request);
        assertEquals(status, body.path("code").asInt(), body::toString);
        return body.path("data");
    }

    private JsonNode save(ObjectNode request, String reason) throws Exception
    {
        var record = expect(SAVE, request, 200);
        String id = record.path("id").stringValue();
        String created = record.path("createdAt").stringValue();
        assertEquals(id, UUID.fromString(id).toString());
        assertTrue(created.endsWith("Z"));
        Instant.parse(created);
        assertEquals(request.deepCopy().put("id", id).put("operatorId", "1").put("createdAt", created)
            .put("reason", reason), record);
        return record;
    }

    private void page(ObjectNode target, int page, int total, List<JsonNode> rows) throws Exception
    {
        var request = target.deepCopy().put("page", page);
        var expected = request.deepCopy().put("total", total).set("rows", json.valueToTree(rows));
        assertEquals(expected, expect(HISTORY, request, 200));
    }

    @Test
    void keepsBoundaryReadingAndOriginalSnapshotOnRetestAndReplay() throws Exception
    {
        page(target(), 1, 0, List.of());
        var first = submission(null, "+18.0200");
        var original = save(first, "RULE_PENDING");
        var retest = submission(original.path("id").stringValue(), "-0.000000000001");
        retest.withObject("input").putNull("validUntil").putNull("environment");
        var second = save(retest, "UNKNOWN_CALIBRATION");
        assertNotEquals(original.path("id"), second.path("id"));
        first.withObject("scope").put("piece", "\uFEFF001\u00A0");
        assertEquals(original, expect(SAVE, first, 200));
        assertEquals(second, expect(SAVE, retest, 200));
        var changed = first.deepCopy();
        changed.withObject("input").withObject("reading").put("value", "+18.02");
        expect(SAVE, changed, 409);
        expect(SAVE, first.deepCopy().put("positionId", "hole-1-of-4"), 409);
        expect(SAVE, submission(null, "18"), 409);
        expect(SAVE, submission(original.path("id").stringValue(), "18"), 409);
        page(target(), 1, 2, List.of(second, original));
    }

    @Test
    void preservesExplicitGaugeResultsAndNullCadReadbackWithoutGrading() throws Exception
    {
        var request = submission(null, "18");
        request.withObject("design").putNull("lowerLimit").putNull("upperLimit").putNull("cadValue").putNull("handle");
        var input = request.withObject("input").put("instrument", "通止规").put("validUntil", "2000-01-01");
        var reading = input.putObject("reading").put("kind", "GAUGE").put("go", true).put("noGo", false);
        var expired = save(request, "EXPIRED");
        request.put("requestId", UUID.randomUUID().toString()).put("previousId", expired.path("id").stringValue());
        input.put("validUntil", "2099-12-31");
        reading.put("go", false).put("noGo", true);
        var retest = save(request, "RULE_PENDING");
        page(target(), 1, 2, List.of(retest, expired));
    }

    @Test
    void rejectsCoercionIncompleteReadingsAndOmittedNullableFields() throws Exception
    {
        for (String invalid : List.of("1e3", ".1", "18.", "1234567890123", "-1.1234567890123", " 18")) {
            expect(SAVE, submission(null, invalid), 400);
        }
        var request = submission(null, "18");
        var input = request.withObject("input");
        var gauge = json.createObjectNode().put("kind", "GAUGE");
        for (var invalid : List.of(json.createObjectNode().put("kind", "NUMBER").put("value", 18),
                gauge.deepCopy().put("go", false), gauge.deepCopy().put("noGo", false),
                gauge.deepCopy().put("go", "true").put("noGo", false))) {
            input.set("reading", invalid);
            expect(SAVE, request, 400);
        }
        for (String field : List.of("previousId", "validUntil", "environment", "lowerLimit", "upperLimit", "cadValue", "handle")) {
            var missing = submission(null, "18");
            for (var parent : List.of(missing, missing.withObject("input"), missing.withObject("design"))) parent.remove(field);
            expect(SAVE, missing, 400);
        }
        page(target(), 1, 0, List.of());
    }

    private void denied(ObjectNode replay, int status) throws Exception
    {
        expect(HISTORY, target().put("page", 1), status);
        expect(SAVE, replay, status);
    }

    @Test
    void rechecksCredentialsMembershipAndArchiveOnHistoryAndReplay() throws Exception
    {
        var request = submission(null, "18");
        save(request, "RULE_PENDING");
        for (int user : List.of(2, 3, 5, 6)) {
            jdbc.update("update cad_desktop_key set user_id=?", user);
            denied(request, user < 5 ? 404 : 403);
        }
        jdbc.update("update cad_desktop_key set user_id=1");
        jdbc.update("update cad_desktop_drawing_archive set device_fingerprint=?", "b".repeat(64));
        denied(request, 404);
        jdbc.update("update cad_desktop_drawing_archive set device_fingerprint=?,created_at='2000-01-01'", DEVICE);
        denied(request, 404);
        jdbc.update("update cad_desktop_key set expires_at='2000-01-01'");
        denied(request, 401);
        assertEquals(1, jdbc.queryForObject("select count(*) from cad_drawing_measurement", Integer.class));
    }

    @Test
    void isolatesHistoryAndRequestIdsWhenTheSameAccountChangesTenant() throws Exception
    {
        var request = submission(null, "18");
        var original = save(request, "RULE_PENDING");
        jdbc.update("update cad_feedback_member set tenant_id=11 where user_id=1");
        page(target(), 1, 0, List.of());
        var another = save(request, "RULE_PENDING");
        assertNotEquals(original.path("id"), another.path("id"));
        page(target(), 1, 1, List.of(another));
        jdbc.update("update cad_feedback_member set tenant_id=10 where user_id=1");
        page(target(), 1, 1, List.of(original));
    }

    @Test
    void separatesVersionsCharacteristicsPositionsAndWorkpieceScope() throws Exception
    {
        var original = save(submission(null, "18"), "RULE_PENDING");
        String next = UUID.randomUUID().toString();
        jdbc.update("insert into cad_desktop_drawing_archive values (?,1,?,current_timestamp(3))", next, DEVICE);
        page(target().put("jobId", next), 1, 0, List.of());
        page(target().put("itemId", "hole:depth"), 1, 0, List.of());
        page(target().put("positionId", "hole-1-of-4"), 1, 0, List.of());
        for (String field : List.of("operation", "batch", "piece")) {
            var other = target();
            other.withObject("scope").put(field, "002");
            page(other, 1, 0, List.of());
            var wrongParent = submission(original.path("id").stringValue(), "18").set("scope", other.get("scope"));
            expect(SAVE, wrongParent, 409);
        }
        page(target(), 1, 1, List.of(original));
    }

    @Test
    void pagesRetestsNewestFirstInGroupsOfTen() throws Exception
    {
        var records = new ArrayList<JsonNode>();
        String previous = null;
        for (int index = 0; index < 12; index++) {
            var record = save(submission(previous, "18.0" + index), "RULE_PENDING");
            records.add(0, record);
            previous = record.path("id").stringValue();
        }
        page(target(), 1, 12, records.subList(0, 10));
        page(target(), 2, 12, records.subList(10, 12));
        page(target(), 3, 12, List.of());
        expect(HISTORY, target().put("page", 0), 400);
    }

    private List<JsonNode> race(ObjectNode first, ObjectNode second) throws Exception
    {
        var start = new CyclicBarrier(2);
        var pool = Executors.newFixedThreadPool(2);
        try {
            var results = List.of(first, second).stream().map(body -> pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return exchange(SAVE, body);
            })).toList();
            return List.of(results.get(0).get(10, TimeUnit.SECONDS), results.get(1).get(10, TimeUnit.SECONDS));
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void serializesConcurrentRetriesAndCompetingRetestsOnTheArchive() throws Exception
    {
        var request = submission(null, "18.000");
        var retries = race(request, request.deepCopy());
        assertEquals(200, retries.get(0).path("code").asInt());
        assertEquals(retries.get(0), retries.get(1));
        var original = retries.get(0).path("data");
        String previous = original.path("id").stringValue();
        var results = race(submission(previous, "18.001"), submission(previous, "18.002"));
        assertEquals(List.of(200, 409), results.stream().map(r -> r.path("code").asInt()).sorted().toList());
        var winner = results.stream().filter(r -> r.hasNonNull("data")).findFirst().orElseThrow().path("data");
        assertEquals(previous, winner.path("previousId").stringValue());
        page(target(), 1, 2, List.of(winner, original));
    }
}
