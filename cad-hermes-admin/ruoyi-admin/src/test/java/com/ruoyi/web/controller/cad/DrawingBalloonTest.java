package com.ruoyi.web.controller.cad;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.web.server.context.WebServerApplicationContext;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class DrawingBalloonTest
{
    private static final String SAVE = "/cad/desktop/balloons";
    private static final String READ = SAVE + "/read";
    private static final String KEY = "cad_" + "b".repeat(43);
    // 自建法兰 CPoRC9 和阀杆 rcM4Sv 的图版与特性 ID，测试可独立于本机图纸目录运行。
    private static final String FLANGE = "9e598f61-8956-4733-803e-9518fe03b5a8";
    private static final String STEM = "7a79ac9f-b60f-4eff-b8e2-94b9b4bad473";
    private static final String HOLE = FLANGE + "/holeDiameter";
    private final HttpClient http = HttpClient.newHttpClient();
    private ConfigurableApplicationContext context;
    private String origin;
    private String device;
    private JsonMapper json;
    private JdbcTemplate jdbc;

    @BeforeAll
    void start() throws Exception
    {
        var app = new SpringApplication(DrawingMeasurementTest.Config.class, DrawingBalloonController.class, DrawingBalloonService.class);
        context = app.run("--spring.config.location=optional:classpath:/cad-tool-http-test.yml",
            "--server.address=127.0.0.1", "--server.port=0", "--spring.devtools.restart.enabled=false",
            "--token.header=Authorization", "--token.secret=" + UUID.randomUUID(), "--token.expireTime=30", "--fixture.job=" + FLANGE);
        origin = "http://127.0.0.1:" + ((WebServerApplicationContext) context).getWebServer().getPort();
        json = context.getBean(JsonMapper.class);
        jdbc = context.getBean(JdbcTemplate.class);
        jdbc.execute(Files.readString(Path.of("../sql/cad_hermes_drawing_balloon.sql")));
        jdbc.execute("""
            create table cad_desktop_key(user_id bigint, key_digest varchar(64), device_fingerprint varchar(64),
              revoked boolean, expires_at timestamp)
            """);
    }

    @BeforeEach
    void reset()
    {
        device = "a".repeat(64);
        jdbc.update("delete from cad_drawing_balloon");
        jdbc.update("delete from cad_desktop_key");
        jdbc.update("insert into cad_desktop_key values (1,?,?,false,null)", DesktopKeys.digest(KEY), device);
        jdbc.update("update cad_feedback_member set tenant_id=10 where user_id=1");
        jdbc.update("update cad_desktop_drawing_archive set device_fingerprint=?,created_at=current_timestamp(3) where id=?", device, FLANGE);
    }

    @AfterAll
    void stop()
    {
        if (context != null) context.close();
        if (jdbc != null) jdbc.execute("shutdown");
    }

    private ObjectNode target()
    {
        return json.createObjectNode().put("jobId", FLANGE).put("operation", "精加工").put("mode", "group");
    }

    private String key(String itemId, String holeId)
    {
        return json.writeValueAsString(new String[] { itemId, holeId });
    }

    private ObjectNode line(String key, int number)
    {
        return json.createObjectNode().put("key", key).put("number", number).put("signature", "v1")
            .putNull("center").put("locked", false).put("retired", false);
    }

    private ObjectNode locked(String key, int number, double x, double y)
    {
        var row = line(key, number).put("locked", true);
        row.putArray("center").add(x).add(y);
        return row;
    }

    private ObjectNode request(ObjectNode target, int revision, ObjectNode... rows)
    {
        return target.deepCopy().put("requestId", UUID.randomUUID().toString()).put("revision", revision)
            .set("rows", json.valueToTree(rows));
    }

    private JsonNode exchange(String path, ObjectNode input) throws Exception
    {
        var message = HttpRequest.newBuilder(URI.create(origin + path)).timeout(Duration.ofSeconds(10))
            .header("X-Cad-Desktop-Key", KEY).header("X-Cad-Desktop-Device", device).header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofByteArray(json.writeValueAsBytes(input))).build();
        var response = http.send(message, HttpResponse.BodyHandlers.ofByteArray());
        var body = json.readTree(response.body());
        assertEquals(response.statusCode(), body.path("code").asInt());
        if (response.statusCode() != 200) {
            assertFalse(body.hasNonNull("data"));
            assertTrue(body.path("msg").asString("").matches(".*[一-龥].*"));
        }
        return body;
    }

    private JsonNode expect(String path, ObjectNode input, int status) throws Exception
    {
        var response = exchange(path, input);
        assertEquals(status, response.path("code").asInt(), response::toString);
        return response.path("data");
    }

    private ObjectNode save(ObjectNode input) throws Exception
    {
        var expected = input.deepCopy().put("revision", input.path("revision").asInt() + 1);
        expected.remove("requestId");
        assertEquals(expected, expect(SAVE, input, 200));
        return expected;
    }

    private void empty(ObjectNode target) throws Exception
    {
        var expected = target.deepCopy().put("revision", 0);
        expected.putArray("rows");
        assertEquals(expected, expect(READ, target, 200));
    }

    @Test
    void separatesGroupAndIndividualHolesByOperationAndDrawing() throws Exception
    {
        empty(target());
        var group = save(request(target(), 0, locked(key(HOLE, null), 1, 91.25, -193.75)));
        var holes = target().put("mode", "hole");
        empty(holes);
        var perHole = save(request(holes, 0, line(key(HOLE, "hole-0-of-1"), 1), line(key(HOLE, "hole-1-of-4"), 2),
            line(key(HOLE, "hole-1-of-2"), 3), line(key(HOLE, "hole-3-of-4"), 4)));
        var rough = target().put("operation", "粗加工");
        empty(rough);
        var other = save(request(rough, 0, line(key(FLANGE + "/outerDiameter", null), 1)));
        jdbc.update("insert into cad_desktop_drawing_archive values (?,1,?,current_timestamp(3))", STEM, device);
        var shaft = target().put("jobId", STEM);
        empty(shaft);
        var slot = save(request(shaft, 0, locked(key(STEM + "/stem-detail-2-slot/width", null), 1, 126.45, 83.5)));
        assertEquals(group, expect(READ, target(), 200));
        assertEquals(perHole, expect(READ, holes, 200));
        assertEquals(other, expect(READ, rough, 200));
        assertEquals(slot, expect(READ, shaft, 200));
    }

    @Test
    void preservesLockedPositionsRetiredNumbersAndOriginalVersion() throws Exception
    {
        var kept = locked(key(HOLE, null), 1, -122.125, 78.375);
        var removed = line(key(FLANGE + "/boreDiameter", null), 2);
        var original = save(request(target(), 0, kept, removed));
        String version = UUID.randomUUID().toString();
        jdbc.update("insert into cad_desktop_drawing_archive values (?,1,?,current_timestamp(3))", version, device);
        var next = target().put("jobId", version);
        empty(next);
        removed.put("retired", true);
        var added = line(key(FLANGE + "/raisedFace.height", null), 3);
        save(request(next, 0, kept, removed, added));
        expect(SAVE, request(next, 1, kept, added), 409);
        expect(SAVE, request(next, 1, kept, removed, added.deepCopy().put("number", 4)), 409);
        var latest = save(request(next, 1, kept, removed, added.put("signature", "v2")));
        assertEquals(latest, expect(READ, next, 200));
        assertEquals(original, expect(READ, target(), 200));
    }

    @Test
    void replaysOriginalReceiptWithoutReplacingNewerRevision() throws Exception
    {
        var input = request(target(), 0, line(HOLE, 1));
        var first = save(input);
        var second = save(request(target(), 1, locked(HOLE, 1, 32.125, -44.375)));
        assertEquals(first, expect(SAVE, input, 200));
        assertEquals(first, expect(SAVE, input.deepCopy().put("operation", "\uFEFF精加工\u00A0"), 200));
        expect(SAVE, input.deepCopy().put("operation", "终检"), 409);
        expect(SAVE, input.deepCopy().put("revision", 2), 409);
        expect(SAVE, request(target(), 1, line(HOLE, 1)), 409);
        var changed = input.deepCopy();
        changed.withArray("rows").set(0, line(HOLE, 1).put("signature", "v2"));
        expect(SAVE, changed, 409);
        assertEquals(second, expect(READ, target(), 200));
        assertEquals(List.of(1, 2), jdbc.queryForList("select revision from cad_drawing_balloon order by revision", Integer.class));
    }

    private void denied(ObjectNode replay, int status) throws Exception
    {
        expect(READ, target(), status);
        expect(SAVE, replay, status);
    }

    @Test
    void rechecksMemberDeviceAndArchiveBeforeReadsAndRetries() throws Exception
    {
        var input = request(target(), 0, line(HOLE, 1));
        save(input);
        for (int user : List.of(2, 3, 5, 6)) {
            jdbc.update("update cad_desktop_key set user_id=?", user);
            denied(input, user < 5 ? 404 : 403);
        }
        jdbc.update("update cad_desktop_key set user_id=1");
        device = "b".repeat(64);
        denied(input, 401);
        jdbc.update("update cad_desktop_key set device_fingerprint=?", device);
        denied(input, 404);
        jdbc.update("update cad_desktop_drawing_archive set device_fingerprint=? where id=?", device, FLANGE);
        empty(target());
        jdbc.update("update cad_desktop_drawing_archive set created_at='2000-01-01' where id=?", FLANGE);
        denied(input, 404);
        jdbc.update("update cad_desktop_key set expires_at='2000-01-01'");
        denied(input, 401);
        assertEquals(1, jdbc.queryForObject("select count(*) from cad_drawing_balloon", Integer.class));
    }

    @Test
    void keepsTenantHistoriesSeparateForTheSameAccountAndRequestId() throws Exception
    {
        var input = request(target(), 0, line(HOLE, 1));
        var original = save(input);
        jdbc.update("update cad_feedback_member set tenant_id=11 where user_id=1");
        empty(target());
        input.withArray("rows").set(0, locked(HOLE, 1, 12.25, -40.75));
        var current = save(input);
        assertEquals(current, expect(READ, target(), 200));
        jdbc.update("update cad_feedback_member set tenant_id=10 where user_id=1");
        assertEquals(original, expect(READ, target(), 200));
    }

    @Test
    void rejectsMalformedTargetsRowsAndDuplicateRetiredNumbers() throws Exception
    {
        for (var bad : List.of(target().put("operation", "  "), target().put("operation", "工".repeat(65)),
                target().put("jobId", "bad"), target().put("mode", "all"))) {
            expect(READ, bad, 400);
            expect(SAVE, request(bad, 0, line(HOLE, 1)), 400);
        }
        var first = line(HOLE, 1);
        expect(SAVE, request(target(), 0), 400);
        expect(SAVE, request(target(), -1, first), 400);
        expect(SAVE, request(target(), 0, first).put("requestId", "bad"), 400);
        expect(SAVE, request(target(), 0, first, line(" " + HOLE, 2)), 400);
        expect(SAVE, request(target(), 0, first, line("other", 1).put("retired", true)), 400);
        var missing = line(HOLE, 1);
        missing.remove("center");
        for (var bad : List.of(missing, line(" ", 1), line("x".repeat(1025), 1), line(HOLE, 0), line(HOLE, 1000000),
                line(HOLE, 1).put("issue", "待调整"), line(HOLE, 1).put("signature", ""), line(HOLE, 1).put("retired", 0),
                line(HOLE, 1).put("signature", "x".repeat(129)), line(HOLE, 1).put("locked", true),
                line(HOLE, 1).put("locked", "false"), line(HOLE, 1).put("number", 1.5),
                locked(HOLE, 1, -100000001, 0), locked(HOLE, 1, 0, 100000001),
                line(HOLE, 1).set("center", json.readTree("[1]")), line(HOLE, 1).set("center", json.readTree("[1,\"2\"]")))) {
            expect(SAVE, request(target(), 0, bad), 400);
        }
        empty(target());
    }

    @Test
    void acceptsBoundaryValuesAndRejectsTheNextRow() throws Exception
    {
        var rows = new ObjectNode[2048];
        rows[0] = locked("x".repeat(1024), 999999, -1e8, 1e8).put("signature", "s".repeat(128));
        for (int index = 1; index < rows.length; index++) rows[index] = line("item-" + index, index);
        var scope = target().put("operation", "序".repeat(64));
        var overflow = request(scope, 0, rows);
        overflow.withArray("rows").add(line("extra", 2048));
        expect(SAVE, overflow, 400);
        var saved = save(request(scope, 0, rows));
        assertEquals(saved, expect(READ, scope, 200));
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
            return List.of(results.get(0).get(15, TimeUnit.SECONDS), results.get(1).get(15, TimeUnit.SECONDS));
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void serializesConcurrentRetriesAndCompetingEdits() throws Exception
    {
        var input = request(target(), 0, line(HOLE, 1));
        var retries = race(input, input.deepCopy());
        assertEquals(200, retries.get(0).path("code").asInt());
        assertEquals(retries.get(0), retries.get(1));
        var results = race(request(target(), 1, locked(HOLE, 1, 30.5, -20.5)), request(target(), 1, locked(HOLE, 1, 45.5, 27.5)));
        assertEquals(List.of(200, 409), results.stream().map(r -> r.path("code").asInt()).sorted().toList());
        var winner = results.stream().filter(r -> r.hasNonNull("data")).findFirst().orElseThrow().path("data");
        assertEquals(2, winner.path("revision").asInt());
        assertEquals(winner, expect(READ, target(), 200));
        assertEquals(2, jdbc.queryForObject("select count(*) from cad_drawing_balloon", Integer.class));
    }
}
