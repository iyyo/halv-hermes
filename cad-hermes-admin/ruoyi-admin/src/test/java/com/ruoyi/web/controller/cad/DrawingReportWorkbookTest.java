package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.usermodel.FormulaEvaluator;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** @author wwj */
class DrawingReportWorkbookTest
{
    private static final String DRAWING = "71b2e9fc-9ab4-4c30-87ab-665d0eab40f2";
    private final JsonMapper json = new JsonMapper();

    private ObjectNode draft(int count)
    {
        var body = json.createObjectNode().put("jobId", UUID.randomUUID().toString()).put("operation", "精车")
            .put("mode", "group").put("revision", 3).put("batch", "B1").put("piece", "01")
            .put("requestId", UUID.randomUUID().toString());
        var points = body.putArray("points");
        for (int i = 1; i <= count; i++)
        {
            String feature = "segment-" + i;
            String dimension = feature + "-diameter";
            String item = DRAWING + "/" + dimension;
            var point = points.addObject().put("itemId", item).put("positionId", item + "/" + feature)
                .put("key", json.writeValueAsString(new String[] { item, null })).put("number", i)
                .put("signature", "diameter-" + i).put("change", "recheck");
            point.putObject("design").put("drawingId", DRAWING).put("part", "stem").put("ruleVersion", "stem-profile/1")
                .put("featureId", feature).put("dimensionId", dimension).put("name", "轴段 " + i + "轴径")
                .put("positionLabel", "轴段 " + i).put("statement", "Ø40 k6").put("unit", "mm")
                .put("nominal", 40).put("lowerLimit", 40.002).put("upperLimit", 40.018)
                .put("cadValue", 40).put("handle", Integer.toHexString(i));
        }
        return body;
    }

    private XSSFWorkbook export(ObjectNode body, Map<String, JsonNode> records) throws IOException
    {
        var report = DrawingReportRequest.create(body);
        var meta = body.deepCopy().put("id", UUID.randomUUID().toString())
            .put("pointCount", report.points().size()).put("measuredCount", records.size());
        return new XSSFWorkbook(new ByteArrayInputStream(DrawingReportWorkbook.write(meta, report.points(), records)));
    }

    private void checkTolerance(FormulaEvaluator evaluator, Row row, BigDecimal expected)
    {
        var cell = row.getCell(32);
        assertEquals(CellType.FORMULA, cell.getCellType());
        assertEquals(CellType.NUMERIC, cell.getCachedFormulaResultType());
        assertEquals(expected.doubleValue(), cell.getNumericCellValue());
        var result = evaluator.evaluate(cell);
        assertEquals(CellType.NUMERIC, result.getCellType());
        assertEquals(expected.doubleValue(), result.getNumberValue());
    }

    @Test
    void verifiesK6ByMicrometresBeforeAndAfterStreamingFlushAndRecalculatesEditedLimit() throws IOException
    {
        var body = draft(105);
        body.withObject("/points/104/design").put("lowerLimit", 39.9).put("upperLimit", 40.05);
        try (var book = export(body, Map.of()))
        {
            var sheet = book.getSheetAt(0);
            assertEquals(109, sheet.getLastRowNum());
            assertTrue(sheet.getRow(2).getCell(0).getStringCellValue().endsWith(body.get("jobId").stringValue()));
            assertTrue(sheet.getRow(3).getCell(0).getStringCellValue().endsWith("修订  3"));
            assertEquals("公差（同行单位）", sheet.getRow(4).getCell(32).getStringCellValue());
            var first = sheet.getRow(5);
            assertEquals(DRAWING, first.getCell(23).getStringCellValue());
            assertEquals("mm", first.getCell(4).getStringCellValue());
            assertEquals("40", first.getCell(5).getStringCellValue());
            assertEquals(BigDecimal.valueOf(40000 + 2, 3).toPlainString(), first.getCell(6).getStringCellValue());
            assertEquals(BigDecimal.valueOf(40000 + 18, 3).toPlainString(), first.getCell(7).getStringCellValue());
            var evaluator = book.getCreationHelper().createFormulaEvaluator();
            for (int i = 5; i < 109; i++) checkTolerance(evaluator, sheet.getRow(i), BigDecimal.valueOf(18 - 2, 3));
            checkTolerance(evaluator, sheet.getRow(109), new BigDecimal("0.15"));
            first.getCell(7).setCellValue("40.021");
            evaluator.notifyUpdateCell(first.getCell(7));
            assertEquals(0.019, evaluator.evaluate(first.getCell(32)).getNumberValue());
            assertEquals(0.016, first.getCell(32).getNumericCellValue());
            first.getCell(6).setBlank();
            evaluator.notifyUpdateCell(first.getCell(6));
            assertEquals("", evaluator.evaluate(first.getCell(32)).getStringValue());
        }
    }

