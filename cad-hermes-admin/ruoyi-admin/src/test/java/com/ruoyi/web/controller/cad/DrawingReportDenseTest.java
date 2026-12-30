package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** @author wwj */
class DrawingReportDenseTest
{
    private static final String DEVICE = "a".repeat(64);
    private static final String JOB = "2677c386-8414-4659-a11e-afe289db217b";
    private static final String DRAWING = "9e598f61-8956-4733-803e-9518fe03b5a8";
    private final JsonMapper json = new JsonMapper();
    private JdbcTemplate jdbc;
    private DrawingBalloonService balloons;
    private DrawingMeasurementService measurements;
    private DrawingReportService reports;

    @BeforeEach
    void setup() throws Exception
    {
        // 旧图版只有图纸归档，无额外检验清单。
        jdbc = DrawingFeedbackTest.feedbackDatabase(JOB, DEVICE);
        for (String table : List.of("balloon", "measurement", "report"))
            jdbc.execute(Files.readString(Path.of("../sql/cad_hermes_drawing_" + table + ".sql")));
        var feedback = new DrawingFeedbackService(jdbc, json);
        balloons = new DrawingBalloonService(jdbc, json, feedback);
        measurements = new DrawingMeasurementService(jdbc, json, feedback);
        reports = new DrawingReportService(jdbc, json, feedback);
    }

    @AfterEach
    void closeDatabase()
    {
        jdbc.execute("shutdown");
    }

    private ObjectNode target(String mode)
    {
        return json.createObjectNode().put("jobId", JOB).put("operation", "钻孔").put("mode", mode);
    }

    private ObjectNode report(String mode, int revision)
    {
        var body = target(mode).put("batch", "B1").put("piece", "01").put("revision", revision)
            .put("requestId", UUID.randomUUID().toString());
        body.putArray("points");
        add(body, 1, "holeDiameter", "hole", "孔径 Ø12 mm", 12, 12, "A1");
        add(body, 2, "g2/holeDiameter", "g2-hole", "G2 32×背面盲孔 Ø8 mm", 8, 8, "B1");
        add(body, 3, "g2/pitchDiameter", "g2-pitch", "G2 分度圆 Ø190 mm", 190, 190, "B2");
        add(body, 4, "g2/blindHole.depth", "g2-blind-depth", "G2 背面盲孔圆柱深 12 mm", 12, 12, "B3");
        add(body, 5, "g2/blindHole.tipDepth", "g2-blind-tip-depth", "G2 背面盲孔钻尖深 2.1 mm",
            2.1, 2.0999999999999943, "B4");
        return body;
    }

    private void add(ObjectNode body, int groupNumber, String path, String dimension, String statement,
                     double nominal, double cad, String handle)
    {
        String item = DRAWING + "/" + path;
        boolean primary = groupNumber == 1;
        boolean pitch = path.endsWith("/pitchDiameter");
        boolean split = "hole".equals(body.get("mode").stringValue());
        int count = primary ? 4 : 32;
        var points = body.withArray("points");
        for (int i = 0; i < (pitch ? 1 : count); i++)
        {
            int divisor = i == 0 ? count : Integer.lowestOneBit(i);
            String hole = (primary ? "" : "g2-") + "hole-" + i / divisor + "-of-" + count / divisor;
            String key = json.writeValueAsString(new String[] { item, split && !pitch ? hole : null });
            String label = pitch ? "G2 盲孔组" : (primary ? "通孔 " : "G2 盲孔 ") + (i + 1);
            int number = split ? points.size() + 1 : groupNumber;
            var point = points.addObject().put("itemId", item).put("positionId", item + "/" + (pitch ? "group" : hole))
                .put("key", key).put("number", number).put("signature", "sig-" + number).put("change", "recheck");
            point.putObject("design").put("drawingId", DRAWING).put("part", "flange").put("ruleVersion", "flange-section/1")
                .put("featureId", primary ? "holes" : "g2-holes").put("dimensionId", dimension + "-dimension")
                .put("name", path).put("positionLabel", label).put("statement", statement).put("unit", "mm")
                .put("nominal", nominal).put("cadValue", cad).put("handle", handle).putNull("lowerLimit").putNull("upperLimit");
        }
    }

