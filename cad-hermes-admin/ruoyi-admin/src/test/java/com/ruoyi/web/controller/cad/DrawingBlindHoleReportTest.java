package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.assertEquals;

/** @author wwj */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class DrawingBlindHoleReportTest extends DrawingReportHttpFixture
{
    private static final String REPORTS = "/cad/desktop/reports";
    private static final String MEASUREMENTS = "/cad/desktop/measurements";
    private static final List<String> HOLES = List.of("hole-0-of-1", "hole-1-of-4", "hole-1-of-2", "hole-3-of-4");

    private record Feature(String parameter, String dimension, String name, String statement,
                           double nominal, double cadValue, String handle, String change) {}

    private ObjectNode target(String mode)
    {
        return json.createObjectNode().put("jobId", job).put("operation", "钻孔").put("mode", mode);
    }

    private ObjectNode prepare(String mode, boolean flat) throws Exception
    {
        var layout = target(mode).put("revision", 0).put("requestId", UUID.randomUUID().toString());
        var rows = layout.putArray("rows");
        var request = target(mode).put("revision", 1).put("requestId", UUID.randomUUID().toString())
            .put("batch", "B1").put("piece", "01");
        var points = request.putArray("points");
        var diameter = new Feature("holeDiameter", "hole-dimension", "盲孔直径", "4×正面盲孔 Ø8 mm", 8, 8, "A1", "recheck");
        var depth = new Feature("blindHole.depth", "blind-depth-dimension", "盲孔圆柱深",
            "盲孔圆柱深 8.125 mm，自基体正面起算" + (flat ? "，平底" : "，不含钻尖"), 8.125, 8.125, "A2", "new");
        var tip = new Feature("blindHole.tipDepth", "blind-tip-depth-dimension", "盲孔钻尖深",
            "正面盲孔钻尖深 2.1 mm，自圆柱段底部起算", 2.1, 2.0999999999999943, "A3", "new");
        boolean split = "hole".equals(mode);
        int number = 0;
        for (Feature feature : flat ? List.of(diameter, depth) : List.of(diameter, depth, tip))
        {
            String item = DRAWING + "/" + feature.parameter();
            for (int i = 0; i < HOLES.size(); i++)
            {
                String hole = HOLES.get(i);
                String key = json.writeValueAsString(new String[] { item, split ? hole : null });
                if (split || i == 0)
                {
                    number++;
                    var row = rows.addObject().put("key", key).put("number", number).put("signature", "blind-" + number)
                        .put("retired", false).put("locked", true);
                    row.putArray("center").add(20 * number).add(155);
                }
                var point = points.addObject().put("key", key).put("number", number).put("signature", "blind-" + number)
                    .put("change", feature.change()).put("itemId", item).put("positionId", item + "/" + hole);
                point.putObject("design").put("drawingId", DRAWING).put("part", "flange").put("ruleVersion", "flange-section/1")
                    .put("featureId", "holes").put("dimensionId", feature.dimension()).put("name", feature.name())
                    .put("positionLabel", "盲孔 " + (i + 1)).put("statement", feature.statement()).put("unit", "mm")
                    .put("nominal", feature.nominal()).putNull("lowerLimit").putNull("upperLimit")
                    .put("cadValue", feature.cadValue()).put("handle", feature.handle());
            }
        }
        post("/cad/desktop/balloons", layout, 200);
        return request;
    }

    private ObjectNode measurement(JsonNode point, String value)
    {
        var body = json.createObjectNode().put("jobId", job).put("requestId", UUID.randomUUID().toString()).putNull("previousId");
        body.set("itemId", point.get("itemId")).set("positionId", point.get("positionId")).set("design", point.get("design"));
        body.putObject("scope").put("operation", "钻孔").put("batch", "B1").put("piece", "01");
        body.putObject("input").put("instrument", "深度规").put("gaugeId", "D01").putNull("validUntil")
            .putNull("environment").putObject("reading").put("kind", "NUMBER").put("value", value);
        return body;
    }

    @Test
    void exportsOneRowPerHoleAndKeepsDepthAndTipReadingsOnTheirOwnHoles() throws Exception
    {
        var request = prepare("group", false);
        var points = request.get("points");
        var depth = post(MEASUREMENTS, measurement(points.get(5), "+8.124900"), 200);
        var tip = post(MEASUREMENTS, measurement(points.get(10), "2.100000000000"), 200);
        var readings = Map.of(5, "+8.124900", 10, "2.100000000000");
        var records = Map.of(5, depth.get("id").stringValue(), 10, tip.get("id").stringValue());
        var meta = post(REPORTS, request, 200);
        assertEquals(12, meta.get("pointCount").asInt());
        assertEquals(2, meta.get("measuredCount").asInt());
        var result = post(REPORTS + "/read", target("group").set("id", meta.get("id")), 200);
        assertEquals(3, result.get("plan").get("rows").size());
        var bytes = Base64.getDecoder().decode(result.get("xlsx").stringValue());
        try (var workbook = new XSSFWorkbook(new ByteArrayInputStream(bytes)))
        {
            var sheet = workbook.getSheet("检验作业表");
            assertEquals(16, sheet.getLastRowNum());
            var columns = new HashMap<String, Integer>();
            sheet.getRow(4).forEach(cell -> columns.put(cell.getStringCellValue(), cell.getColumnIndex()));
            for (int i = 0; i < points.size(); i++)
            {
                var row = sheet.getRow(5 + i);
                var point = points.get(i);
                var design = point.get("design");
                assertEquals("0" + (i / 4 + 1), row.getCell(columns.get("显示号")).getStringCellValue());
                assertEquals(i < 4 ? "待复验" : "新增", row.getCell(columns.get("变更")).getStringCellValue());
                assertEquals("盲孔 " + (i % 4 + 1), row.getCell(columns.get("测点")).getStringCellValue());
                assertEquals("mm", row.getCell(columns.get("单位")).getStringCellValue());
                assertEquals(design.get("statement").stringValue(), row.getCell(columns.get("图纸要求")).getStringCellValue());
                assertEquals(design.get("dimensionId").stringValue(), row.getCell(columns.get("尺寸 ID")).getStringCellValue());
                assertEquals(design.get("handle").stringValue(), row.getCell(columns.get("图元句柄")).getStringCellValue());
                assertEquals(point.get("positionId").stringValue(), row.getCell(columns.get("测点 ID")).getStringCellValue());
                if (i >= 4) assertEquals(i < 8 ? "8.125" : "2.1", row.getCell(columns.get("CAD 回读")).getStringCellValue());
                assertEquals(readings.getOrDefault(i, ""), row.getCell(columns.get("实测读数")).getStringCellValue());
                assertEquals(records.getOrDefault(i, ""), row.getCell(columns.get("实测记录 ID")).getStringCellValue());
            }
        }
    }

    @Test
    void freezesOnlySelectedDepthsAndKeepsRetiredNumbersAcrossScopeChanges() throws Exception
    {
        var report = prepare("group", false);
        var points = report.get("points");
        archiveInspection(points);
        post(MEASUREMENTS, measurement(points.get(0), "8.001"), 200);
        post(MEASUREMENTS, measurement(points.get(5), "8.124"), 200);
        post(MEASUREMENTS, measurement(points.get(9), "2.100"), 200);

        var depth = DRAWING + "/blindHole.depth";
        var plan = saveScope(target("group"), depth);
        assertEquals(json.createArrayNode().add(depth), plan.get("itemIds"));
        report.set("revision", plan.get("revision"));
        var selected = report.putArray("points");
        for (int i = 4; i < 8; i++) selected.add(points.get(i));
        var meta = post(REPORTS, report, 200);
        assertEquals(4, meta.get("pointCount").asInt());
        assertEquals(1, meta.get("measuredCount").asInt());
        var query = target("group").set("id", meta.get("id"));
        var frozen = post(REPORTS + "/read", query, 200);
        assertEquals(plan, frozen.get("plan"));
        var bytes = Base64.getDecoder().decode(frozen.get("xlsx").stringValue());
        try (var workbook = new XSSFWorkbook(new ByteArrayInputStream(bytes)))
        {
            var sheet = workbook.getSheet("检验作业表");
            assertEquals(8, sheet.getLastRowNum());
            for (int i = 0; i < 4; i++)
            {
                var row = sheet.getRow(5 + i);
                assertEquals("02", row.getCell(0).getStringCellValue());
                assertEquals(depth, row.getCell(13).getStringCellValue());
                assertEquals(depth + "/" + HOLES.get(i), row.getCell(14).getStringCellValue());
                assertEquals(i == 1 ? "8.124" : "", row.getCell(9).getStringCellValue());
            }
            var changes = workbook.getSheet("改版清单");
            assertEquals(3, changes.getLastRowNum());
            assertEquals("停用", changes.getRow(1).getCell(1).getStringCellValue());
            assertEquals("新增", changes.getRow(2).getCell(1).getStringCellValue());
            assertEquals("停用", changes.getRow(3).getCell(1).getStringCellValue());
        }
        saveScope(target("group"), DRAWING + "/blindHole.tipDepth");
        assertEquals(meta, post(REPORTS, report, 200));
        assertEquals(frozen, post(REPORTS + "/read", query, 200));
    }

    @Test
    void rejectsMissingExtraSubstitutedOrForgedPointsAgainstTheSavedScope() throws Exception
    {
        var report = prepare("group", false);
        var points = report.get("points");
        var manifest = archiveInspection(points);
        var depth = DRAWING + "/blindHole.depth";
        var plan = saveScope(target("group"), depth);
        report.set("revision", plan.get("revision"));
        var selected = report.putArray("points");
        for (int i = 4; i < 8; i++) selected.add(points.get(i));
        post(REPORTS, report.deepCopy().set("itemIds", plan.get("itemIds")), 400);
        var missing = report.deepCopy();
        missing.withArray("points").remove(1);
        var extra = report.deepCopy();
        extra.withArray("points").add(points.get(0));
        var replaced = report.deepCopy();
        replaced.withArray("points").set(1, points.get(9));
        var forged = report.deepCopy();
        forged.withObject("/points/1/design").put("handle", "F0");
        var shifted = report.deepCopy();
        shifted.withObject("/points/1").put("positionId", depth + "/hole-1-of-3");
        for (var invalid : List.of(missing, extra, replaced, forged, shifted))
            assertEquals("INSPECTION_MISMATCH", postBody(REPORTS, invalid, 409).get("reason").stringValue());
        var duplicate = report.deepCopy();
        duplicate.withArray("points").set(1, selected.get(0));
        post(REPORTS, duplicate, 400);

        // 选中的圆柱深未变，但未选的孔径与钻尖不能错位。
        manifest.withArray("/items/0/positions").remove(1);
        jdbc.update("update cad_drawing_inspection_archive set manifest_json=? where job_id=?", manifest.toString(), job);
        post(REPORTS, report, 409);
        assertEquals(0, jdbc.queryForObject("select count(*) from cad_drawing_report where job_id=?", Integer.class, job));
    }

    @Test
    void requiresStoredSelectionEvenWhenTheRowsAndSubmittedPointsAgree() throws Exception
    {
        var report = prepare("group", false);
        var points = report.get("points");
        archiveInspection(points);
        var depth = DRAWING + "/blindHole.depth";
        var tip = DRAWING + "/blindHole.tipDepth";
        var plan = saveScope(target("group"), depth, tip);
        report.set("revision", plan.get("revision"));
        var selected = report.putArray("points");
        for (int i = 4; i < 12; i++) selected.add(points.get(i));
        var stored = json.createObjectNode().set("rows", plan.get("rows"));
        String update = "update cad_drawing_balloon set rows_json=? where job_id=? and revision=2";
        for (var ids : List.of(List.of(tip, depth), List.of(depth, depth), List.of(depth, tip, DRAWING + "/missing"),
            List.of(DRAWING + "/holeDiameter", tip), List.of()))
        {
            stored.set("itemIds", json.valueToTree(ids));
            assertEquals(1, jdbc.update(update, stored.toString(), job));
            assertEquals("INSPECTION_MISMATCH", postBody(REPORTS, report, 409).get("reason").stringValue());
        }
        stored.set("itemIds", plan.get("itemIds"));
        assertEquals(1, jdbc.update(update, stored.toString(), job));
        assertEquals(8, post(REPORTS, report, 200).get("pointCount").asInt());
    }

    @Test
    void flatBottomHasNoTipAndRejectsCrossedHoleKeys() throws Exception
    {
        var request = prepare("hole", true);
        var crossed = request.deepCopy();
        var first = crossed.withObject("/points/4");
        var second = crossed.withObject("/points/5");
        var position = first.get("positionId");
        first.set("positionId", second.get("positionId"));
        second.set("positionId", position);
        post(REPORTS, crossed, 409);
        var meta = post(REPORTS, request, 200);
        assertEquals(8, meta.get("pointCount").asInt());
        var result = post(REPORTS + "/read", target("hole").set("id", meta.get("id")), 200);
        assertEquals(8, result.get("plan").get("rows").size());
    }

    @Test
    void rejectsMissingOrUnrelatedHolesUnderSharedBalloons() throws Exception
    {
        var request = prepare("group", false);
        for (int index : List.of(1, 5, 9))
        {
            var incomplete = request.deepCopy();
            incomplete.withArray("points").remove(index);
            post(REPORTS, incomplete, 409);
        }
        var point = request.withObject("/points/5");
        point.put("positionId", point.get("itemId").stringValue() + "/hole-1-of-3");
        post(REPORTS, request, 409);
    }

    @Test
    void rejectsGroupPositionsSwappedDimensionsAndInvalidDesignDepthsAtBothEntries() throws Exception
    {
        var request = prepare("group", false);
        var point = request.withObject("/points/8");
        var design = point.withObject("design");
        for (String hole : List.of("hole-4-of-4", "hole-2-of-4", "hole-01-of-4", "hole-0-of-4"))
        {
            var malformed = request.deepCopy();
            var badPoint = malformed.withObject("/points/8").put("positionId", point.get("itemId").stringValue() + "/" + hole);
            post(MEASUREMENTS, measurement(badPoint, "2.1"), 400);
            post(REPORTS, malformed, 400);
        }
        var group = point.deepCopy().put("positionId", point.get("itemId").stringValue() + "/group");
        post(MEASUREMENTS, measurement(group, "2.1"), 400);
        var invalid = request.deepCopy();
        invalid.withArray("points").set(8, group);
        post(REPORTS, invalid, 400);
        for (var wrong : List.of(design.deepCopy().put("featureId", "counterbores"), design.deepCopy().put("unit", "°"),
                design.deepCopy().put("dimensionId", "blind-depth-dimension"), design.deepCopy().put("part", "stem"),
                design.deepCopy().put("nominal", 0).put("cadValue", 0), design.deepCopy().put("nominal", 2.1001).put("cadValue", 2.1001),
                design.deepCopy().put("cadValue", 8.125), design.deepCopy().putNull("handle"),
                design.deepCopy().putNull("cadValue").putNull("handle")))
        {
            point.set("design", wrong);
            post(MEASUREMENTS, measurement(point, "2.1"), 400);
            post(REPORTS, request, 400);
        }
    }
}
