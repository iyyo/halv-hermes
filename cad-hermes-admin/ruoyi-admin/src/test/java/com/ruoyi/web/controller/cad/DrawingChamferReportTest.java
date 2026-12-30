package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

/** @author wwj */
class DrawingChamferReportTest
{
    private static final String DRAWING = "71b2e9fc-9ab4-4c30-87ab-665d0eab40f2";
    private static final String JOB = "2677c386-8414-4659-a11e-afe289db217b";
    private static final String LEFT = "stem-detail-1-chamfer";
    private static final String RIGHT = "stem-detail-3-chamfer";
    private final JsonMapper json = new JsonMapper();

    private ObjectNode target()
    {
        return json.createObjectNode().put("jobId", JOB).put("operation", "精车").put("mode", "hole")
            .put("requestId", UUID.randomUUID().toString());
    }

    private void point(ArrayNode points, String feature, String parameter, String name, int nominal)
    {
        boolean detail = feature.startsWith("stem-detail-");
        boolean angle = "angleDegrees".equals(parameter);
        String unit = angle ? "°" : "mm";
        String dimension = angle ? feature + "-note-1" : feature + "-" + parameter + (detail ? "-dimension" : "");
        String item = DRAWING + "/" + (detail ? feature + "/" + parameter : dimension);
        int number = points.size() + 1;
        var point = points.addObject().put("key", json.writeValueAsString(new String[] { item, null }))
            .put("number", number).put("signature", "stem-" + number).put("change", angle ? "same" : "recheck")
            .put("itemId", item).put("positionId", item + "/" + feature);
        String label = switch (feature)
        {
            case LEFT -> "轴段 1 · 左端外圆倒角";
            case RIGHT -> "轴段 3 · 右端外圆倒角";
            default -> name;
        };
        var design = point.putObject("design").put("drawingId", DRAWING).put("part", "stem")
            .put("ruleVersion", "stem-machining/1").put("featureId", feature).put("dimensionId", dimension)
            .put("name", name).put("positionLabel", label)
            .put("statement", (detail ? label + " · " : "") + name + " " + nominal + " " + unit)
            .put("unit", unit).put("nominal", nominal).putNull("lowerLimit").putNull("upperLimit");
        if (angle) design.putNull("cadValue").putNull("handle");
        else design.put("cadValue", nominal).put("handle", Integer.toHexString(160 + number));
    }

    private ObjectNode draft(String... ends)
    {
        var request = target().put("revision", 1).put("batch", "B1").put("piece", "01");
        var points = request.putArray("points");
        for (String feature : List.of("segment-导向", "segment-2", "segment-R"))
        {
            int index = points.size() / 2 + 1;
            point(points, feature, "length", "轴段 " + index + "长度", 20 + index);
            point(points, feature, "diameter", "轴段 " + index + "轴径", 10 + 2 * index);
        }
        for (String feature : ends)
        {
            point(points, feature, "size", "倒角尺寸", 2);
            point(points, feature, "angleDegrees", "倒角角度", 45);
        }
        return request;
    }

    private DrawingInspectionArchive archive(ObjectNode request)
    {
        var manifest = json.createObjectNode().put("schemaVersion", 1).put("jobId", JOB).put("parentId", DRAWING);
        var items = manifest.putArray("items");
        for (JsonNode point : request.get("points"))
        {
            var design = (ObjectNode) point.get("design").deepCopy();
            var item = items.addObject().set("itemId", point.get("itemId")).set("design", design);
            item.putArray("positions").addObject().set("id", point.get("positionId"))
                .set("label", design.remove("positionLabel"));
        }
        return DrawingInspectionArchive.parse(JOB, json.writeValueAsString(manifest));
    }

    private ObjectNode measurement(JsonNode point)
    {
        var body = json.createObjectNode().put("jobId", JOB).put("requestId", UUID.randomUUID().toString()).putNull("previousId");
        for (String key : List.of("itemId", "positionId", "design")) body.set(key, point.get(key));
        body.putObject("scope").put("operation", "精车").put("batch", "B1").put("piece", "01");
        String reading = "°".equals(point.at("/design/unit").stringValue()) ? "45.00" : "+2.0010";
        body.putObject("input").put("instrument", "轮廓仪").put("gaugeId", "C01").putNull("validUntil")
            .putNull("environment").putObject("reading").put("kind", "NUMBER").put("value", reading);
        return body;
    }

