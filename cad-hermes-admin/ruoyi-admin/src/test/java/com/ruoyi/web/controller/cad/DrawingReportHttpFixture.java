package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.UUID;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.web.server.context.WebServerApplicationContext;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
abstract class DrawingReportHttpFixture
{
    private static final String KEY = "cad_" + "r".repeat(43);
    static final String DEVICE = "a".repeat(64);
    // 自建法兰 CPoRC9 的图纸族，每个用例单独归档一版。
    static final String DRAWING = "9e598f61-8956-4733-803e-9518fe03b5a8";
    private final HttpClient http = HttpClient.newHttpClient();
    private ConfigurableApplicationContext context;
    private String origin;
    JdbcTemplate jdbc;
    JsonMapper json;
    String job;

    @BeforeAll
    void start() throws Exception
    {
        var app = new SpringApplication(DrawingMeasurementTest.Config.class, DesktopActivityController.class,
            DrawingBalloonController.class, DrawingBalloonService.class, DrawingReportController.class, DrawingReportService.class);
        context = app.run("--spring.config.location=optional:classpath:/cad-tool-http-test.yml",
            "--server.address=127.0.0.1", "--server.port=0", "--spring.devtools.restart.enabled=false",
            "--token.header=Authorization", "--token.secret=" + UUID.randomUUID(), "--token.expireTime=30", "--fixture.job=" + DRAWING);
        origin = "http://127.0.0.1:" + ((WebServerApplicationContext) context).getWebServer().getPort();
        json = context.getBean(JsonMapper.class);
        jdbc = context.getBean(JdbcTemplate.class);
        for (String name : List.of("measurement", "balloon", "report")) {
            jdbc.execute(Files.readString(Path.of("../sql/cad_hermes_drawing_" + name + ".sql")));
        }
        jdbc.execute("""
            create table cad_desktop_key(user_id bigint, key_digest varchar(64), device_fingerprint varchar(64),
              revoked boolean, expires_at timestamp)
            """);
        jdbc.update("insert into cad_desktop_key values (1,?,?,false,null)", DesktopKeys.digest(KEY), DEVICE);
    }

    @BeforeEach
    void archiveVersion()
    {
        job = UUID.randomUUID().toString();
        jdbc.update("update cad_desktop_key set user_id=1,revoked=false");
        jdbc.update("update cad_feedback_member set tenant_id=10 where user_id=1");
        jdbc.update("insert into cad_desktop_drawing_archive values (?,1,?,current_timestamp(3))", job, DEVICE);
    }

    @AfterAll
    void stop()
    {
        if (context != null) context.close();
        if (jdbc != null) jdbc.execute("shutdown");
    }

    ObjectNode archiveInspection(JsonNode points)
    {
        var items = new LinkedHashMap<String, ObjectNode>();
        for (var point : points)
        {
            var id = point.get("itemId").stringValue();
            var design = (ObjectNode) point.get("design").deepCopy();
            var label = design.remove("positionLabel");
            var item = items.computeIfAbsent(id, key -> json.createObjectNode().put("itemId", key).set("design", design));
            item.withArray("positions").addObject().set("id", point.get("positionId")).set("label", label);
        }
        var manifest = json.createObjectNode().put("schemaVersion", 1).put("jobId", job);
        manifest.putArray("items").addAll(items.values());
        DrawingInspectionArchive.parse(job, manifest.toString()).insert(jdbc, job);
        return manifest;
    }

    JsonNode saveScope(ObjectNode target, String... itemIds) throws Exception
    {
        var layout = (ObjectNode) post("/cad/desktop/balloons/read", target, 200);
        layout.put("requestId", UUID.randomUUID().toString());
        var selected = List.of(itemIds);
        layout.set("itemIds", json.valueToTree(selected));
        for (var row : layout.get("rows"))
        {
            var id = json.readTree(row.get("key").stringValue()).get(0).stringValue();
            ((ObjectNode) row).put("retired", !selected.contains(id));
        }
        return post("/cad/desktop/balloons", layout, 200);
    }