    @Test
    void calculatesEachToleranceInItsOwnUnitWithoutApplyingMillimetreConversionTwice() throws IOException
    {
        var body = draft(3);
        String square = "stem-detail-1-square";
        var angle = body.withObject("/points/1");
        String angleId = DRAWING + "/" + square + "/angleDegrees";
        angle.put("itemId", angleId).put("positionId", angleId + "/" + square)
            .put("key", json.writeValueAsString(new String[] { angleId, null }));
        angle.withObject("design").put("featureId", square).put("dimensionId", square + "-note-1")
            .put("name", "方头转角").put("statement", "转角 0°").put("unit", "°").put("nominal", 0)
            .put("lowerLimit", -0.25).put("upperLimit", 0.25).putNull("cadValue").putNull("handle");
        var surface = body.withObject("/points/2");
        String roughnessId = DRAWING + "/segment-3-roughness";
        surface.put("itemId", roughnessId).put("positionId", roughnessId + "/segment-3")
            .put("key", json.writeValueAsString(new String[] { roughnessId, null }));
        surface.withObject("design").put("dimensionId", "segment-3-roughness").put("name", "外圆粗糙度")
            .put("statement", "Ra 1.6 μm").put("unit", "μm").put("nominal", 1.6).put("cadValue", 1.6)
            .put("lowerLimit", 0.8).put("upperLimit", 1.6);
        try (var book = export(body, Map.of()))
        {
            var evaluator = book.getCreationHelper().createFormulaEvaluator();
            var sheet = book.getSheetAt(0);
            assertEquals("°", sheet.getRow(6).getCell(4).getStringCellValue());
            assertEquals("μm", sheet.getRow(7).getCell(4).getStringCellValue());
            checkTolerance(evaluator, sheet.getRow(5), new BigDecimal("0.016"));
            checkTolerance(evaluator, sheet.getRow(6), new BigDecimal("0.50"));
            checkTolerance(evaluator, sheet.getRow(7), new BigDecimal("0.8"));
        }
    }

    @Test
    void leavesAbsentBoundsEmptyAndNeverTreatsUntrustedTextAsFormula() throws IOException
    {
        var body = draft(4);
        body.withObject("/points/0/design").putNull("lowerLimit").putNull("upperLimit").put("statement", "=2+3");
        body.withObject("/points/1/design").putNull("lowerLimit");
        body.withObject("/points/2/design").putNull("upperLimit");
        body.withObject("/points/3/design").put("lowerLimit", 40).put("upperLimit", 40);
        try (var book = export(body, Map.of()))
        {
            var sheet = book.getSheetAt(0);
            assertEquals("=2+3", sheet.getRow(5).getCell(3).getStringCellValue());
            for (int i = 5; i < 8; i++)
            {
                var row = sheet.getRow(i);
                assertEquals(CellType.BLANK, row.getCell(32).getCellType());
                assertEquals("未测", row.getCell(10).getStringCellValue());
                assertEquals("", row.getCell(9).getStringCellValue());
                assertEquals("", row.getCell(31).getStringCellValue());
            }
            checkTolerance(book.getCreationHelper().createFormulaEvaluator(), sheet.getRow(8), BigDecimal.ZERO);
        }
    }

    @Test
    void rejectsReversedLimitsOrAnInconsistentUnitWithoutRejectingOffsetToleranceBands()
    {
        var body = draft(1);
        var design = body.withObject("/points/0/design");
        for (String wrong : List.of("°", "cm", "μm"))
        {
            design.put("unit", wrong);
            assertEquals(HttpStatus.BAD_REQUEST, assertThrows(ResponseStatusException.class,
                () -> DrawingReportRequest.create(body)).getStatusCode());
        }
        design.put("unit", "mm").put("upperLimit", 40.001);
        assertEquals(HttpStatus.BAD_REQUEST, assertThrows(ResponseStatusException.class,
            () -> DrawingReportRequest.create(body)).getStatusCode());
        design.put("upperLimit", 40.018);
        assertEquals(1, DrawingReportRequest.create(body).points().size());
    }
}
