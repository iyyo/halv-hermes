package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

/** @author wwj */
class DrawingReportSnapshotTest
{
    private static final String DEVICE = "a".repeat(64);
    private static final String JOB = "2677c386-8414-4659-a11e-afe289db217b";
    private static final String DRAWING = "9e598f61-8956-4733-803e-9518fe03b5a8";
    private final JsonMapper json = new JsonMapper();

    private ObjectNode target()
    {
        return json.createObjectNode().put("jobId", JOB).put("operation", "精加工").put("mode", "group");
    }

    private ObjectNode report(String path, String feature, String dimension, String instance)
    {
        var body = target().put("revision", 1).put("requestId", UUID.randomUUID().toString())
            .put("batch", "B1").put("piece", "01");
        String item = DRAWING + "/" + path;
        var point = body.putArray("points").addObject().put("number", 7).put("change", "recheck")
            .put("key", json.writeValueAsString(new String[] { item, null })).put("signature", "current")
            .put("itemId", item).put("positionId", item + "/" + instance);
        boolean stem = feature.startsWith("segment-") || feature.startsWith("stem-detail-");
        point.putObject("design").put("drawingId", DRAWING).put("part", stem ? "stem" : "flange")
            .put("ruleVersion", stem ? "stem-machining/1" : "flange-section/1")
            .put("featureId", feature).put("dimensionId", dimension).put("name", path)
            .put("positionLabel", instance).put("statement", path).put("unit", "mm").put("nominal", 20)
            .putNull("lowerLimit").putNull("upperLimit").putNull("cadValue").putNull("handle");
        return body;
    }

    private ObjectNode layout(JsonNode body)
    {
        var layout = target().put("revision", 0).put("requestId", UUID.randomUUID().toString());
        var rows = layout.putArray("rows");
        var row = rows.addObject().put("retired", false).put("locked", true);
        for (String field : List.of("key", "number", "signature")) row.set(field, body.at("/points/0").get(field));
        row.putArray("center").add(20).add(30);
        if ("flange".equals(body.at("/points/0/design/part").stringValue()))
            rows.addObject().put("number", 2).put("key", "[\"" + DRAWING + "/boreDiameter\",null]")
                .put("signature", "old").put("retired", true).put("locked", false).putNull("center");
        return layout;
    }

    private void verify(ObjectNode body, ObjectNode layout)
    {
        DrawingReportSnapshot.verifyPlan(json, layout.get("rows"), DrawingReportRequest.create(body));
    }

    private void reject(ObjectNode body, ObjectNode layout)
    {
        var error = assertThrows(ResponseStatusException.class, () -> verify(body, layout));
        assertEquals(HttpStatus.CONFLICT, error.getStatusCode());
    }

    @Test
    void rejectsRetiredBoreMeasurementUnderTheActiveOuterDiameterKey()
    {
        var body = report("outerDiameter", "outer", "outer-dimension", "outer");
        var plan = layout(body);
        verify(body, plan);
        body.withObject("/points/0").put("positionId", DRAWING + "/outerDiameter/bore");
        body.withObject("/points/0/design").put("featureId", "bore").put("dimensionId", "bore-dimension");
        reject(body, plan);
    }

    @Test
    void rejectsSwappedSegmentEvenIfTheDimensionAndInstanceBothFollowIt()
    {
        var body = report("segment-A-diameter", "segment-A", "segment-A-diameter", "segment-A");
        var plan = layout(body);
        verify(body, plan);
        body.withObject("/points/0").put("positionId", DRAWING + "/segment-A-diameter/segment-B");
        body.withObject("/points/0/design").put("featureId", "segment-B").put("dimensionId", "segment-B-diameter");
        reject(body, plan);
    }

