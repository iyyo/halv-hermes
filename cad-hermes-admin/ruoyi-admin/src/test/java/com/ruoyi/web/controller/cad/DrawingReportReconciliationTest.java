package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.HashSet;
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
import static org.junit.jupiter.api.Assertions.assertTrue;

/** @author wwj */
class DrawingReportReconciliationTest
{
    private static final String DRAWING = "9e598f61-8956-4733-803e-9518fe03b5a8";
    private static final String SQUARE = "stem-detail-1-square";
    private final JsonMapper json = new JsonMapper();

    private ObjectNode request(String mode)
    {
        var body = json.createObjectNode().put("jobId", UUID.randomUUID().toString()).put("operation", "终检")
            .put("mode", mode).put("batch", "B1").put("piece", "01").put("revision", 3)
            .put("requestId", UUID.randomUUID().toString());
        body.putArray("points");
        return body;
    }

    private void point(ObjectNode body, String path, String feature, String dimension, String instance, int number)
    {
        boolean stem = feature.startsWith("stem-") || feature.startsWith("segment-");
        boolean angle = path.endsWith("angleDegrees");
        String item = DRAWING + "/" + path;
        String hole = "hole".equals(body.get("mode").stringValue()) ? instance.replace("countersink-", "") : null;
        String key = json.writeValueAsString(new String[] { item, hole });
        var point = body.withArray("points").addObject().put("itemId", item).put("positionId", item + "/" + instance)
            .put("key", key).put("number", number).put("signature", "sig-" + number).put("change", "initial");
        point.putObject("design").put("drawingId", DRAWING).put("part", stem ? "stem" : "flange")
            .put("ruleVersion", stem ? "stem-machining/1" : "flange-section/1").put("featureId", feature)
            .put("dimensionId", dimension).put("name", path).put("positionLabel", instance).put("statement", path)
            .put("unit", angle ? "°" : "mm").put("nominal", angle ? 90 : 14)
            .putNull("cadValue").putNull("handle").putNull("lowerLimit").putNull("upperLimit");
    }

    private ObjectNode sinks(String mode)
    {
        var body = request(mode);
        int offset = "group".equals(mode) ? 0 : 1;
        point(body, "countersink.diameter", "countersinks", "countersink-diameter-dimension", "countersink-hole-0-of-1", 1);
        point(body, "countersink.diameter", "countersinks", "countersink-diameter-dimension", "countersink-hole-1-of-2", 1 + offset);
        point(body, "countersink.angleDegrees", "countersinks", "countersink-angle-dimension", "countersink-hole-0-of-1", 3);
        point(body, "countersink.angleDegrees", "countersinks", "countersink-angle-dimension", "countersink-hole-1-of-2", 3 + offset);
        return body;
    }

    private ArrayNode plan(ObjectNode body)
    {
        var rows = json.createArrayNode();
        var keys = new HashSet<String>();
        for (JsonNode point : body.get("points"))
        {
            if (!keys.add(point.get("key").stringValue())) continue;
            var row = rows.addObject().put("locked", false).put("retired", false);
            for (String field : List.of("key", "signature", "number")) row.set(field, point.get(field));
            row.putArray("center").add(15 * rows.size()).add(30);
        }
        return rows;
    }

    private void conflict(ArrayNode plan, ObjectNode body)
    {
        var report = DrawingReportRequest.create(body);
        var error = assertThrows(ResponseStatusException.class, () -> DrawingReportSnapshot.verifyPlan(json, plan, report));
        assertEquals(HttpStatus.CONFLICT, error.getStatusCode());
    }

    @Test
    void reconcilesEveryExportedPointAndBalloonInGroupAndHoleModes() throws IOException
    {
        for (String mode : List.of("group", "hole"))
        {
            var body = sinks(mode);
            var report = DrawingReportRequest.create(body);
            var rows = plan(body);
            assertEquals("group".equals(mode) ? 2 : 4, rows.size());
            DrawingReportSnapshot.verifyPlan(json, rows, report);
            byte[] bytes = DrawingReportWorkbook.write(body, report.points(), Map.of());
            try (var book = new XSSFWorkbook(new ByteArrayInputStream(bytes)))
            {
                var sheet = book.getSheetAt(0);
                var positions = new HashSet<String>();
                var numbers = new HashSet<Integer>();
                assertEquals(8, sheet.getLastRowNum());
                for (int i = 0; i < 4; i++)
                {
                    var row = sheet.getRow(5 + i);
                    var point = body.get("points").get(i);
                    assertEquals(point.get("itemId").stringValue(), row.getCell(13).getStringCellValue());
                    assertEquals(point.get("positionId").stringValue(), row.getCell(14).getStringCellValue());
                    assertTrue(positions.add(row.getCell(14).getStringCellValue()));
                    assertEquals(i < 2 ? "mm" : "°", row.getCell(4).getStringCellValue());
                    int number = Integer.parseInt(row.getCell(0).getStringCellValue());
                    numbers.add(number);
                    var mark = rows.valueStream().filter(r -> r.get("number").intValue() == number).findFirst().orElseThrow();
                    assertEquals(mark.get("key").stringValue(), row.getCell(29).getStringCellValue());
                    assertEquals(mark.get("signature").stringValue(), row.getCell(30).getStringCellValue());
                }
                assertEquals(rows.size(), numbers.size());
            }
        }
    }

