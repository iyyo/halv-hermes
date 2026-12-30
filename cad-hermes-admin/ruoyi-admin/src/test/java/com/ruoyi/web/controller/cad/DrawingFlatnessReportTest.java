package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.math.BigDecimal;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class DrawingFlatnessReportTest extends DrawingReportHttpFixture
{
    private static final String BALLOONS = "/cad/desktop/balloons";
    private static final String REPORTS = "/cad/desktop/reports";
    private static final String MEASUREMENTS = "/cad/desktop/measurements";
    private static final String OPERATION = "端面精磨";
    private static final String FRONT = DRAWING + "/flatness.front";
    private static final String BACK = DRAWING + "/flatness.back";
    private static final String THICKNESS = DRAWING + "/thickness";

    private String key(String id, String hole)
    {
        return json.writeValueAsString(new String[] { id, hole });
    }

    private ObjectNode point(String id, int number, String feature, String dimension, String name, double value)
    {
        String text = BigDecimal.valueOf(value).stripTrailingZeros().toPlainString();
        var point = json.createObjectNode().put("itemId", id).put("positionId", id + "/group")
            .put("number", number).put("key", key(id, null)).put("signature", "v1-" + number + "-" + text)
            .put("change", "initial");
        point.putObject("design").put("drawingId", DRAWING).put("ruleVersion", "flange-section/1")
            .put("part", "flange").put("featureId", feature).put("dimensionId", dimension)
            .put("name", name).put("positionLabel", name).put("statement", name + " " + text + " mm")
            .put("unit", "mm").put("nominal", value).putNull("lowerLimit").putNull("upperLimit")
            .put("cadValue", value).put("handle", "A" + number);
        return point;
    }

    private ObjectNode thickness()
    {
        return point(THICKNESS, 4, "body", "thickness-dimension", "法兰厚度", 20);
    }

    private ObjectNode flatness(String id, double tolerance)
    {
        return point(id, FRONT.equals(id) ? 7 : 8, "body", "flatness-dimension",
            FRONT.equals(id) ? "基体正面平面度" : "基体背面平面度", tolerance);
    }

    private ObjectNode target(String mode)
    {
        return json.createObjectNode().put("jobId", job).put("operation", OPERATION).put("mode", mode);
    }

    private ObjectNode report(String mode, ObjectNode... points)
    {
        var body = target(mode).put("revision", 1).put("batch", "B1").put("piece", "01")
            .put("requestId", UUID.randomUUID().toString());
        body.putArray("points").addAll(List.of(points));
        return body;
    }

    private ObjectNode layout(ObjectNode report)
    {
        var plan = target(report.get("mode").stringValue()).put("revision", 0).put("requestId", UUID.randomUUID().toString());
        var rows = plan.putArray("rows");
        for (JsonNode point : report.get("points"))
        {
            var row = rows.addObject().put("locked", false).put("retired", false);
            for (String field : List.of("key", "number", "signature")) row.set(field, point.get(field));
            row.putArray("center").add(20 * rows.size()).add(80);
        }
        return plan;
    }

    private ObjectNode measurement(JsonNode point, String reading)
    {
        var request = json.createObjectNode().put("jobId", job).put("requestId", UUID.randomUUID().toString())
            .putNull("previousId");
        for (String field : List.of("itemId", "positionId", "design")) request.set(field, point.get(field));
        request.putObject("scope").put("operation", OPERATION).put("batch", "B1").put("piece", "01");
        request.putObject("input").put("instrument", "三坐标").put("gaugeId", "M01").put("validUntil", "2099-12-31")
            .putNull("environment").putObject("reading").put("kind", "NUMBER").put("value", reading);
        return request;
    }

    private void reject(ObjectNode point)
    {
        var body = report("group", point);
        var upload = assertThrows(ResponseStatusException.class, () -> archiveInspection(body.get("points")));
        var save = assertThrows(ResponseStatusException.class,
            () -> DrawingMeasurementRequest.submission(measurement(point, "0.018")));
        var export = assertThrows(ResponseStatusException.class, () -> DrawingReportRequest.create(body));
        assertEquals(HttpStatus.BAD_REQUEST, upload.getStatusCode());
        assertEquals(upload.getReason(), save.getReason());
        assertEquals(upload.getReason(), export.getReason());
    }

    @Test
    void requiresOneNamedBodyFaceAndOneGroupPositionOnTheSameDrawing()
    {
        var point = flatness(FRONT, 0.02);
        var design = point.withObject("design");
        for (var invalid : List.of(design.deepCopy().put("part", "stem"), design.deepCopy().put("drawingId", job),
            design.deepCopy().put("featureId", "raised-face"), design.deepCopy().put("dimensionId", "thickness-dimension"),
            design.deepCopy().put("name", "基体背面平面度"), design.deepCopy().put("positionLabel", "孔 1"),
            design.deepCopy().put("statement", "基体正面平面度 0.02 mm A")))
            reject(point.deepCopy().set("design", invalid));
        for (String id : List.of(BACK, THICKNESS, DRAWING + "/flatness.side", DRAWING + "/g2/flatness.front"))
            reject(point.deepCopy().put("itemId", id).put("positionId", id + "/group"));
        for (String position : List.of(BACK + "/group", FRONT + "/body", FRONT + "/hole-0-of-1"))
            reject(point.deepCopy().put("positionId", position));
    }

    @Test
    void requiresExactToleranceTextAndReadbackWithoutLinearLimits()
    {
        var point = flatness(BACK, 0.02);
        var design = point.withObject("design");
        for (var invalid : List.of(design.deepCopy().put("unit", "μm"), design.deepCopy().put("cadValue", 0.0200000001),
            design.deepCopy().putNull("cadValue"), design.deepCopy().putNull("handle"), design.deepCopy().put("handle", "000"),
            design.deepCopy().put("handle", "G7"), design.deepCopy().put("statement", "基体背面平面度 0.03 mm"),
            design.deepCopy().put("lowerLimit", 0), design.deepCopy().put("upperLimit", 0.02),
            design.deepCopy().put("lowerLimit", 0.01).put("upperLimit", 0.03)))
            reject(point.deepCopy().set("design", invalid));
        for (double value : new double[] { -1, 0, 0.0000001, 1.0000001, 1_000_000.000001 })
            reject(flatness(FRONT, value));
        for (double value : new double[] { 0.000001, 0.123456, 1_000_000 })
        {
            var body = report("group", thickness(), flatness(BACK, value));
            DrawingReportSnapshot.verifyPlan(json, layout(body).get("rows"), DrawingReportRequest.create(body));
        }
    }

    @Test
    void requiresValidThicknessAndUniqueFrameAndTextHandleOnTheWholeSheet()
    {
        var front = flatness(FRONT, 0.02);
        var zero = thickness();
        zero.withObject("design").put("nominal", 0);
        var shared = thickness();
        shared.withObject("design").put("handle", "00a7");
        for (var body : List.of(report("group", front), report("group", zero, front), report("group", shared, front),
            report("group", thickness(), front, flatness(BACK, 0.03))))
        {
            assertThrows(ResponseStatusException.class, () -> archiveInspection(body.get("points")));
            assertThrows(ResponseStatusException.class, () ->
                DrawingReportSnapshot.verifyPlan(json, layout(body).get("rows"), DrawingReportRequest.create(body)));
        }
        var points = report("group", thickness(), front, front).get("points");
        assertThrows(ResponseStatusException.class, () -> archiveInspection(points));
    }

    @Test
    void preservesTheNumberForToleranceChangesAndRetiresTheOldFaceOnSwitchOrRemoval()
    {
        var front = flatness(FRONT, 0.02);
        var original = layout(report("hole", thickness(), front));
        var old = original.withObject("/rows/1");
        var edited = report("hole", thickness(), flatness(FRONT, 0.03).put("change", "recheck"));
        var rows = layout(edited).withArray("rows");
        DrawingReportSnapshot.verifyPlan(json, rows, DrawingReportRequest.create(edited));
        assertEquals(old.get("key"), rows.get(1).get("key"));
        assertNotEquals(old.get("signature"), rows.get(1).get("signature"));
        assertEquals("待复验", DrawingReportChange.byNumber(edited.get("points"), rows).get(7).label());

        var switched = report("hole", thickness(), flatness(BACK, 0.02).put("change", "new"));
        var removed = report("hole", thickness());
        for (var body : List.of(switched, removed))
        {
            var plan = layout(body).withArray("rows");
            var retired = old.deepCopy().put("retired", true);
            plan.add(retired);
            var request = DrawingReportRequest.create(body);
            DrawingReportSnapshot.verifyPlan(json, plan, request);
            var changes = DrawingReportChange.byNumber(request.points(), plan);
            assertEquals(new DrawingReportChange("停用", "", FRONT), changes.get(7));
            if (body == switched) assertEquals(new DrawingReportChange("新增", "基体背面平面度", BACK), changes.get(8));
            else assertEquals(1, changes.size());
            retired.put("key", key(FRONT, "hole-0-of-1"));
            assertThrows(ResponseStatusException.class, () -> DrawingReportSnapshot.verifyPlan(json, plan, request));
        }
    }

    @Test
    void keepsOneNumberAcrossScopeChangesAndFreezesBothReadingsForReview() throws Exception
    {
        var front = flatness(FRONT, 0.02);
        var primary = point(DRAWING + "/pitchDiameter", 1, "holes", "pitch-dimension", "分度圆直径", 160);
        var extra = point(DRAWING + "/g2/pitchDiameter", 5, "g2-holes", "g2-pitch-dimension", "G2 分度圆直径", 110);
        var full = report("group", primary, thickness(), extra, front);
        archiveInspection(full.get("points"));
        var first = post(MEASUREMENTS, measurement(front, "0.018000"), 200);
        var again = measurement(front, "0.023000").set("previousId", first.get("id"));
        assertEquals("RULE_PENDING", post(MEASUREMENTS, again, 200).get("reason").stringValue());
        var history = json.createObjectNode().put("jobId", job).put("page", 1).put("itemId", FRONT)
            .put("positionId", FRONT + "/group").set("scope", again.get("scope"));
        assertEquals(2, post(MEASUREMENTS + "/history", history, 200).get("total").intValue());
        post(MEASUREMENTS + "/history", history.put("positionId", BACK + "/group"), 400);

        for (String mode : List.of("group", "hole"))
        {
            full.put("mode", mode);
            var plan = layout(full);
            plan.putArray("itemIds").add(primary.get("itemId")).add(THICKNESS).add(extra.get("itemId")).add(FRONT);
            var wrong = plan.deepCopy();
            wrong.withObject("/rows/3").put("key", key(FRONT, "hole-0-of-1"));
            post(BALLOONS, wrong, 409);
            post(BALLOONS, plan, 200);
            var target = target(mode);
            var narrowed = saveScope(target, THICKNESS);
            assertTrue(narrowed.at("/rows/3/retired").booleanValue());
            var restored = saveScope(target, FRONT);
            assertEquals(7, restored.at("/rows/3/number").intValue());
            var request = report(mode, front.deepCopy().put("change", "recheck")).set("revision", restored.get("revision"));
            var changed = request.deepCopy();
            changed.withObject("/points/0/design").put("handle", "B7");
            post(REPORTS, changed, 409);
            post(REPORTS, full.deepCopy().set("revision", restored.get("revision")), 409);
            var meta = post(REPORTS, request, 200);
            assertEquals(1, meta.get("pointCount").intValue());
            assertEquals(1, meta.get("measuredCount").intValue());
            var result = post(REPORTS + "/read", target.set("id", meta.get("id")), 200);
            checkWorkbook(result);
        }
    }

    private void checkWorkbook(JsonNode result) throws Exception
    {
        byte[] bytes = Base64.getDecoder().decode(result.get("xlsx").stringValue());
        try (var book = new XSSFWorkbook(new ByteArrayInputStream(bytes)))
        {
            var sheet = book.getSheet("检验作业表");
            assertEquals(5, sheet.getLastRowNum());
            var row = sheet.getRow(5);
            assertEquals("07", row.getCell(0).getStringCellValue());
            assertEquals("基体正面平面度 0.02 mm", row.getCell(3).getStringCellValue());
            assertEquals("mm", row.getCell(4).getStringCellValue());
            assertEquals("0.02", row.getCell(5).getStringCellValue());
            assertEquals("", row.getCell(6).getStringCellValue());
            assertEquals("", row.getCell(7).getStringCellValue());
            assertEquals("0.02", row.getCell(8).getStringCellValue());
            assertEquals("0.023000", row.getCell(9).getStringCellValue());
            assertEquals("待复核", row.getCell(10).getStringCellValue());
            assertEquals("待复验", row.getCell(11).getStringCellValue());
            assertEquals(FRONT + "/group", row.getCell(14).getStringCellValue());
            assertEquals("A7", row.getCell(28).getStringCellValue());
            assertEquals("0.018000", row.getCell(31).getStringCellValue());
            assertEquals(CellType.BLANK, row.getCell(32).getCellType());
            var change = book.getSheet("改版清单").getRow(4);
            assertEquals("07", change.getCell(0).getStringCellValue());
            assertEquals("待复验", change.getCell(1).getStringCellValue());
            assertEquals(FRONT, change.getCell(3).getStringCellValue());
        }
    }
}