    JsonNode saveStemRoughness() throws Exception
    {
        String item = DRAWING + "/segment-2-roughness";
        var body = json.createObjectNode().put("jobId", job).put("requestId", UUID.randomUUID().toString())
            .putNull("previousId").put("itemId", item).put("positionId", item + "/segment-2");
        body.putObject("scope").put("operation", "精磨").put("batch", "B1").put("piece", "01");
        body.putObject("input").put("instrument", "粗糙度仪").put("gaugeId", "R01").putNull("validUntil")
            .putNull("environment").putObject("reading").put("kind", "NUMBER").put("value", "1.580000");
        var design = body.putObject("design").put("drawingId", DRAWING).put("part", "stem")
            .put("ruleVersion", "stem-profile/1").put("featureId", "segment-2").put("dimensionId", "segment-2-roughness")
            .put("name", "轴段 2 外圆粗糙度 Ra").put("positionLabel", "轴段 2")
            .put("statement", "轴段 2 外圆粗糙度 Ra 1.6 μm · 要求去除材料").put("unit", "μm")
            .put("nominal", 1.6).putNull("lowerLimit").putNull("upperLimit").put("cadValue", 1.6).put("handle", "A7");
        var saved = post("/cad/desktop/measurements", body, 200);
        assertEquals(design, saved.get("design"));
        return saved;
    }

    XSSFWorkbook exportSingleMeasurement(JsonNode saved, String mode) throws Exception
    {
        var scope = saved.get("scope");
        var target = json.createObjectNode().put("jobId", job).put("mode", mode).set("operation", scope.get("operation"));
        String item = saved.get("itemId").stringValue();
        var identity = json.createObjectNode().put("key", json.writeValueAsString(new String[] { item, null }))
            .put("number", 1).put("signature", "v1-783e6ec4306a5f72");
        var layout = target.deepCopy().put("revision", 0).put("requestId", UUID.randomUUID().toString());
        var row = identity.deepCopy().put("locked", true).put("retired", false);
        row.putArray("center").add(120).add(80);
        layout.putArray("rows").add(row);
        post("/cad/desktop/balloons", layout, 200);

        var request = target.deepCopy().put("revision", 1).put("requestId", UUID.randomUUID().toString())
            .set("batch", scope.get("batch")).set("piece", scope.get("piece"));
        var point = identity.put("change", "initial").put("itemId", item)
            .set("positionId", saved.get("positionId")).set("design", saved.get("design"));
        request.putArray("points").add(point);
        var meta = post("/cad/desktop/reports", request, 200);
        assertEquals(1, meta.path("measuredCount").asInt());
        var result = post("/cad/desktop/reports/read", target.set("id", meta.get("id")), 200);
        var bytes = Base64.getDecoder().decode(result.path("xlsx").stringValue());
        return new XSSFWorkbook(new ByteArrayInputStream(bytes));
    }

    HttpResponse<byte[]> send(String path, String contentType, HttpRequest.BodyPublisher payload) throws Exception
    {
        var request = HttpRequest.newBuilder(URI.create(origin + path)).timeout(Duration.ofSeconds(15))
            .header("X-Cad-Desktop-Key", KEY).header("X-Cad-Desktop-Device", DEVICE).header("Content-Type", contentType)
            .POST(payload).build();
        return http.send(request, HttpResponse.BodyHandlers.ofByteArray());
    }

    JsonNode post(String path, ObjectNode input, int status) throws Exception
    {
        return postBody(path, input, status).path("data");
    }

    JsonNode postBody(String path, ObjectNode input, int status) throws Exception
    {
        var response = send(path, "application/json", HttpRequest.BodyPublishers.ofByteArray(json.writeValueAsBytes(input)));
        var body = json.readTree(response.body());
        assertEquals(status, response.statusCode(), path + " " + body.path("msg").asString(""));
        assertEquals(status, body.path("code").asInt());
        if (status != 200) {
            assertFalse(body.hasNonNull("data"));
            assertTrue(body.path("msg").asString("").matches(".*[一-龥].*"));
        }
        return body;
    }
}
