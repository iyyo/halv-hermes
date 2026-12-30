package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.UUID;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.assertEquals;

/** @author wwj */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class DrawingCountersinkReportTest extends DrawingReportHttpFixture
{
    private static final String REPORTS = "/cad/desktop/reports";
    private static final String MEASUREMENTS = "/cad/desktop/measurements";
    private static final List<String> HOLES = List.of("hole-0-of-1", "hole-1-of-2");

    private ObjectNode target(String mode)
    {
        return json.createObjectNode().put("jobId", job).put("operation", "锪孔").put("mode", mode);
    }

    private ObjectNode saveLayoutAndPrepareReport(String mode) throws Exception
    {
        var layout = target(mode).put("revision", 0).put("requestId", UUID.randomUUID().toString());
        var rows = layout.putArray("rows");
        var report = target(mode).put("revision", 1).put("batch", "B1").put("piece", "01")
            .put("requestId", UUID.randomUUID().toString());
        var points = report.putArray("points");
        boolean split = "hole".equals(mode);
        int number = 7;
        for (String parameter : List.of("diameter", "angleDegrees"))
        {
            boolean angle = "angleDegrees".equals(parameter);
            String item = DRAWING + "/countersink." + parameter;
            for (int i = 0; i < HOLES.size(); i++)
            {
                String hole = HOLES.get(i);
                String key = json.writeValueAsString(new String[] { item, split ? hole : null });
                if (split || i == 0)
                {
                    number++;
                    var row = rows.addObject().put("number", number).put("key", key).put("signature", "sink-" + number)
                        .put("locked", true).put("retired", false);
                    row.putArray("center").add(20 * number).add(155);
                }
                var point = points.addObject().put("key", key).put("number", number).put("signature", "sink-" + number)
                    .put("change", "initial").put("itemId", item).put("positionId", item + "/countersink-" + hole);
                var design = point.putObject("design").put("drawingId", DRAWING).put("part", "flange")
                    .put("ruleVersion", "flange-section/1").put("featureId", "countersinks")
                    .put("positionLabel", "沉孔 " + (i + 1)).putNull("lowerLimit").putNull("upperLimit");
                if (angle)
                    design.put("dimensionId", "countersink-angle-dimension").put("name", "锥形沉孔全角")
                        .put("statement", "全角 90°").put("unit", "°").put("nominal", 90).putNull("cadValue").putNull("handle");
                else
                    design.put("dimensionId", "countersink-diameter-dimension").put("name", "锥形沉孔大径")
                        .put("statement", "大径 Ø24 mm").put("unit", "mm").put("nominal", 24).put("cadValue", 24).put("handle", "91");
            }
        }
        post("/cad/desktop/balloons", layout, 200);
        return report;
    }

    private ObjectNode measurement(JsonNode point)
    {
        var body = json.createObjectNode().put("jobId", job).put("requestId", UUID.randomUUID().toString())
            .putNull("previousId");
        body.set("itemId", point.get("itemId")).set("positionId", point.get("positionId")).set("design", point.get("design"));
        body.putObject("scope").put("operation", "锪孔").put("batch", "B1").put("piece", "01");
        body.putObject("input").put("instrument", "角度尺").put("gaugeId", "A01").putNull("validUntil")
            .putNull("environment").putObject("reading").put("kind", "NUMBER").put("value", "89.950");
        return body;
    }

    @Test
    void acceptsOnlyTheAngleButStillMatchesEachHoleToItsBalloon() throws Exception
    {
        var report = saveLayoutAndPrepareReport("hole");
        var points = report.get("points");
        archiveInspection(points);
        var plan = saveScope(target("hole"), DRAWING + "/countersink.angleDegrees");
        report.set("revision", plan.get("revision"));
        report.putArray("points").add(points.get(2)).add(points.get(3));
        var crossed = report.deepCopy();
        for (var field : List.of("key", "number", "signature"))
        {
            crossed.withObject("/points/0").set(field, points.get(3).get(field));
            crossed.withObject("/points/1").set(field, points.get(2).get(field));
        }
        post(REPORTS, crossed, 409);
        var meta = post(REPORTS, report, 200);
        assertEquals(2, meta.get("pointCount").asInt());
        var frozen = post(REPORTS + "/read", target("hole").set("id", meta.get("id")), 200);
        assertEquals(plan, frozen.get("plan"));
    }

    @Test
    void archivesAngleReadingOnTheCorrectHoleAndExportsBothUnits() throws Exception
    {
        verifyAngleReport(false);
    }

    @Test
    void exportsNativeAngleAndHandleWithoutFloatingPointNoise() throws Exception
    {
        verifyAngleReport(true);
    }

    private void verifyAngleReport(boolean nativeAngle) throws Exception
    {
        var request = saveLayoutAndPrepareReport("hole");
        if (nativeAngle)
        {
            for (int index : List.of(2, 3))
                request.withObject("/points/" + index + "/design").put("cadValue", 89.99999999999994).put("handle", "DE");
        }
        var points = request.path("points");
        var reading = post(MEASUREMENTS, measurement(points.get(3)), 200);
        var meta = post(REPORTS, request, 200);
        assertEquals(1, meta.path("measuredCount").asInt());
        var result = post(REPORTS + "/read", target("hole").set("id", meta.get("id")), 200);
        var bytes = Base64.getDecoder().decode(result.path("xlsx").stringValue());
        try (var workbook = new XSSFWorkbook(new ByteArrayInputStream(bytes)))
        {
            var sheet = workbook.getSheet("检验作业表");
            var columns = new HashMap<String, Integer>();
            sheet.getRow(4).forEach(cell -> columns.put(cell.getStringCellValue(), cell.getColumnIndex()));
            assertEquals(8, sheet.getLastRowNum());
            for (int i = 0; i < points.size(); i++)
            {
                var row = sheet.getRow(5 + i);
                var point = points.get(i);
                assertEquals(List.of("08", "09", "10", "11").get(i), row.getCell(columns.get("显示号")).getStringCellValue());
                assertEquals(i < 2 ? "mm" : "°", row.getCell(columns.get("单位")).getStringCellValue());
                if (i >= 2)
                {
                    assertEquals(nativeAngle ? "90" : "", row.getCell(columns.get("CAD 回读")).getStringCellValue());
                    assertEquals(nativeAngle ? "DE" : "", row.getCell(columns.get("图元句柄")).getStringCellValue());
                }
                assertEquals("countersinks", row.getCell(columns.get("特征 ID")).getStringCellValue());
                assertEquals(point.get("key").stringValue(), row.getCell(columns.get("气泡键")).getStringCellValue());
                assertEquals(point.get("positionId").stringValue(), row.getCell(columns.get("测点 ID")).getStringCellValue());
                assertEquals(i == 3 ? "89.950" : "", row.getCell(columns.get("实测读数")).getStringCellValue());
                assertEquals(i == 3 ? reading.get("id").stringValue() : "", row.getCell(columns.get("实测记录 ID")).getStringCellValue());
            }
        }
    }

    @Test
    void rejectsRadianAndIncompleteNativeAngleReadings() throws Exception
    {
        var request = saveLayoutAndPrepareReport("hole");
        var body = measurement(request.path("points").get(2));
        var design = body.withObject("design");
        design.put("handle", "DE");
        post(MEASUREMENTS, body, 400);
        design.put("cadValue", Math.PI / 2);
        post(MEASUREMENTS, body, 400);
        design.put("cadValue", 90).putNull("handle");
        post(MEASUREMENTS, body, 400);
        design.put("handle", "00");
        post(MEASUREMENTS, body, 400);
    }

    @Test
    void keepsOneBalloonPerCharacteristicAndAllMeasurementPointsInGroupMode() throws Exception
    {
        var meta = post(REPORTS, saveLayoutAndPrepareReport("group"), 200);
        assertEquals(4, meta.path("pointCount").asInt());
        var result = post(REPORTS + "/read", target("group").set("id", meta.get("id")), 200);
        assertEquals(2, result.path("plan").path("rows").size());
    }

    @Test
    void rejectsCrossedHolesWrongRecessAndIncorrectUnits() throws Exception
    {
        var request = saveLayoutAndPrepareReport("hole");
        String item = request.withObject("/points/0").get("itemId").stringValue();
        var crossed = request.deepCopy();
        crossed.withObject("/points/0").put("positionId", item + "/countersink-" + HOLES.get(1));
        crossed.withObject("/points/1").put("positionId", item + "/countersink-" + HOLES.get(0));
        post(REPORTS, crossed, 409);
        for (String instance : List.of("counterbore-" + HOLES.get(0), HOLES.get(0)))
        {
            var wrong = request.deepCopy();
            wrong.withObject("/points/0").put("positionId", item + "/" + instance);
            post(REPORTS, wrong, 409);
        }
        var wrongDiameter = request.deepCopy();
        wrongDiameter.withObject("/points/0/design").put("unit", "°");
        post(REPORTS, wrongDiameter, 400);
        var wrongFeature = request.deepCopy();
        wrongFeature.withObject("/points/0/design").put("featureId", "counterbores");
        post(REPORTS, wrongFeature, 400);
        var angle = measurement(request.path("points").get(2));
        var design = angle.withObject("design");
        design.put("unit", "mm");
        post(MEASUREMENTS, angle, 400);
        design.put("unit", "°");
        for (int nominal : List.of(0, 180))
        {
            design.put("nominal", nominal);
            post(MEASUREMENTS, angle, 400);
        }
    }
}