    @Test
    void keepsSeparateBalloonKeysForSizeAndAngleInBothModes()
    {
        for (String mode : List.of("group", "hole"))
        {
            var request = draft(LEFT).put("mode", mode);
            var layout = target().put("mode", mode).put("revision", 0);
            var rows = layout.putArray("rows");
            for (JsonNode point : request.get("points"))
            {
                var row = rows.addObject().put("locked", true).put("retired", false);
                for (String key : List.of("key", "number", "signature")) row.set(key, point.get(key));
                row.putArray("center").add(20 * rows.size()).add(80);
            }
            var saved = DrawingBalloonRequest.save(layout);
            DrawingReportSnapshot.verifyPlan(json, saved.rows(), DrawingReportRequest.create(request));

            // 互换两组气泡，编号、签名和覆盖数量仍然匹配，只有特性与气泡的关联出错。
            var size = request.withObject("/points/6");
            var angle = request.withObject("/points/7");
            for (String key : List.of("key", "number", "signature"))
            {
                JsonNode previous = size.get(key);
                size.set(key, angle.get(key));
                angle.set(key, previous);
            }
            var crossed = DrawingReportRequest.create(request);
            var error = assertThrows(ResponseStatusException.class,
                () -> DrawingReportSnapshot.verifyPlan(json, saved.rows(), crossed));
            assertEquals(HttpStatus.CONFLICT, error.getStatusCode());
        }
    }

    @Test
    void preservesIndependentSizeAndTextAngleAcrossArchiveMeasurementsAndWorkbook() throws IOException
    {
        var request = draft(LEFT, RIGHT);
        var archive = archive(request);
        assertEquals(DRAWING, archive.parentId());
        assertEquals(10, archive.designs().size());
        var report = DrawingReportRequest.create(request);
        DrawingReportSnapshot.verifyPatterns(report.points());
        for (JsonNode point : report.points())
        {
            var submission = DrawingMeasurementRequest.submission(measurement(point));
            assertEquals(archive.designs().get(DrawingReportRequest.pointKey(point)), submission.design());
        }
        JsonNode size = report.points().get(6);
        var record = measurement(size).put("reason", "UNKNOWN_CALIBRATION");
        byte[] bytes = DrawingReportWorkbook.write(request, report.points(), Map.of(DrawingReportRequest.pointKey(size), record));
        try (var book = new XSSFWorkbook(new ByteArrayInputStream(bytes)))
        {
            var sheet = book.getSheetAt(0);
            var linear = sheet.getRow(11);
            var angle = sheet.getRow(12);
            assertEquals("倒角尺寸", linear.getCell(1).getStringCellValue());
            assertEquals("mm", linear.getCell(4).getStringCellValue());
            assertEquals("2", linear.getCell(8).getStringCellValue());
            assertEquals("+2.0010", linear.getCell(9).getStringCellValue());
            assertEquals("待复验", linear.getCell(11).getStringCellValue());
            assertEquals("a7", linear.getCell(28).getStringCellValue());
            assertEquals("倒角角度", angle.getCell(1).getStringCellValue());
            assertEquals("°", angle.getCell(4).getStringCellValue());
            assertEquals("45", angle.getCell(5).getStringCellValue());
            assertEquals("", angle.getCell(8).getStringCellValue());
            assertEquals("未测", angle.getCell(10).getStringCellValue());
            assertEquals("沿用", angle.getCell(11).getStringCellValue());
            assertEquals(LEFT + "-note-1", angle.getCell(27).getStringCellValue());
            assertEquals("", angle.getCell(28).getStringCellValue());
        }
    }

    private void rejectPoint(ObjectNode request, int index)
    {
        var body = measurement(request.get("points").get(index));
        var save = assertThrows(ResponseStatusException.class, () -> DrawingMeasurementRequest.submission(body));
        var report = assertThrows(ResponseStatusException.class, () -> DrawingReportRequest.create(request));
        var upload = assertThrows(ResponseStatusException.class, () -> archive(request));
        assertEquals(HttpStatus.BAD_REQUEST, save.getStatusCode());
        assertEquals(save.getReason(), report.getReason());
        assertEquals(save.getReason(), upload.getReason());
    }

    @Test
    void requiresMatchingNativeSizeAndHandle()
    {
        var valid = draft(LEFT).withObject("/points/6/design");
        for (var invalid : List.of(valid.deepCopy().put("unit", "°"), valid.deepCopy().put("name", "倒角角度"),
            valid.deepCopy().put("nominal", 0).put("cadValue", 0), valid.deepCopy().put("nominal", 2.0001).put("cadValue", 2.0001),
            valid.deepCopy().putNull("cadValue").putNull("handle"), valid.deepCopy().put("cadValue", 2.01),
            valid.deepCopy().put("handle", "0000"), valid.deepCopy().put("handle", "ZZ")))
        {
            var request = draft(LEFT);
            request.withObject("/points/6").set("design", invalid);
            rejectPoint(request, 6);
        }
    }