    @Test
    void rejectsMissingOrCrossedRecessPositionsEvenWithAllGroupBalloons()
    {
        var body = sinks("group");
        var saved = plan(body);
        var incomplete = body.deepCopy();
        incomplete.withArray("points").remove(3);
        conflict(saved, incomplete);
        body.withObject("/points/3").put("positionId", DRAWING + "/countersink.angleDegrees/countersink-hole-1-of-3");
        conflict(saved, body);
        var crossed = sinks("hole");
        var original = plan(crossed);
        var first = crossed.withObject("/points/0");
        var second = crossed.withObject("/points/1");
        var position = first.get("positionId");
        first.set("positionId", second.get("positionId"));
        second.set("positionId", position);
        conflict(original, crossed);
    }

    @Test
    void matchesFirstCounterboreGroupToThroughHolesEvenIfBothRecessBalloonsArePresent()
    {
        var body = request("group");
        for (String hole : List.of("hole-0-of-1", "hole-1-of-2"))
        {
            point(body, "holeDiameter", "holes", "hole-dimension", hole, 1);
            point(body, "counterbore.diameter", "counterbores", "counterbore-diameter-dimension",
                "counterbore-" + hole, 2);
            point(body, "counterbore.depth", "counterbores", "counterbore-depth-dimension", "counterbore-" + hole, 3);
        }
        var saved = plan(body);
        DrawingReportSnapshot.verifyPlan(json, saved, DrawingReportRequest.create(body));
        body.withArray("points").remove(5);
        conflict(saved, body);
        body.withArray("points").remove(4);
        conflict(saved, body);
    }

    @Test
    void rejectsDuplicateReservedAndOrphanBalloonsAndDuplicatePoints()
    {
        var body = sinks("group");
        var saved = plan(body);
        var extra = (ObjectNode) saved.get(0).deepCopy();
        conflict(saved.deepCopy().add(extra.deepCopy().put("number", 5)), body);
        conflict(saved.deepCopy().add(extra.deepCopy().put("key", "retired").put("retired", true)), body);
        conflict(saved.deepCopy().add(extra.put("key", "orphan").put("number", 5)), body);
        extra.put("retired", true);
        DrawingReportSnapshot.verifyPlan(json, saved.deepCopy().add(extra), DrawingReportRequest.create(body));
        ((ObjectNode) saved.get(0)).put("retired", true);
        conflict(saved, body);
        body.withArray("points").add(body.at("/points/0").deepCopy());
        assertEquals(HttpStatus.BAD_REQUEST, assertThrows(ResponseStatusException.class,
            () -> DrawingReportRequest.create(body)).getStatusCode());
    }

    @Test
    void retainsLegacySquareOrBothDirectionsAndRejectsExtraStemPositions()
    {
        var body = request("group");
        point(body, SQUARE + "/side", SQUARE, SQUARE + "-side-dimension", SQUARE, 1);
        var saved = plan(body);
        DrawingReportSnapshot.verifyPlan(json, saved, DrawingReportRequest.create(body));
        body.withObject("/points/0").put("positionId", DRAWING + "/" + SQUARE + "/side/" + SQUARE + "/0");
        conflict(saved, body);
        point(body, SQUARE + "/side", SQUARE, SQUARE + "-side-dimension", SQUARE + "/90", 1);
        DrawingReportSnapshot.verifyPlan(json, saved, DrawingReportRequest.create(body));
        var mixed = body.deepCopy();
        point(mixed, SQUARE + "/side", SQUARE, SQUARE + "-side-dimension", SQUARE, 1);
        conflict(saved, mixed);
        point(body, "segment-2-diameter", "segment-2", "segment-2-diameter", "segment-2", 2);
        var layout = plan(body);
        DrawingReportSnapshot.verifyPlan(json, layout, DrawingReportRequest.create(body));
        var reused = body.deepCopy();
        reused.withObject("/points/2/design").put("dimensionId", SQUARE + "-side-dimension");
        conflict(layout, reused);
        point(body, "segment-2-diameter", "segment-2", "segment-2-diameter", "segment-2/90", 2);
        conflict(layout, body);
    }
}