    private JsonNode saveLayout(ObjectNode report)
    {
        int revision = report.get("revision").intValue();
        var layout = target(report.get("mode").stringValue()).put("revision", revision - 1)
            .put("requestId", UUID.randomUUID().toString());
        var rows = layout.putArray("rows");
        rows.addObject().put("key", "old").put("number", 200).put("signature", "retired")
            .put("locked", false).put("retired", true).putNull("center");
        var keys = new HashSet<String>();
        var points = report.get("points");
        for (int i = points.size() - 1; i >= 0; i--)
        {
            var point = points.get(i);
            if (!keys.add(point.get("key").stringValue())) continue;
            var row = rows.addObject().put("locked", true).put("retired", false);
            for (String field : List.of("key", "signature", "number")) row.set(field, point.get(field));
            row.putArray("center").add(i * 10).add(20 * revision);
        }
        return json.readTree(json.writeValueAsString(balloons.save(1, DEVICE, layout)));
    }

    private void reject(ObjectNode report)
    {
        var error = assertThrows(ResponseStatusException.class, () -> reports.create(1, DEVICE, report));
        assertEquals(HttpStatus.CONFLICT, error.getStatusCode());
        assertEquals(0, jdbc.queryForObject("select count(*) from cad_drawing_report", Integer.class));
    }

    @Test
    void rejectsEveryOtherHoleMissingEvenWhenRemainingHolesFormACompleteCircle()
    {
        var body = report("group", 1);
        saveLayout(body);
        var points = body.withArray("points");
        // 主组旧注法只有孔径。剩下的 0/1、1/2 仍均布，但标签是通孔 1、通孔 3。
        points.remove(3);
        points.remove(1);
        reject(body);
    }

    @Test
    void rejectsReducedPatternEvenIfRemainingLabelsAreRenumbered()
    {
        var body = report("group", 1);
        saveLayout(body);
        var points = body.withArray("points");
        // G2 直径、圆柱深、钻尖深一起漏掉相同的 16 孔。重编号后只有孔径注法保留原孔数。
        for (int first : List.of(69, 37, 4))
        {
            for (int i = 31; i >= 1; i -= 2) points.remove(first + i);
            for (int i = 0; i < 16; i++)
                body.withObject("/points/" + (first + i) + "/design").put("positionLabel", "G2 盲孔 " + (i + 1));
        }
        reject(body);
    }

    @Test
    void rejectsAnotherGroupLabelAtTheSameAngularPosition()
    {
        var body = report("hole", 1);
        saveLayout(body);
        body.withObject("/points/4/design").put("positionLabel", "G3 盲孔 1");
        reject(body);
    }

    @Test
    void rejectsSwappedHoleLabelsWithIntactKeysNumbersAndSignatures()
    {
        var body = report("hole", 1);
        saveLayout(body);
        body.withObject("/points/69/design").put("positionLabel", "G2 盲孔 32");
        body.withObject("/points/100/design").put("positionLabel", "G2 盲孔 1");
        reject(body);
    }

    @Test
    void rejectsDifferentDimensionsSharingOneNativeHandle()
    {
        var body = report("group", 1);
        saveLayout(body);
        for (int i = 37; i < 69; i++) body.withObject("/points/" + i + "/design").put("handle", "00b1");
        reject(body);
    }

    private JsonNode measure(JsonNode point, String value, JsonNode previous)
    {
        var request = json.createObjectNode().put("jobId", JOB).put("requestId", UUID.randomUUID().toString())
            .putNull("previousId");
        if (previous != null) request.set("previousId", previous.get("id"));
        for (String field : List.of("design", "itemId", "positionId")) request.set(field, point.get(field));
        request.putObject("scope").put("operation", "钻孔").put("batch", "B1").put("piece", "01");
        request.putObject("input").put("instrument", "深度规").put("gaugeId", "D01").putNull("validUntil")
            .putNull("environment").putObject("reading").put("kind", "NUMBER").put("value", value);
        return measurements.save(1, DEVICE, request);
    }

    private JsonNode read(JsonNode meta)
    {
        return reports.read(1, DEVICE, target(meta.get("mode").stringValue()).set("id", meta.get("id")));
    }

