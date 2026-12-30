package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** @author wwj */
class DrawingReportWorkbookChangeTest
{
    private static final String DRAWING = "9e598f61-8956-4733-803e-9518fe03b5a8";
    private static final String HOLE = DRAWING + "/holeDiameter";
    private static final String PITCH = DRAWING + "/pitchDiameter";
    private final JsonMapper json = new JsonMapper();

    private String key(String item, String hole)
    {
        return json.writeValueAsString(new String[] { item, hole });
    }

    private ObjectNode report(String mode, String holeChange, String pitchChange)
    {
        var body = json.createObjectNode().put("jobId", UUID.randomUUID().toString()).put("operation", "钻孔")
            .put("mode", mode).put("revision", 3).put("batch", "B1").put("piece", "01")
            .put("requestId", UUID.randomUUID().toString());
        var points = body.putArray("points");
        boolean split = "hole".equals(mode);
        var holes = List.of("hole-0-of-1", "hole-1-of-2");
        for (int i = 0; i < holes.size(); i++)
        {
            String hole = holes.get(i);
            var point = points.addObject().put("itemId", HOLE).put("positionId", HOLE + "/" + hole)
                .put("key", key(HOLE, split ? hole : null)).put("number", split ? 11 + i : 11)
                .put("signature", "diameter").put("change", holeChange);
            point.putObject("design").put("drawingId", DRAWING).put("part", "flange").put("ruleVersion", "flange-section/1")
                .put("featureId", "holes").put("dimensionId", "hole-dimension").put("name", "通孔直径")
                .put("positionLabel", "通孔 " + (i + 1)).put("statement", "2×通孔 Ø18 mm").put("unit", "mm")
                .put("nominal", 18).put("lowerLimit", 17.99).put("upperLimit", 18.01).put("cadValue", 18).put("handle", "90");
        }
        var pitch = points.addObject().put("itemId", PITCH).put("positionId", PITCH + "/group").put("key", key(PITCH, null))
            .put("number", 2).put("signature", "pitch").put("change", pitchChange);
        pitch.putObject("design").put("drawingId", DRAWING).put("part", "flange").put("ruleVersion", "flange-section/1")
            .put("featureId", "holes").put("dimensionId", "pitch-dimension").put("name", "=2+3")
            .put("positionLabel", "孔组").put("statement", "分度圆 Ø150 mm").put("unit", "mm")
            .put("nominal", 150).putNull("lowerLimit").putNull("upperLimit").put("cadValue", 150).put("handle", "81");
        return body;
    }

    private ObjectNode plan(JsonNode report)
    {
        var plan = json.createObjectNode();
        var rows = plan.putArray("rows");
        var numbers = new HashSet<Integer>();
        for (JsonNode point : report.get("points"))
        {
            if (!numbers.add(point.get("number").intValue())) continue;
            var row = rows.addObject().put("locked", false).put("retired", false);
            for (String field : List.of("number", "key", "signature")) row.set(field, point.get(field));
            row.putArray("center").add(20 * rows.size()).add(50);
        }
        return plan;
    }

    private void retire(ObjectNode plan, int number, String key)
    {
        plan.withArray("rows").addObject().put("number", number).put("key", key).put("signature", "old")
            .put("locked", false).put("retired", true).putNull("center");
    }

    private XSSFWorkbook export(ObjectNode body, ObjectNode plan, Map<String, JsonNode> records) throws IOException
    {
        var request = DrawingReportRequest.create(body);
        DrawingReportSnapshot.verifyPlan(json, plan.get("rows"), request);
        byte[] bytes = DrawingReportWorkbook.write(body, request.points(), records, plan);
        return new XSSFWorkbook(new ByteArrayInputStream(bytes));
    }

    private void checkRow(Sheet sheet, int index, String... expected)
    {
        var row = sheet.getRow(index);
        assertEquals(expected.length, row.getLastCellNum());
        for (int i = 0; i < expected.length; i++)
        {
            assertEquals(CellType.STRING, row.getCell(i).getCellType());
            assertEquals(expected[i], row.getCell(i).getStringCellValue());
        }
    }

