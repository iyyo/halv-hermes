package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.math.BigDecimal;
import java.util.Base64;
import java.util.HashSet;
import java.util.List;
import java.util.UUID;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class DrawingPositionReportTest extends DrawingReportHttpFixture
{
    private static final String BALLOONS = "/cad/desktop/balloons";
    private static final String REPORTS = "/cad/desktop/reports";
    private static final String MEASURE = "/cad/desktop/measurements";
    private static final String OPERATION = "孔位终检";
    private static final String POSITION = DRAWING + "/position.tolerance";
    private static final String EXTRA = DRAWING + "/g7/position.tolerance";
    private static final String AB = "A 基体正面 · B 内孔轴线";
    private static final List<String> HOLES = List.of("hole-0-of-1", "hole-1-of-4", "hole-1-of-2", "hole-3-of-4");

    private ObjectNode point(int number, String path, String instance, String feature, String dimension, String name, double value)
    {
        String id = DRAWING + "/" + path;
        String text = BigDecimal.valueOf(value).stripTrailingZeros().toPlainString();
        var point = json.createObjectNode().put("itemId", id).put("positionId", id + "/" + instance)
            .put("number", number).put("change", "initial").put("signature", "v1-" + number);
        point.putObject("design").put("drawingId", DRAWING).put("part", "flange").put("ruleVersion", "flange-section/1")
            .put("featureId", feature).put("dimensionId", dimension).put("name", name).put("positionLabel", name)
            .put("statement", name + " " + text + " mm").put("unit", "mm").put("nominal", value)
            .putNull("lowerLimit").putNull("upperLimit").put("cadValue", value).put("handle", "A" + number);
        return point;
    }

    private ObjectNode thickness()
    {
        return point(1, "thickness", "group", "body", "thickness-dimension", "基体净厚", 24);
    }

    private ObjectNode bore()
    {
        return point(2, "boreDiameter", "bore", "bore", "bore-dimension", "内孔直径", 100);
    }

    private ObjectNode diameter(int group, int index)
    {
        String prefix = group == 1 ? "" : "g" + group + "-";
        String label = group == 1 ? "" : "G" + group + " ";
        var hole = point(group * 10, (group == 1 ? "" : "g" + group + "/") + "holeDiameter",
            prefix + HOLES.get(index), prefix + "holes", prefix + "hole-dimension", label + "通孔直径", 18);
        hole.withObject("design").put("positionLabel", label + "通孔 " + (index + 1));
        return hole;
    }

    private ObjectNode position(int group, int index, double value, String datums)
    {
        var hole = diameter(group, index);
        String id = hole.get("itemId").stringValue().replace("holeDiameter", "position.tolerance");
        String name = "G" + group + " 孔组位置度";
        String text = BigDecimal.valueOf(value).stripTrailingZeros().toPlainString();
        hole.put("itemId", id).put("positionId", hole.get("positionId").stringValue().replace("holeDiameter", "position.tolerance"))
            .put("number", group * 10 + 5).put("signature", "position-" + group + "-" + text + "-" + datums);
        hole.withObject("design").put("dimensionId", "position-dimension").put("name", name)
            .put("statement", name + " Ø" + text + " mm · " + datums).put("nominal", value)
            .put("cadValue", value).put("handle", "F" + group);
        return hole;
    }

    private ObjectNode target(String mode)
    {
        return json.createObjectNode().put("jobId", job).put("operation", OPERATION).put("mode", mode);
    }

    private String key(String item, String instance)
    {
        return json.writeValueAsString(new String[] {item, instance});
    }

    private ObjectNode report(String mode, ObjectNode... points)
    {
        var body = target(mode).put("revision", 1).put("requestId", UUID.randomUUID().toString())
            .put("batch", "B1").put("piece", "01");
        var rows = body.putArray("points");
        for (var source : points)
        {
            var row = source.deepCopy();
            String item = row.get("itemId").stringValue();
            String instance = null;
            if ("hole".equals(mode) && row.at("/design/featureId").stringValue().endsWith("holes"))
            {
                String id = row.get("positionId").stringValue();
                instance = id.substring(id.lastIndexOf('/') + 1);
                row.put("number", row.get("number").intValue() + HOLES.indexOf(instance.replaceFirst("^g[0-9]+-", "")));
            }
            rows.add(row.put("key", key(item, instance)));
        }
        return body;
    }

    private ObjectNode layout(ObjectNode body)
    {
        var plan = target(body.get("mode").stringValue()).put("revision", 0).put("requestId", UUID.randomUUID().toString());
        var rows = plan.putArray("rows");
        var keys = new HashSet<String>();
        for (var point : body.get("points"))
        {
            if (!keys.add(point.get("key").stringValue())) continue;
            var row = rows.addObject().put("locked", false).put("retired", false);
            for (String field : List.of("key", "number", "signature")) row.set(field, point.get(field));
            row.putArray("center").add(20 * rows.size()).add(80);
        }
        return plan;
    }

    private ObjectNode reading(JsonNode point, String value)
    {
        var body = json.createObjectNode().put("jobId", job).put("requestId", UUID.randomUUID().toString()).putNull("previousId");
        for (String field : List.of("itemId", "positionId", "design")) body.set(field, point.get(field));
        body.putObject("scope").put("operation", OPERATION).put("batch", "B1").put("piece", "01");
        body.putObject("input").put("instrument", "三坐标").put("gaugeId", "01").put("validUntil", "2099-12-31")
            .putNull("environment").putObject("reading").put("kind", "NUMBER").put("value", value);
        return body;
    }

    private void rejectPoint(ObjectNode point)
    {
        var body = report("group", point);
        var upload = assertThrows(ResponseStatusException.class, () -> archiveInspection(body.get("points")));
        var measure = assertThrows(ResponseStatusException.class, () -> DrawingMeasurementRequest.submission(reading(point, "0")));
        var export = assertThrows(ResponseStatusException.class, () -> DrawingReportRequest.create(body));
        assertEquals(HttpStatus.BAD_REQUEST, upload.getStatusCode());
        assertEquals(HttpStatus.BAD_REQUEST, measure.getStatusCode());
        assertEquals(HttpStatus.BAD_REQUEST, export.getStatusCode());
    }

    @Test
    void validatesGroupDatumOrderFrameTextAndReadbackAtAllThreeEntrypoints()
    {
        var point = position(7, 0, 0.1, AB);
        var design = point.withObject("design");
        for (var invalid : List.of(design.deepCopy().put("name", "G1 孔组位置度"), design.deepCopy().put("unit", "°"),
            design.deepCopy().put("featureId", "holes"), design.deepCopy().put("dimensionId", "g7-position-dimension"),
            design.deepCopy().put("dimensionId", "g7-hole-dimension"), design.deepCopy().put("positionLabel", "通孔 1"),
            design.deepCopy().put("drawingId", job), design.deepCopy().put("part", "stem"), design.deepCopy().put("lowerLimit", 0),
            design.deepCopy().put("upperLimit", 0.1), design.deepCopy().putNull("cadValue"), design.deepCopy().putNull("handle"),
            design.deepCopy().put("cadValue", 0.100000001), design.deepCopy().put("handle", "000"), design.deepCopy().put("handle", "X7"),
            design.deepCopy().put("statement", "G7 孔组位置度 Ø0.1 mm"), design.deepCopy().put("statement", "G7 孔组位置度 Ø0.10 mm · " + AB)))
            rejectPoint(point.deepCopy().set("design", invalid));
        for (String datum : List.of("a 基体正面", "ABC 基体正面", "A 基体正面 · A 内孔轴线", "A 基体正面 · B 基体背面",
            "A 外圆轴线 · B 内孔轴线", "A G7 定位孔轴线", "A G1 定位孔轴线 · B G2 定位孔轴线", "A 内孔轴线 · B", AB + " · C G1 定位孔轴线 · D 基体背面"))
            rejectPoint(position(7, 0, 0.1, datum));
        for (double value : new double[] { -1, 0, 0.0000001, 1.0000001, 1_000_000.000001 })
            rejectPoint(position(7, 0, value, AB));
        for (String id : List.of(POSITION, DRAWING + "/g1/position.tolerance", DRAWING + "/g7/holeDiameter"))
            rejectPoint(point.deepCopy().put("itemId", id).put("positionId", id + "/g7-hole-0-of-1"));
        for (String id : List.of("group", "hole-0-of-1", "g2-hole-0-of-1", "g7-hole-2-of-4"))
            rejectPoint(point.deepCopy().put("positionId", EXTRA + "/" + id));
    }

    private void rejectSheet(ObjectNode... points)
    {
        var body = report("group", points);
        assertThrows(ResponseStatusException.class, () -> archiveInspection(body.get("points")));
        var request = DrawingReportRequest.create(body);
        assertThrows(ResponseStatusException.class, () -> DrawingReportSnapshot.verifyPlan(json, layout(body).get("rows"), request));
    }

    @Test
    void requiresTheSameHolesThicknessAndExistingIndependentDatumFeatures()
    {
        var pos = position(1, 0, 0.1, AB);
        var first = diameter(1, 0);
        var opposite = diameter(1, 2);
        opposite.withObject("design").put("positionLabel", "通孔 2");
        rejectSheet(first, bore(), pos);
        rejectSheet(thickness(), first, pos);
        rejectSheet(thickness(), bore(), pos);
        rejectSheet(thickness(), bore(), first, opposite, pos);
        rejectSheet(thickness(), bore(), first, pos, position(7, 0, 0.1, AB), diameter(7, 0));
        var wrong = pos.deepCopy();
        wrong.withObject("design").put("positionLabel", "盲孔 1");
        rejectSheet(thickness(), bore(), first, wrong);
        var shared = pos.deepCopy();
        shared.withObject("design").put("handle", "00a10");
        rejectSheet(thickness(), bore(), first, shared);
        var located = position(7, 0, 0.000001, "ZZ G1 定位孔轴线 · B 内孔轴线 · A 基体背面");
        rejectSheet(thickness(), bore(), diameter(7, 0), located);
        rejectSheet(thickness(), bore(), diameter(7, 0), located, first, opposite);
        var depth = point(4, "blindHole.depth", HOLES.get(0), "holes", "blind-depth-dimension", "盲孔圆柱深", 10);
        rejectSheet(thickness(), bore(), diameter(7, 0), located, first, depth);
        var mouth = point(6, "counterbore.diameter", "counterbore-hole-0-of-1", "counterbores",
            "counterbore-diameter-dimension", "沉孔直径", 22);
        var shoulder = point(7, "counterbore.depth", "counterbore-hole-0-of-1", "counterbores",
            "counterbore-depth-dimension", "沉孔深度", 4);
        rejectSheet(thickness(), bore(), diameter(7, 0), located, first, mouth, shoulder);
        var other = point(5, "taperPin.otherDiameter", HOLES.get(0), "holes", "taper-other-dimension", "锥销孔小端直径", 16);
        rejectSheet(thickness(), bore(), first, other, pos);
        rejectSheet(thickness(), bore(), diameter(7, 0), located, first, other);
        var body = report("group", thickness(), bore(), diameter(7, 0), located, first);
        DrawingReportSnapshot.verifyPlan(json, layout(body).get("rows"), DrawingReportRequest.create(body));
        archiveInspection(body.get("points"));
    }

    @ParameterizedTest
    @ValueSource(strings = {"group", "hole"})
    void keepsPositionReadingsSeparateAndFreezesTheTextHandleAndBalloonForEachHole(String mode) throws Exception
    {
        var flat = point(3, "flatness.front", "group", "body", "flatness-dimension", "基体正面平面度", 0.02);
        var first = position(7, 0, 0.1, AB);
        var full = report(mode, thickness(), bore(), flat, diameter(1, 0), diameter(7, 0), diameter(7, 1),
            diameter(7, 2), diameter(7, 3), first, position(7, 1, 0.1, AB), position(7, 2, 0.1, AB), position(7, 3, 0.1, AB));
        archiveInspection(full.get("points"));
        var plan = layout(full);
        post(BALLOONS, plan, 200);
        post(MEASURE, reading(first, "-0.001"), 400);
        var gauge = reading(first, "0");
        gauge.withObject("input").putObject("reading").put("kind", "GAUGE").put("go", true).put("noGo", false);
        post(MEASURE, gauge, 400);
        post(MEASURE, reading(position(7, 0, 0.1, "B 内孔轴线 · A 基体正面"), "0"), 409);
        var swapped = reading(first.deepCopy(), "0");
        swapped.withObject("design").put("handle", "A70");
        post(MEASURE, swapped, 409);
        post(MEASURE, reading(diameter(7, 0), "18.010"), 200);
        var zero = post(MEASURE, reading(first, "0.000"), 200);
        var repeat = reading(first, "0.135000").set("previousId", zero.get("id"));
        assertEquals("RULE_PENDING", post(MEASURE, repeat, 200).get("reason").stringValue());
        post(MEASURE, reading(position(7, 1, 0.1, AB), "0.070"), 200);
        var history = json.createObjectNode().put("jobId", job).put("page", 1).put("itemId", EXTRA)
            .set("positionId", first.get("positionId")).set("scope", repeat.get("scope"));
        assertEquals(2, post(MEASURE + "/history", history, 200).get("total").intValue());
        post(MEASURE + "/history", history.put("positionId", EXTRA + "/group"), 400);
        var saved = post(REPORTS, full, 200);
        assertEquals(3, saved.get("measuredCount").intValue());
        var frozen = post(REPORTS + "/read", target(mode).set("id", saved.get("id")), 200);
        assertEquals(plan.get("rows"), frozen.at("/plan/rows"));
        byte[] bytes = Base64.getDecoder().decode(frozen.get("xlsx").stringValue());
        try (var book = new XSSFWorkbook(new ByteArrayInputStream(bytes)))
        {
            var sheet = book.getSheet("检验作业表");
            assertEquals("18.010", sheet.getRow(9).getCell(9).getStringCellValue());
            assertEquals("A70", sheet.getRow(9).getCell(28).getStringCellValue());
            for (int i = 0; i < 4; i++)
            {
                var row = sheet.getRow(13 + i);
                assertEquals("hole".equals(mode) ? String.valueOf(75 + i) : "75", row.getCell(0).getStringCellValue());
                assertEquals("G7 通孔 " + (i + 1), row.getCell(2).getStringCellValue());
                assertEquals("G7 孔组位置度 Ø0.1 mm · " + AB, row.getCell(3).getStringCellValue());
                assertEquals("0.1", row.getCell(8).getStringCellValue());
                assertEquals(List.of("0.135000", "0.070", "", "").get(i), row.getCell(9).getStringCellValue());
                assertEquals(i < 2 ? "待复核" : "未测", row.getCell(10).getStringCellValue());
                assertEquals(EXTRA + "/g7-" + HOLES.get(i), row.getCell(14).getStringCellValue());
                assertEquals("position-dimension", row.getCell(27).getStringCellValue());
                assertEquals("F7", row.getCell(28).getStringCellValue());
                assertEquals(key(EXTRA, "hole".equals(mode) ? "g7-" + HOLES.get(i) : null), row.getCell(29).getStringCellValue());
                assertEquals(CellType.BLANK, row.getCell(32).getCellType());
            }
            assertEquals("0.000", sheet.getRow(13).getCell(31).getStringCellValue());
        }
        var scope = saveScope(target(mode), EXTRA);
        var subset = report(mode, first, position(7, 1, 0.1, AB), position(7, 2, 0.1, AB), position(7, 3, 0.1, AB))
            .set("revision", scope.get("revision"));
        var missing = subset.deepCopy();
        missing.withArray("points").remove(3);
        post(REPORTS, missing, 409);
        assertEquals(2, post(REPORTS, subset, 200).get("measuredCount").intValue());
    }

    @Test
    void keepsRecheckNumbersAndRetiresRemovedInstancesOrThePreviousGroup()
    {
        var opposite = position(1, 2, 0.1, AB);
        opposite.withObject("design").put("positionLabel", "通孔 2");
        var original = report("hole", position(1, 0, 0.1, AB), opposite);
        var originalPlan = layout(original);
        var old = originalPlan.withObject("/rows/0");
        var removed = originalPlan.withObject("/rows/1").put("retired", true);
        for (var point : List.of(position(1, 0, 0.1, AB), position(1, 0, 0.08, AB), position(1, 0, 0.1, "B 内孔轴线 · A 基体正面"),
            position(1, 0, 1_000_000, "A 基体背面"), position(7, 0, 0.1, AB)))
        {
            boolean switched = EXTRA.equals(point.get("itemId").stringValue());
            boolean same = old.get("signature").equals(point.get("signature"));
            point.put("change", switched ? "new" : same ? "same" : "recheck");
            var body = report("hole", point, thickness(), bore(), diameter(switched ? 7 : 1, 0));
            var retired = removed.deepCopy();
            var plan = layout(body).withArray("rows").add(retired);
            if (switched) plan.add(old.deepCopy().put("retired", true));
            else assertEquals(old.get("key"), plan.get(0).get("key"));
            var request = DrawingReportRequest.create(body);
            DrawingReportSnapshot.verifyPlan(json, plan, request);
            var changes = DrawingReportChange.byNumber(request.points(), plan);
            assertEquals("停用", changes.get(17).label());
            if (same) assertFalse(changes.containsKey(15));
            else assertEquals(switched ? "停用" : "待复验", changes.get(15).label());
            if (switched) assertEquals(new DrawingReportChange("新增", "G7 孔组位置度", EXTRA), changes.get(75));
            retired.put("key", key(POSITION, null));
            assertThrows(ResponseStatusException.class, () -> DrawingReportSnapshot.verifyPlan(json, plan, request));
        }
    }
}