    @Test
    void checksRotatedSquareDirectionsByPositionRegardlessOfRowOrder()
    {
        String feature = "stem-detail-1-square";
        var body = report(feature + "/side", feature, feature + "-side-dimension", feature + "/90");
        var plan = layout(body);
        var second = body.withObject("/points/0");
        second.withObject("design").put("positionLabel", "对边 105°");
        var first = second.deepCopy().put("positionId", DRAWING + "/" + feature + "/side/" + feature + "/0");
        first.withObject("design").put("positionLabel", "对边 15°");
        body.withArray("points").add(first);
        verify(body, plan);
        first.withObject("design").put("positionLabel", "对边 105°");
        second.withObject("design").put("positionLabel", "对边 15°");
        reject(body, plan);
    }

    @Test
    void rejectsRetiredKeysThatDuplicateAnActiveItemOrBelongToAnotherDrawing()
    {
        var body = report("outerDiameter", "outer", "outer-dimension", "outer");
        var plan = layout(body);
        var retired = plan.withObject("/rows/1");
        retired.put("key", "[\"" + DRAWING + "/boreDiameter\", null]");
        verify(body, plan);
        retired.put("key", "[\"" + JOB + "/boreDiameter\",null]");
        reject(body, plan);
        retired.put("key", "[\"" + DRAWING + "/outerDiameter\", null]");
        reject(body, plan);
    }

    @Test
    void checksRetiredHoleAgainstItsOriginalGroupAndNumberingMode()
    {
        var body = report("thickness", "body", "thickness-dimension", "group");
        var plan = layout(body);
        var retired = plan.withObject("/rows/1");
        String item = DRAWING + "/g2/holeDiameter";
        retired.put("key", json.writeValueAsString(new String[] { item, "g2-hole-1-of-4" }));
        reject(body, plan);
        body.put("mode", "hole");
        verify(body, plan);
        retired.put("key", json.writeValueAsString(new String[] { item, "g3-hole-1-of-4" }));
        reject(body, plan);
    }

    @Test
    void archivesTheSameRetiredAndRecheckRowsForTheWorkbookAndHistory() throws Exception
    {
        var jdbc = DrawingFeedbackTest.feedbackDatabase(JOB, DEVICE);
        try
        {
            for (String table : List.of("balloon", "measurement", "report"))
                jdbc.execute(Files.readString(Path.of("../sql/cad_hermes_drawing_" + table + ".sql")));
            var feedback = new DrawingFeedbackService(jdbc, json);
            var balloons = new DrawingBalloonService(jdbc, json, feedback);
            var reports = new DrawingReportService(jdbc, json, feedback);
            var body = report("outerDiameter", "outer", "outer-dimension", "outer");
            var saved = balloons.save(1, DEVICE, layout(body));
            var meta = reports.create(1, DEVICE, body);
            var query = target().set("id", meta.get("id"));
            var frozen = reports.read(1, DEVICE, query);
            assertEquals(json.readTree(json.writeValueAsString(saved)), frozen.get("plan"));
            assertEquals(1, meta.get("pointCount").intValue());
            byte[] bytes = Base64.getDecoder().decode(frozen.get("xlsx").stringValue());
            try (var book = new XSSFWorkbook(new ByteArrayInputStream(bytes)))
            {
                var changes = book.getSheet("改版清单");
                assertEquals(2, changes.getLastRowNum());
                assertEquals("02", changes.getRow(1).getCell(0).getStringCellValue());
                assertEquals("停用", changes.getRow(1).getCell(1).getStringCellValue());
                assertEquals(DRAWING + "/boreDiameter", changes.getRow(1).getCell(3).getStringCellValue());
                assertEquals("07", changes.getRow(2).getCell(0).getStringCellValue());
                assertEquals("待复验", changes.getRow(2).getCell(1).getStringCellValue());
            }
            var next = layout(body).put("revision", 1);
            next.withObject("/rows/1").put("retired", false).putArray("center").add(50).add(30);
            balloons.save(1, DEVICE, next);
            assertEquals(meta, reports.create(1, DEVICE, body));
            assertEquals(frozen, reports.read(1, DEVICE, query));
        }
        finally
        {
            jdbc.execute("shutdown");
        }
    }
}