    @Test
    void listsEachChangedNumberOnceWithoutCollapsingMeasuredAndUnmeasuredPoints() throws IOException
    {
        var body = report("group", "recheck", "new");
        var plan = plan(body);
        String retired = DRAWING + "/g2/holeDiameter";
        retire(plan, 3, key(retired, null));
        var record = json.createObjectNode().put("reason", "RULE_PENDING");
        record.putObject("input").putObject("reading").put("kind", "NUMBER").put("value", "+18.0010");
        var records = Map.<String, JsonNode>of(DrawingReportRequest.pointKey(body.at("/points/0")), record);
        try (var book = export(body, plan, records))
        {
            assertEquals(2, book.getNumberOfSheets());
            var sheet = book.getSheetAt(0);
            assertEquals("检验作业表", sheet.getSheetName());
            assertTrue(sheet.getRow(0).getCell(0).getStringCellValue().contains("内置草稿，待审核"));
            assertEquals(7, sheet.getLastRowNum());
            assertEquals("+18.0010", sheet.getRow(5).getCell(9).getStringCellValue());
            assertEquals("待复核", sheet.getRow(5).getCell(10).getStringCellValue());
            assertEquals("待复验", sheet.getRow(5).getCell(11).getStringCellValue());
            assertEquals("判定规则待签核", sheet.getRow(5).getCell(12).getStringCellValue());
            assertEquals("未测", sheet.getRow(6).getCell(10).getStringCellValue());
            assertEquals(0.02, sheet.getRow(6).getCell(32).getNumericCellValue());
            assertEquals("02", sheet.getRow(7).getCell(0).getStringCellValue());
            var changes = book.getSheet("改版清单");
            assertEquals(3, changes.getLastRowNum());
            checkRow(changes, 0, "显示号", "变更", "检验特性", "特性 ID");
            checkRow(changes, 1, "02", "新增", "=2+3", PITCH);
            checkRow(changes, 2, "03", "停用", "", retired);
            checkRow(changes, 3, "11", "待复验", "通孔直径", HOLE);
        }
    }

    @Test
    void keepsDistinctHoleNumbersAndResolvesRetiredNameOnlyForTheSameItem() throws IOException
    {
        var body = report("hole", "new", "same");
        var plan = plan(body);
        retire(plan, 1, key(HOLE, "hole-1-of-4"));
        try (var book = export(body, plan, Map.of()))
        {
            var changes = book.getSheet("改版清单");
            assertEquals(3, changes.getLastRowNum());
            checkRow(changes, 1, "01", "停用", "通孔直径", HOLE);
            checkRow(changes, 2, "11", "新增", "通孔直径", HOLE);
            checkRow(changes, 3, "12", "新增", "通孔直径", HOLE);
        }
    }

    @Test
    void includesRetirementsAloneEvenWithOpaqueLegacyKeys() throws IOException
    {
        var body = report("group", "same", "same");
        var plan = plan(body);
        retire(plan, 200, "old");
        retire(plan, 8, "[broken");
        try (var book = export(body, plan, Map.of()))
        {
            var changes = book.getSheet("改版清单");
            assertEquals(2, changes.getLastRowNum());
            checkRow(changes, 1, "08", "停用", "", "");
            checkRow(changes, 2, "200", "停用", "", "");
        }
    }

    @Test
    void omitsChangeSheetForInitialAndUnchangedReportsWithOrWithoutArchivedLayout() throws IOException
    {
        for (String change : List.of("initial", "same"))
        {
            var body = report("group", change, change);
            byte[] bytes = DrawingReportWorkbook.write(body, body.get("points"), Map.of());
            try (var archived = export(body, plan(body), Map.of());
                 var legacy = new XSSFWorkbook(new ByteArrayInputStream(bytes)))
            {
                assertEquals(1, archived.getNumberOfSheets());
                assertEquals(1, legacy.getNumberOfSheets());
                assertEquals("检验作业表", legacy.getSheetName(0));
            }
        }
    }
}
