package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.UUID;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.assertEquals;

/** @author wwj */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class DrawingFlangeGroupReportTest extends DrawingReportHttpFixture
{
    private static final String REPORT = "/cad/desktop/reports";
    private static final String MEASURE = "/cad/desktop/measurements";
    private static final List<String> PRIMARY = List.of("0-of-1", "1-of-4", "1-of-2", "3-of-4");
    private static final List<String> SECOND = List.of("0-of-1", "1-of-6", "1-of-3", "1-of-2", "2-of-3", "5-of-6");

    private ObjectNode target(String mode)
    {
        return json.createObjectNode().put("jobId", job).put("operation", "钻孔").put("mode", mode);
    }

    private record Size(String parameter, String dimension, String name, int nominal, String handle) {}

    private void add(ObjectNode report, ObjectNode layout, String group, Size size, List<String> positions)
    {
        String prefix = group.isEmpty() ? "" : group + "-";
        String item = DRAWING + "/" + (group.isEmpty() ? "" : group + "/") + size.parameter();
        boolean pitch = size.parameter().equals("pitchDiameter");
        String kind = size.parameter().startsWith("counter") ? size.parameter().split("\\.")[0] : "";
        String unit = size.parameter().endsWith(".angleDegrees") ? "°" : "mm";
        boolean split = "hole".equals(report.get("mode").stringValue());
        var rows = layout.withArray("rows");
        for (int i = 0; i < positions.size(); i++)
        {
            String instance = pitch ? "group" : prefix + "hole-" + positions.get(i);
            String key = json.writeValueAsString(new String[] { item, split && !pitch ? instance : null });
            if (split || i == 0)
            {
                int number = rows.size() + 1;
                var row = rows.addObject().put("key", key).put("signature", "sig-" + number).put("number", number)
                    .put("locked", true).put("retired", false);
                row.putArray("center").add(number * 10).add(10);
            }
            String target = kind.isEmpty() ? instance : prefix + kind + "-hole-" + positions.get(i);
            var point = report.withArray("points").addObject().put("itemId", item).put("positionId", item + "/" + target)
                .put("key", key).put("signature", "sig-" + rows.size()).put("number", rows.size()).put("change", "initial");
            String label = group.isEmpty() ? "通孔 " : "G2 盲孔 ";
            point.putObject("design").put("drawingId", DRAWING).put("part", "flange").put("ruleVersion", "flange-section/1")
                .put("featureId", prefix + (kind.isEmpty() ? "holes" : kind + "s"))
                .put("dimensionId", prefix + size.dimension() + "-dimension")
                .put("name", size.name()).put("positionLabel", pitch ? "G2 盲孔组" : label + (i + 1))
                .put("statement", size.name() + " " + size.nominal() + " " + unit).put("unit", unit)
                .put("nominal", size.nominal()).putNull("lowerLimit").putNull("upperLimit")
                .put("cadValue", size.nominal()).put("handle", size.handle());
        }
    }

    private ObjectNode prepare(String mode, boolean tip) throws Exception
    {
        var layout = target(mode).put("requestId", UUID.randomUUID().toString()).put("revision", 0);
        var report = target(mode).put("requestId", UUID.randomUUID().toString()).put("revision", 1)
            .put("batch", "B1").put("piece", "01");
        add(report, layout, "", new Size("holeDiameter", "hole", "通孔直径", 12, "A1"), PRIMARY);
        add(report, layout, "g2", new Size("holeDiameter", "hole", "G2 盲孔直径", 8, "B1"), SECOND);
        add(report, layout, "g2", new Size("pitchDiameter", "pitch", "G2 分度圆直径", 110, "B2"), List.of("group"));
        add(report, layout, "g2", new Size("blindHole.depth", "blind-depth", "G2 盲孔圆柱深", 8, "B3"), SECOND);
        if (tip) add(report, layout, "g2", new Size("blindHole.tipDepth", "blind-tip-depth", "G2 盲孔钻尖深", 2, "B4"), SECOND);
        post("/cad/desktop/balloons", layout, 200);
        return report;
    }

    private ObjectNode reading(JsonNode point, String value)
    {
        var request = json.createObjectNode().put("jobId", job).put("requestId", UUID.randomUUID().toString()).putNull("previousId");
        for (String key : List.of("design", "itemId", "positionId")) request.set(key, point.get(key));
        request.putObject("scope").put("operation", "钻孔").put("batch", "B1").put("piece", "01");
        request.putObject("input").put("instrument", "量规").put("gaugeId", "01").putNull("validUntil")
            .putNull("environment").putObject("reading").put("kind", "NUMBER").put("value", value);
        return request;
    }

    // 两种孔型属于不同图版，分别走归档，避免同一工件的另一孔型读数成为孤立测点。
    @ParameterizedTest
    @ValueSource(strings = {"hole", "group"})
    void perHoleCountersinksAndGroupedCounterboresRequirePairedReadings(String mode) throws Exception
    {
        boolean cone = mode.equals("hole");
        String kind = cone ? "countersink" : "counterbore";
        var layout = target(mode).put("requestId", UUID.randomUUID().toString()).put("revision", 0);
        var report = target(mode).put("requestId", UUID.randomUUID().toString()).put("revision", 1)
            .put("batch", "B1").put("piece", "01");
        add(report, layout, "g2", new Size("holeDiameter", "hole", "通孔直径", 8, "B1"), SECOND);
        add(report, layout, "g2", new Size(kind + ".diameter", kind + "-diameter", "沉孔直径", 16, "B2"), SECOND);
        add(report, layout, "g2", cone
            ? new Size("countersink.angleDegrees", "countersink-angle", "全角", 90, "B3")
            : new Size("counterbore.depth", "counterbore-depth", "沉孔深度", 5, "B4"), SECOND);
        post("/cad/desktop/balloons", layout, 200);
        var crossed = report.deepCopy().withObject("/points/12");
        crossed.put("positionId", crossed.get("itemId").stringValue() + "/g3-" + kind + "-hole-0-of-1");
        post(MEASURE, reading(crossed, "5"), 400);
        var bad = report.deepCopy();
        bad.withObject("/points/12/design").put("unit", cone ? "mm" : "°");
        post(REPORT, bad, 400);
        var missing = report.deepCopy();
        missing.withArray("points").remove(12);
        post(REPORT, missing, 409);
        post(MEASURE, reading(report.get("points").get(12), cone ? "90" : "5"), 200);
        assertEquals(18, post(REPORT, report, 200).get("pointCount").asInt());
    }

    @Test
    void keepsReadingsSeparateForIdenticalFractionsAndExportsGroupedBalloons() throws Exception
    {
        verifyExport(prepare("group", true), 23, 5, List.of(0, 4, 10, 11, 17));
    }

    private void verifyExport(ObjectNode report, int count, int balloons, List<Integer> indices) throws Exception
    {
        var points = report.get("points");
        var readings = new HashMap<Integer, String>();
        for (int index : indices)
        {
            var request = reading(points.get(index), index + ".010");
            var saved = post(MEASURE, request, 200);
            readings.put(index, saved.get("id").stringValue());
        }
        var meta = post(REPORT, report, 200);
        assertEquals(count, meta.get("pointCount").asInt());
        assertEquals(indices.size(), meta.get("measuredCount").asInt());
        var result = post(REPORT + "/read", target(report.get("mode").stringValue()).set("id", meta.get("id")), 200);
        assertEquals(balloons, result.get("plan").get("rows").size());
        var bytes = Base64.getDecoder().decode(result.get("xlsx").stringValue());
        try (var workbook = new XSSFWorkbook(new ByteArrayInputStream(bytes)))
        {
            var sheet = workbook.getSheet("检验作业表");
            var columns = new HashMap<String, Integer>();
            sheet.getRow(4).forEach(cell -> columns.put(cell.getStringCellValue(), cell.getColumnIndex()));
            for (int i = 0; i < points.size(); i++)
            {
                var row = sheet.getRow(i + 5);
                assertEquals(points.get(i).get("positionId").stringValue(), row.getCell(columns.get("测点 ID")).getStringCellValue());
                var design = points.get(i).get("design");
                assertEquals(design.get("dimensionId").stringValue(), row.getCell(columns.get("尺寸 ID")).getStringCellValue());
                assertEquals(design.get("statement").stringValue(), row.getCell(columns.get("图纸要求")).getStringCellValue());
                assertEquals(readings.getOrDefault(i, ""), row.getCell(columns.get("实测记录 ID")).getStringCellValue());
            }
        }
    }

    private ObjectNode taperReport(String mode, String taper, int datumDiameter, int otherDiameter) throws Exception
    {
        var layout = target(mode).put("requestId", UUID.randomUUID().toString()).put("revision", 0);
        var report = target(mode).put("requestId", UUID.randomUUID().toString()).put("revision", 1)
            .put("batch", "B1").put("piece", "01");
        add(report, layout, "", new Size("holeDiameter", "hole", "通孔直径", 12, "A1"), PRIMARY);
        String spec = "G2 6×锥销孔 " + taper + " 按图 ";
        for (boolean datum : List.of(true, false))
        {
            int nominal = datum ? datumDiameter : otherDiameter;
            String end = nominal == Math.min(datumDiameter, otherDiameter) ? "小端" : "大端";
            String name = "G2 锥销孔" + end + "直径";
            int start = report.get("points").size();
            add(report, layout, "g2", datum ? new Size("holeDiameter", "hole", name, nominal, "B1")
                : new Size("taperPin.otherDiameter", "taper-other", name, nominal, "B3"), SECOND);
            for (int i = 0; i < SECOND.size(); i++)
                report.withObject("/points/" + (start + i) + "/design").put("positionLabel", "G2 锥销孔 " + (i + 1))
                    .put("statement", spec + end + (datum ? "基准" : "") + " Ø" + nominal + " mm");
        }
        add(report, layout, "g2", new Size("pitchDiameter", "pitch", "G2 分度圆直径", 110, "B2"), List.of("group"));
        report.withObject("/points/16/design").put("positionLabel", "G2 锥销孔组");
        post("/cad/desktop/balloons", layout, 200);
        return report;
    }

    @Test
    void keepsPerHoleTaperHistorySeparateFromPrimaryAndDatum() throws Exception
    {
        var report = taperReport("hole", "背面大端 1:10", 10, 8);
        verifyExport(report, 17, 17, List.of(0, 4, 10, 16));
        var point = report.get("points").get(10);
        var history = json.createObjectNode().put("jobId", job).put("page", 1)
            .set("itemId", point.get("itemId")).set("positionId", point.get("positionId"));
        history.putObject("scope").put("operation", "钻孔").put("batch", "B1").put("piece", "01");
        var result = post(MEASURE + "/history", history, 200);
        assertEquals(1, result.get("total").asInt());
        assertEquals(point.get("design"), result.get("rows").get(0).get("design"));
        post(MEASURE + "/history", history.put("positionId", DRAWING + "/g2/taperPin.otherDiameter/g3-hole-0-of-1"), 400);
    }

    @Test
    void requiresBothNativeDiametersOnEachExtraGroupHole() throws Exception
    {
        var report = taperReport("group", "正面大端 1:20", 8, 9);
        for (int index : List.of(4, 10))
        {
            var incomplete = report.deepCopy();
            incomplete.withArray("points").remove(index);
            post(REPORT, incomplete, 409);
            var bad = report.deepCopy();
            var point = bad.withObject("/points/" + index);
            point.withObject("design").putNull("handle").putNull("cadValue");
            post(MEASURE, reading(point, "8"), 400);
            post(REPORT, bad, 400);
            var crossed = report.deepCopy();
            var wrong = crossed.withObject("/points/" + index);
            wrong.put("positionId", wrong.get("itemId").stringValue() + "/g3-hole-0-of-1");
            post(MEASURE, reading(wrong, "8"), 400);
            post(REPORT, crossed, 400);
        }
        var reused = report.deepCopy();
        for (int i = 10; i < 16; i++) reused.withObject("/points/" + i + "/design").put("handle", "b1");
        post(REPORT, reused, 409);
        verifyExport(report, 17, 4, List.of(0, 4, 10, 16));
    }

    @Test
    void rejectsCrossedInstancesAndDimensionsInMeasurementsAndReports() throws Exception
    {
        var report = prepare("group", true);
        for (var instance : List.of("hole-0-of-1", "g3-hole-0-of-1", "group", "g2-hole-2-of-4", "g2-hole-1-of-1995"))
        {
            var bad = report.deepCopy();
            var point = bad.withObject("/points/11");
            point.put("positionId", point.get("itemId").stringValue() + "/" + instance);
            post(MEASURE, reading(point, "8"), 400);
            post(REPORT, bad, 400);
        }
        for (var field : List.of("featureId", "dimensionId", "handle", "cadValue", "nominal"))
        {
            var bad = report.deepCopy();
            var point = bad.withObject("/points/17");
            var design = point.withObject("design");
            switch (field)
            {
                case "featureId" -> design.put(field, "g3-holes");
                case "dimensionId" -> design.put(field, "g2-blind-depth-dimension");
                case "handle" -> design.putNull(field);
                case "cadValue" -> design.put(field, 8);
                default -> design.put(field, 2.0001).put("cadValue", 2.0001);
            }
            post(MEASURE, reading(point, "2"), 400);
            post(REPORT, bad, 400);
        }
        for (int index : List.of(4, 11, 17))
        {
            var incomplete = report.deepCopy();
            incomplete.withArray("points").remove(index);
            post(REPORT, incomplete, 409);
        }
        var missing = report.deepCopy();
        for (int index : List.of(17, 11, 4)) missing.withArray("points").remove(index);
        post(REPORT, missing, 409);
    }

    @Test
    void validatesGroupIdentityEvenWhenAllFieldsUseTheSamePrefix() throws Exception
    {
        var report = prepare("group", false);
        for (String group : List.of("g1", "g0", "g02", "g1000000", "g999999"))
        {
            var changed = report.deepCopy();
            var point = changed.withObject("/points/4");
            String item = DRAWING + "/" + group + "/holeDiameter";
            point.put("itemId", item).put("positionId", item + "/" + group + "-hole-0-of-1");
            point.withObject("design").put("featureId", group + "-holes").put("dimensionId", group + "-hole-dimension")
                .put("name", "附加组通孔直径").put("positionLabel", "通孔 1");
            boolean valid = group.equals("g999999");
            post(MEASURE, reading(point, "8"), valid ? 200 : 400);
            // 合法组也不能借用 G2 已保存的气泡。
            post(REPORT, changed, valid ? 409 : 400);
        }
    }

    @Test
    void perHoleBalloonsKeepPitchSharedAndRejectSwappedFlatBottomDepths() throws Exception
    {
        var report = prepare("hole", false);
        var invalid = report.deepCopy();
        var pitch = invalid.withObject("/points/10");
        pitch.put("positionId", pitch.get("itemId").stringValue() + "/g2-hole-0-of-1");
        post(MEASURE, reading(pitch, "110"), 400);
        post(REPORT, invalid, 400);
        var crossed = report.deepCopy();
        var first = crossed.withObject("/points/11");
        var second = crossed.withObject("/points/12");
        var position = first.get("positionId");
        first.set("positionId", second.get("positionId"));
        second.set("positionId", position);
        post(REPORT, crossed, 409);
        var borrowed = report.deepCopy();
        var primary = borrowed.withObject("/points/0");
        var extra = borrowed.withObject("/points/4");
        for (String key : List.of("key", "signature", "number"))
        {
            var previous = primary.get(key);
            primary.set(key, extra.get(key));
            extra.set(key, previous);
        }
        post(REPORT, borrowed, 409);
        assertEquals(17, post(REPORT, report, 200).get("pointCount").asInt());
    }
}
