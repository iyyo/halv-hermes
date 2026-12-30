package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.UUID;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class DrawingReportTest extends DrawingReportHttpFixture
{
    private static final String CREATE = "/cad/desktop/reports";
    private static final String READ = CREATE + "/read";
    private static final String HISTORY = CREATE + "/history";
    private static final String BALLOONS = "/cad/desktop/balloons";
    private static final String ITEM = DRAWING + "/holeDiameter";
    private static final String PITCH = DRAWING + "/pitchDiameter";
    private static final List<String> HOLES = List.of("hole-0-of-1", "hole-1-of-4", "hole-1-of-2", "hole-3-of-4");

    private ObjectNode target()
    {
        return json.createObjectNode().put("jobId", job).put("operation", "钻孔").put("mode", "group");
    }

    private ObjectNode identity()
    {
        return json.createObjectNode().put("key", json.writeValueAsString(new String[] { ITEM, null }))
            .put("number", 3).put("signature", "v1-5dc7a9a485c5e3ac");
    }

    private ObjectNode layout(int revision)
    {
        var request = target().put("revision", revision).put("requestId", UUID.randomUUID().toString());
        var row = identity().put("locked", true).put("retired", false);
        row.putArray("center").add(92.5 + revision).add(-190.25);
        request.putArray("rows").add(row);
        return request;
    }

    private ObjectNode point(int index)
    {
        var row = identity().put("itemId", ITEM).put("positionId", ITEM + "/" + HOLES.get(index)).put("change", "initial");
        row.putObject("design").put("drawingId", DRAWING).put("part", "flange").put("ruleVersion", "flange-section/1")
            .put("featureId", "holes").put("dimensionId", "hole-dimension").put("name", "通孔直径")
            .put("positionLabel", "通孔 " + (index + 1)).put("statement", "孔径 Ø18 mm").put("unit", "mm")
            .put("nominal", 18).putNull("lowerLimit").putNull("upperLimit").put("cadValue", 18).put("handle", "90");
        return row;
    }

    private ObjectNode report(int revision)
    {
        var body = target().put("revision", revision).put("requestId", UUID.randomUUID().toString())
            .put("batch", "B1").put("piece", "01");
        var points = body.putArray("points");
        for (int i = 0; i < HOLES.size(); i++) points.add(point(i));
        return body;
    }

    private ObjectNode holeReport()
    {
        var body = report(1).put("mode", "hole");
        var signatures = List.of("v1-0c56c598f7964ebe", "v1-779e633079ede938", "v1-3176ea1cca0b6f23", "v1-8c114c42f47a5477");
        for (int i = 0; i < HOLES.size(); i++) {
            String key = json.writeValueAsString(new String[] { ITEM, HOLES.get(i) });
            body.withObject("/points/" + i).put("key", key).put("number", 3 + i).put("signature", signatures.get(i));
        }
        // 分度圆与通孔共用特征 holes，逐孔时分度圆仍只有一个孔组测点，气泡键没有孔实例。
        var pitch = body.withArray("points").addObject().put("key", json.writeValueAsString(new String[] { PITCH, null }))
            .put("number", 7).put("signature", "v1-256a9cbddd1925d0").put("itemId", PITCH)
            .put("positionId", PITCH + "/group").put("change", "initial");
        pitch.putObject("design").put("drawingId", DRAWING).put("part", "flange").put("ruleVersion", "flange-section/1")
            .put("featureId", "holes").put("dimensionId", "pitch-dimension").put("name", "分度圆直径")
            .put("positionLabel", "孔组").put("statement", "分度圆直径 Ø150 mm").put("unit", "mm")
            .put("nominal", 150).putNull("lowerLimit").putNull("upperLimit").put("cadValue", 150).put("handle", "81");
        return body;
    }

    private String measure(int index, String piece, String previous, String value) throws Exception
    {
        var point = point(index);
        var body = json.createObjectNode().put("jobId", job).put("requestId", UUID.randomUUID().toString())
            .put("previousId", previous).put("itemId", ITEM).set("positionId", point.get("positionId")).set("design", point.get("design"));
        body.putObject("scope").put("operation", "钻孔").put("batch", "B1").put("piece", piece);
        body.putObject("input").put("instrument", "内径千分尺").put("gaugeId", "G-01").put("validUntil", "2099-12-31")
            .put("environment", "20 ℃").putObject("reading").put("kind", "NUMBER").put("value", value);
        return post("/cad/desktop/measurements", body, 200).path("id").stringValue();
    }

    private JsonNode create(ObjectNode request, int measured) throws Exception
    {
        var meta = post(CREATE, request, 200);
        String id = meta.path("id").stringValue();
        String time = meta.path("createdAt").stringValue();
        assertEquals(id, UUID.fromString(id).toString());
        assertTrue(time.endsWith("Z"));
        Instant.parse(time);
        var expected = request.deepCopy().put("id", id).put("createdAt", time)
            .put("pointCount", request.path("points").size()).put("measuredCount", measured);
        expected.remove("points");
        assertEquals(expected, meta);
        return meta;
    }

    private void history(ObjectNode scope, int page, int total, List<JsonNode> rows) throws Exception
    {
        var expected = json.createObjectNode().put("total", total).set("rows", json.valueToTree(rows));
        assertEquals(expected, post(HISTORY, scope.deepCopy().put("page", page), 200));
    }

    private static HashMap<String, Integer> columnsOf(Sheet sheet)
    {
        var columns = new HashMap<String, Integer>();
        sheet.getRow(4).forEach(cell -> columns.put(cell.getStringCellValue(), cell.getColumnIndex()));
        return columns;
    }

    private void checkWorkbook(JsonNode report, String reading, String measurementId) throws Exception
    {
        var bytes = Base64.getDecoder().decode(report.path("xlsx").stringValue());
        try (var workbook = new XSSFWorkbook(new ByteArrayInputStream(bytes))) {
            var sheet = workbook.getSheet("检验作业表");
            assertTrue(sheet.getRow(0).getCell(0).getStringCellValue().contains("草稿"));
            assertTrue(sheet.getRow(2).getCell(4).getStringCellValue().contains(report.path("meta").path("id").stringValue()));
            var columns = columnsOf(sheet);
            assertEquals(4 + HOLES.size(), sheet.getLastRowNum());
            for (int i = 0; i < HOLES.size(); i++) {
                var row = sheet.getRow(5 + i);
                assertEquals("03", row.getCell(columns.get("显示号")).getStringCellValue());
                assertEquals(ITEM, row.getCell(columns.get("特性 ID")).getStringCellValue());
                assertEquals(ITEM + "/" + HOLES.get(i), row.getCell(columns.get("测点 ID")).getStringCellValue());
                assertEquals("通孔 " + (i + 1), row.getCell(columns.get("测点")).getStringCellValue());
                assertEquals(i == 0 ? reading : "", row.getCell(columns.get("实测读数")).getStringCellValue());
                assertEquals(i == 0 ? measurementId : "", row.getCell(columns.get("实测记录 ID")).getStringCellValue());
                assertEquals(i == 0 ? "待复核" : "未测", row.getCell(columns.get("测量状态")).getStringCellValue());
                assertEquals(i == 0 ? "判定规则待签核" : "", row.getCell(columns.get("待复核原因")).getStringCellValue());
            }
        }
    }

    @Test
    void exportsOneStemRoughnessReadingInMicrometresInBothModes() throws Exception
    {
        var saved = saveStemRoughness();
        var expected = java.util.Map.of("检验特性", "轴段 2 外圆粗糙度 Ra", "单位", "\u03BCm", "名义值", "1.6",
            "CAD 回读", "1.6", "图元句柄", "A7", "实测读数", "1.580000", "尺寸 ID", "segment-2-roughness",
            "测点 ID", DRAWING + "/segment-2-roughness/segment-2", "实测记录 ID", saved.get("id").stringValue());
        for (String mode : List.of("group", "hole")) {
            try (var workbook = exportSingleMeasurement(saved, mode)) {
                var sheet = workbook.getSheet("检验作业表");
                assertEquals(5, sheet.getLastRowNum());
                var columns = columnsOf(sheet);
                expected.forEach((name, value) -> assertEquals(value, sheet.getRow(5).getCell(columns.get(name)).getStringCellValue(), name));
            }
        }
    }

    @Test
    void keepsPitchDiameterOnGroupInHoleMode() throws Exception
    {
        var request = holeReport();
        var scope = target().put("mode", "hole");
        var layout = scope.deepCopy().put("revision", 0).put("requestId", UUID.randomUUID().toString());
        var rows = layout.putArray("rows");
        for (JsonNode point : request.path("points")) {
            var row = rows.addObject().put("locked", true).put("retired", false);
            row.set("key", point.get("key")).set("number", point.get("number")).set("signature", point.get("signature"));
            row.putArray("center").add(20 * point.get("number").asInt()).add(155);
        }
        var plan = post(BALLOONS, layout, 200);
        var wrongPitch = holeReport();
        wrongPitch.withObject("/points/" + HOLES.size()).put("positionId", PITCH + "/" + HOLES.get(0));
        post(CREATE, wrongPitch, 409);
        var wrongHole = holeReport();
        wrongHole.withObject("/points/0").put("positionId", ITEM + "/group");
        post(CREATE, wrongHole, 409);

        var meta = create(request, 0);
        assertEquals(5, meta.path("pointCount").asInt());
        var frozen = post(READ, scope.set("id", meta.get("id")), 200);
        assertEquals(plan, frozen.path("plan"));
        var bytes = Base64.getDecoder().decode(frozen.path("xlsx").stringValue());
        try (var workbook = new XSSFWorkbook(new ByteArrayInputStream(bytes))) {
            var sheet = workbook.getSheet("检验作业表");
            var columns = columnsOf(sheet);
            assertEquals(9, sheet.getLastRowNum());
            var pitch = sheet.getRow(9);
            assertEquals("07", pitch.getCell(columns.get("显示号")).getStringCellValue());
            assertEquals("孔组", pitch.getCell(columns.get("测点")).getStringCellValue());
            assertEquals(PITCH + "/group", pitch.getCell(columns.get("测点 ID")).getStringCellValue());
            assertEquals(json.writeValueAsString(new String[] { PITCH, null }), pitch.getCell(columns.get("气泡键")).getStringCellValue());
        }
    }

    @Test
    void freezesLatestReadingsAndLayoutAcrossRetestsEditsAndReplays() throws Exception
    {
        var plan = post(BALLOONS, layout(0), 200);
        String first = measure(0, "01", null, "18.0010");
        String latest = measure(0, "01", first, "+18.0020");
        measure(1, "02", null, "19.9990");
        var request = report(1);
        var meta = create(request, 1);
        var changed = request.deepCopy();
        for (var point : changed.withArray("points")) ((ObjectNode) point).put("change", "recheck");
        post(CREATE, changed, 409);
        var query = target().set("id", meta.get("id"));
        var frozen = post(READ, query, 200);
        assertEquals(3, frozen.size());
        assertEquals(meta, frozen.path("meta"));
        assertEquals(plan, frozen.path("plan"));
        checkWorkbook(frozen, "+18.0020", latest);
        String retest = measure(0, "01", latest, "18.0030");
        var moved = post(BALLOONS, layout(1), 200);
        assertEquals(meta, post(CREATE, request, 200));
        post(CREATE, request.deepCopy().put("piece", "02"), 409);
        post(CREATE, report(1), 409);
        var next = create(report(2), 1);
        var updated = post(READ, target().set("id", next.get("id")), 200);
        assertEquals(moved, updated.path("plan"));
        checkWorkbook(updated, "18.0030", retest);
        assertEquals(frozen, post(READ, query, 200));
        history(target(), 1, 2, List.of(next, meta));
    }

    @Test
    void rejectsMissingStaleDuplicateAndMismatchedPointsWithoutArchiving() throws Exception
    {
        post(CREATE, report(1), 409);
        post(CREATE, report(0), 400);
        post(CREATE, report(1).set("points", json.createArrayNode()), 400);
        var unplaced = layout(0);
        unplaced.withObject("/rows/0").put("locked", false).putNull("center");
        post(BALLOONS, unplaced, 200);
        post(CREATE, report(1), 409);
        post(BALLOONS, layout(1), 200);
        var duplicate = report(2);
        duplicate.withArray("points").add(point(0));
        post(CREATE, duplicate, 400);
        measure(0, "01", null, "18.000");
        var wrongDesign = point(0);
        // 测点名称在同组可各异，只有与该点最新实测的设计快照比对才会发现错配。
        wrongDesign.withObject("design").put("positionLabel", "通孔 9");
        for (var bad : List.of(point(0).put("number", 4), point(0).put("signature", "stale"),
                point(0).put("positionId", DRAWING + "/outerDiameter/outer"), point(0).put("change", "same"),
                point(0).put("itemId", DRAWING + "/outerDiameter"), wrongDesign)) {
            var invalid = report(2);
            invalid.withArray("points").set(0, bad);
            post(CREATE, invalid, 409);
        }
        var incomplete = layout(2);
        var other = identity().put("key", json.writeValueAsString(new String[] { DRAWING + "/outerDiameter", null }))
            .put("number", 1).put("retired", false).put("locked", false);
        other.putArray("center").add(0).add(155);
        incomplete.withArray("rows").add(other);
        post(BALLOONS, incomplete, 200);
        post(CREATE, report(3), 409);
        var retired = incomplete.put("revision", 3).put("requestId", UUID.randomUUID().toString());
        retired.withObject("/rows/0").put("retired", true);
        retired.withObject("/rows/1").put("retired", true);
        post(BALLOONS, retired, 200);
        post(CREATE, report(4), 409);
        history(target(), 1, 0, List.of());
    }

    @Test
    void pagesAllRevisionsBatchesAndPiecesNewestFirst() throws Exception
    {
        post(BALLOONS, layout(0), 200);
        var records = new ArrayList<JsonNode>();
        for (int i = 1; i <= 11; i++) {
            if (i == 6) post(BALLOONS, layout(1), 200);
            var request = report(i < 6 ? 1 : 2).put("batch", "B" + (i % 2)).put("piece", "件" + i);
            records.add(0, create(request, 0));
        }
        history(target(), 1, 11, records.subList(0, 10));
        history(target(), 2, 11, records.subList(10, 11));
        history(target(), 3, 11, List.of());
        post(HISTORY, target().put("page", 0), 400);
    }

    @Test
    void restrictsReportsToTheOriginalTenantArchiveOperationAndMode() throws Exception
    {
        post(BALLOONS, layout(0), 200);
        var input = report(1);
        var meta = create(input, 0);
        for (var other : List.of(target().put("jobId", DRAWING), target().put("operation", "精车"), target().put("mode", "hole"))) {
            history(other, 1, 0, List.of());
            post(READ, other.set("id", meta.get("id")), 404);
        }
        jdbc.update("update cad_feedback_member set tenant_id=11 where user_id=1");
        history(target(), 1, 0, List.of());
        post(READ, target().set("id", meta.get("id")), 404);
        jdbc.update("update cad_feedback_member set tenant_id=10 where user_id=1");
        jdbc.update("update cad_desktop_key set user_id=2");
        denied(input, meta, 404);
        jdbc.update("update cad_desktop_key set user_id=5");
        denied(input, meta, 403);
        jdbc.update("update cad_desktop_key set user_id=1");
        jdbc.update("update cad_desktop_drawing_archive set device_fingerprint=? where id=?", "b".repeat(64), job);
        denied(input, meta, 404);
        jdbc.update("update cad_desktop_drawing_archive set device_fingerprint=?,created_at='2000-01-01' where id=?", DEVICE, job);
        denied(input, meta, 404);
        jdbc.update("update cad_desktop_key set revoked=true");
        denied(input, meta, 401);
    }

    private void denied(ObjectNode replay, JsonNode meta, int status) throws Exception
    {
        post(CREATE, replay, status);
        post(HISTORY, target().put("page", 1), status);
        post(READ, target().set("id", meta.get("id")), status);
    }
}
