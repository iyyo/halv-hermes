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

/**
 * 锥销孔两端逐孔实测与报告校验。
 * @author wwj
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class DrawingTaperPinReportTest extends DrawingReportHttpFixture
{
    private static final String REPORTS = "/cad/desktop/reports";
    private static final String MEASUREMENTS = "/cad/desktop/measurements";
    private static final String DATUM = DRAWING + "/holeDiameter";
    private static final String OTHER = DRAWING + "/taperPin.otherDiameter";
    private static final List<String> HOLES = List.of("hole-0-of-1", "hole-1-of-2");

    private ObjectNode target(String mode)
    {
        return json.createObjectNode().put("jobId", job).put("operation", "铰孔").put("mode", mode);
    }

    private ObjectNode prepare(String mode, boolean smallDatum) throws Exception
    {
        var layout = target(mode).put("revision", 0).put("requestId", UUID.randomUUID().toString());
        var rows = layout.putArray("rows");
        var request = target(mode).put("revision", 1).put("requestId", UUID.randomUUID().toString())
            .put("batch", "B1").put("piece", "01");
        var points = request.putArray("points");
        boolean split = "hole".equals(mode);
        for (String item : List.of(DATUM, OTHER))
        {
            boolean datum = item.equals(DATUM);
            double nominal = datum ? 3 : 3 + (smallDatum ? 16.0 : -16.0) / 30;
            String name = datum == smallDatum ? "锥销孔小端直径" : "锥销孔大端直径";
            for (int index = 0; index < HOLES.size(); index++)
            {
                String instance = HOLES.get(index);
                String key = json.writeValueAsString(new String[] { item, split ? instance : null });
                if (split || index == 0)
                {
                    int number = rows.size() + 1;
                    var row = rows.addObject().put("key", key).put("number", number).put("signature", "pin-" + number)
                        .put("retired", false).put("locked", true);
                    row.putArray("center").add(20 * number).add(150);
                }
                var point = points.addObject().put("key", key).put("number", rows.size()).put("signature", "pin-" + rows.size())
                    .put("change", "initial").put("itemId", item).put("positionId", item + "/" + instance);
                point.putObject("design").put("drawingId", DRAWING).put("part", "flange").put("ruleVersion", "flange-section/1")
                    .put("featureId", "holes").put("dimensionId", datum ? "hole-dimension" : "taper-other-dimension")
                    .put("name", name).put("positionLabel", "锥销孔 " + (index + 1)).put("statement", name + " 锥度1:30 规格按图")
                    .put("unit", "mm").put("nominal", nominal).putNull("lowerLimit").putNull("upperLimit")
                    .put("cadValue", datum ? nominal : Math.nextUp(nominal)).put("handle", datum ? "A1" : "A2");
            }
        }
        post("/cad/desktop/balloons", layout, 200);
        return request;
    }

    private ObjectNode measurement(JsonNode point, String value)
    {
        var body = json.createObjectNode().put("jobId", job).put("requestId", UUID.randomUUID().toString()).putNull("previousId");
        body.set("itemId", point.get("itemId")).set("positionId", point.get("positionId")).set("design", point.get("design"));
        body.putObject("scope").put("operation", "铰孔").put("batch", "B1").put("piece", "01");
        body.putObject("input").put("instrument", "内径量仪").put("gaugeId", "N01").putNull("validUntil")
            .putNull("environment").putObject("reading").put("kind", "NUMBER").put("value", value);
        return body;
    }

    @Test
    void exportsFractionalDiametersAndKeepsMeasurementsOnTheirOwnEnds() throws Exception
    {
        var request = prepare("group", true);
        var points = request.get("points");
        post(MEASUREMENTS, measurement(points.get(1), "+3.000"), 200);
        post(MEASUREMENTS, measurement(points.get(3), "3.533333333333"), 200);
        var meta = post(REPORTS, request, 200);
        assertEquals(2, meta.get("measuredCount").asInt());
        var result = post(REPORTS + "/read", target("group").set("id", meta.get("id")), 200);
        var bytes = Base64.getDecoder().decode(result.get("xlsx").stringValue());
        try (var workbook = new XSSFWorkbook(new ByteArrayInputStream(bytes)))
        {
            var sheet = workbook.getSheet("检验作业表");
            var columns = new HashMap<String, Integer>();
            sheet.getRow(4).forEach(cell -> columns.put(cell.getStringCellValue(), cell.getColumnIndex()));
            var readings = List.of("", "+3.000", "", "3.533333333333");
            for (int index = 0; index < 4; index++)
            {
                var row = sheet.getRow(5 + index);
                var point = points.get(index);
                var design = point.get("design");
                assertEquals(point.get("positionId").stringValue(), row.getCell(columns.get("测点 ID")).getStringCellValue());
                assertEquals(design.get("dimensionId").stringValue(), row.getCell(columns.get("尺寸 ID")).getStringCellValue());
                assertEquals(readings.get(index), row.getCell(columns.get("实测读数")).getStringCellValue());
                if (index >= 2) assertEquals(design.get("cadValue").asDouble(),
                    Double.parseDouble(row.getCell(columns.get("CAD 回读")).getStringCellValue()));
            }
        }
    }

    @Test
    void acceptsLargeDatumAndRejectsCrossedBalloonKeys() throws Exception
    {
        var request = prepare("hole", false);
        var crossed = request.deepCopy();
        crossed.withObject("/points/2").put("positionId", OTHER + "/" + HOLES.get(1));
        crossed.withObject("/points/3").put("positionId", OTHER + "/" + HOLES.get(0));
        post(REPORTS, crossed, 409);
        assertEquals(4, post(REPORTS, request, 200).get("pointCount").asInt());
    }

    @Test
    void rejectsMissingOrMismatchedEndsEvenWithCompleteGroupBalloons() throws Exception
    {
        var request = prepare("group", true);
        for (int index : List.of(0, 2))
        {
            var incomplete = request.deepCopy();
            incomplete.withArray("points").remove(index);
            post(REPORTS, incomplete, 409);
        }
        var unrelated = request.deepCopy();
        unrelated.withObject("/points/3").put("positionId", OTHER + "/hole-1-of-4");
        post(REPORTS, unrelated, 409);
        var reused = request.deepCopy();
        for (int index : List.of(2, 3)) reused.withObject("/points/" + index + "/design").put("handle", "a1");
        post(REPORTS, reused, 409);
        for (int index : List.of(2, 3)) request.withObject("/points/" + index + "/design").put("nominal", 3).put("cadValue", 3);
        post(REPORTS, request, 409);
    }

    @Test
    void validatesBothEndIdentitiesAndReadbacksAtBothEntries() throws Exception
    {
        var request = prepare("group", true);
        for (int index : List.of(0, 2))
        {
            var point = request.withObject("/points/" + index);
            String item = point.get("itemId").stringValue();
            for (String instance : List.of("group", "hole-2-of-4", "hole-4-of-4", "hole-0-of-2"))
            {
                var bad = request.deepCopy();
                var wrong = bad.withObject("/points/" + index).put("positionId", item + "/" + instance);
                post(MEASUREMENTS, measurement(wrong, "3"), 400);
                post(REPORTS, bad, 400);
            }
            var design = point.withObject("design");
            for (var wrong : List.of(design.deepCopy().put("dimensionId", index == 0 ? "taper-other-dimension" : "hole-dimension"),
                    design.deepCopy().put("featureId", "body"), design.deepCopy().put("unit", "°"), design.deepCopy().put("part", "stem"),
                    design.deepCopy().putNull("handle"), design.deepCopy().putNull("cadValue"), design.deepCopy().put("cadValue", 4),
                    design.deepCopy().put("nominal", 0).put("cadValue", 0)))
            {
                var bad = request.deepCopy();
                var changed = bad.withObject("/points/" + index).set("design", wrong);
                post(MEASUREMENTS, measurement(changed, "3"), 400);
                post(REPORTS, bad, 400);
            }
        }
    }
}