    @Test
    void requiresTextOnlyFortyFiveDegreeNote()
    {
        var valid = draft(LEFT).withObject("/points/7/design");
        for (var invalid : List.of(valid.deepCopy().put("nominal", 30), valid.deepCopy().put("unit", "mm"),
            valid.deepCopy().put("dimensionId", LEFT + "-angleDegrees-dimension"), valid.deepCopy().put("handle", "B1"),
            valid.deepCopy().put("cadValue", 45), valid.deepCopy().put("cadValue", 45).put("handle", "B1")))
        {
            var request = draft(LEFT);
            request.withObject("/points/7").set("design", invalid);
            rejectPoint(request, 7);
        }
    }

    @Test
    void rejectsMismatchedDrawingFeatureAndPosition()
    {
        var valid = draft(LEFT).withObject("/points/6/design");
        for (var invalid : List.of(valid.deepCopy().put("part", "flange"), valid.deepCopy().put("drawingId", JOB),
            valid.deepCopy().put("featureId", RIGHT), valid.deepCopy().put("dimensionId", RIGHT + "-size-dimension")))
        {
            var request = draft(LEFT);
            request.withObject("/points/6").set("design", invalid);
            rejectPoint(request, 6);
        }
        var request = draft(LEFT);
        request.withObject("/points/6").put("positionId", DRAWING + "/" + LEFT + "/size/" + RIGHT);
        rejectPoint(request, 6);
        rejectPoint(draft("stem-detail-501-chamfer"), 6);
    }

    private void conflict(ObjectNode request)
    {
        var report = DrawingReportRequest.create(request);
        var error = assertThrows(ResponseStatusException.class, () -> DrawingReportSnapshot.verifyPatterns(report.points()));
        assertEquals(HttpStatus.CONFLICT, error.getStatusCode());
        assertEquals(HttpStatus.CONFLICT, assertThrows(ResponseStatusException.class, () -> archive(request)).getStatusCode());
    }

    @Test
    void checksBothParametersPerEndAndAllowsRemovalOnRevision()
    {
        var missingSize = draft(LEFT, RIGHT);
        missingSize.withArray("points").remove(8);
        conflict(missingSize);
        var missingAngle = draft(LEFT);
        missingAngle.withArray("points").remove(7);
        conflict(missingAngle);
        var removed = draft();
        for (JsonNode point : removed.get("points"))
            ((ObjectNode) point.get("design")).put("ruleVersion", "stem-profile/1");
        assertEquals(6, archive(removed).designs().size());
    }

    @Test
    void checksEndAndCutAgainstItsOwnSegment()
    {
        conflict(draft("stem-detail-2-chamfer"));
        var tooShort = draft(RIGHT);
        tooShort.withObject("/points/4/design").put("nominal", 2).put("cadValue", 2);
        conflict(tooShort);
        var tooNarrow = draft(LEFT);
        tooNarrow.withObject("/points/1/design").put("nominal", 4).put("cadValue", 4);
        conflict(tooNarrow);
        var compound = draft(LEFT);
        point(compound.withArray("points"), "stem-detail-1-square", "side", "方头对边", 6);
        conflict(compound);
    }

    @Test
    void keepsCenterHoleChecksOnTheOtherEndAndRejectsSharedHandles()
    {
        var request = draft(LEFT);
        var points = request.withArray("points");
        String hole = "stem-detail-3-centerHole";
        point(points, hole, "diameter", "中心孔小径", 2);
        point(points, hole, "outerDiameter", "保护锥大径", 8);
        point(points, hole, "seatDiameter", "工作锥大径", 6);
        point(points, hole, "depth", "端面至圆柱末端深度", 7);
        point(points, hole, "tipDepth", "钻尖深度", 1);
        request.withObject("/points/6/design").put("nominal", 2.001).put("cadValue", Math.nextUp(2.001));
        assertEquals(13, archive(request).designs().size());
        var centerOnly = request.deepCopy();
        centerOnly.withArray("points").remove(7);
        centerOnly.withArray("points").remove(6);
        assertEquals(11, archive(centerOnly).designs().size());
        var reused = request.deepCopy();
        reused.withObject("/points/6/design").put("handle", "00A9");
        var report = DrawingReportRequest.create(reused);
        assertThrows(ResponseStatusException.class, () -> DrawingReportSnapshot.verifyPatterns(report.points()));
        assertThrows(ResponseStatusException.class, () -> archive(reused));
        var crossed = request.deepCopy();
        crossed.withObject("/points/9/design").put("nominal", 16).put("cadValue", 16);
        conflict(crossed);
        points.remove(12);
        conflict(request);
    }
}