    private void checkWorkbook(JsonNode frozen, JsonNode layout, JsonNode request, Map<String, JsonNode> measured,
                               String prior) throws IOException
    {
        assertEquals(layout, frozen.get("plan"));
        assertEquals(measured.size(), frozen.at("/meta/measuredCount").intValue());
        var marks = new HashMap<String, JsonNode>();
        for (JsonNode row : layout.get("rows"))
            if (!row.get("retired").booleanValue()) marks.put(row.get("key").stringValue(), row);
        boolean split = "hole".equals(layout.get("mode").stringValue());
        assertEquals(split ? 101 : 5, marks.size());
        var positions = new HashSet<String>();
        var used = new HashSet<String>();
        byte[] bytes = Base64.getDecoder().decode(frozen.get("xlsx").stringValue());
        try (var workbook = new XSSFWorkbook(new ByteArrayInputStream(bytes)))
        {
            var sheet = workbook.getSheetAt(0);
            assertEquals(105, sheet.getLastRowNum());
            assertTrue(sheet.getRow(3).getCell(0).getStringCellValue().endsWith("修订  " + layout.get("revision")));
            for (int i = 5; i <= sheet.getLastRowNum(); i++)
            {
                var row = sheet.getRow(i);
                String item = row.getCell(13).getStringCellValue();
                String position = row.getCell(14).getStringCellValue();
                var expected = request.get("points").get(i - 5);
                assertEquals(expected.get("positionId").stringValue(), position);
                assertEquals(expected.at("/design/positionLabel").stringValue(), row.getCell(2).getStringCellValue());
                assertTrue(positions.add(position));
                String hole = split && !position.endsWith("/group") ? position.substring(item.length() + 1) : null;
                String key = json.writeValueAsString(new String[] { item, hole });
                used.add(key);
                assertEquals(key, row.getCell(29).getStringCellValue());
                assertEquals(marks.get(key).get("number").intValue(), Integer.parseInt(row.getCell(0).getStringCellValue()));
                assertEquals(marks.get(key).get("signature").stringValue(), row.getCell(30).getStringCellValue());
                var record = measured.get(position);
                if (record == null)
                {
                    assertEquals("未测", row.getCell(10).getStringCellValue());
                    assertEquals("", row.getCell(9).getStringCellValue());
                    assertEquals("", row.getCell(31).getStringCellValue());
                    continue;
                }
                assertEquals(record.at("/input/reading/value").stringValue(), row.getCell(9).getStringCellValue());
                assertEquals(record.get("id").stringValue(), row.getCell(21).getStringCellValue());
                assertEquals(record.get("previousId").stringValue(""), row.getCell(22).getStringCellValue());
                assertEquals(record.get("previousId").isNull() ? "" : prior, row.getCell(31).getStringCellValue());
            }
        }
        assertEquals(marks.keySet(), used);
        assertTrue(positions.containsAll(measured.keySet()));
    }

    @Test
    void reconcilesFrozenGroupAndHoleRevisionsAfterTwoRetests() throws IOException
    {
        var group = report("group", 1);
        var original = saveLayout(group);
        var depth = measure(group.at("/points/68"), "12.0030", null);
        var tip = group.at("/points/100");
        var first = measure(tip, "+2.0900", null);
        var meta = reports.create(1, DEVICE, group);
        var frozen = read(meta);
        var hole = report("hole", 1);
        var split = saveLayout(hole);
        // 继承的编号顺序与角位顺序可以不同，整行交换时仍按位置关联复测。
        var points = hole.withArray("points");
        var last = points.get(100);
        points.set(100, points.get(69));
        points.set(69, last);
        var second = measure(tip, "2.1020", first);
        var splitMeta = reports.create(1, DEVICE, hole);
        var next = report("group", 2);
        var moved = saveLayout(next);
        var third = measure(tip, "2.1000", second);
        var latest = reports.create(1, DEVICE, next);
        assertEquals(meta, reports.create(1, DEVICE, group));
        assertEquals(frozen, read(meta));
        String cylinder = depth.get("positionId").stringValue();
        String drill = tip.get("positionId").stringValue();
        checkWorkbook(frozen, original, group, Map.of(cylinder, depth, drill, first), "");
        checkWorkbook(read(splitMeta), split, hole, Map.of(cylinder, depth, drill, second), "+2.0900");
        checkWorkbook(read(latest), moved, next, Map.of(cylinder, depth, drill, third), "2.1020");
    }
}
