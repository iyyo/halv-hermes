package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.math.BigDecimal;
import java.util.Map;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;
import static org.junit.jupiter.api.Assertions.assertEquals;

/** @author wwj */
class DrawingThreadReportTest
{
    private static final String THREAD = "stem-detail-3-thread-";

    @Test
    void removesOnlyThreadRoundoffInCadColumn() throws IOException
    {
        assertReading(THREAD + "drillDiameter-dimension", "6.8", "6.800000000000011", "6.8");
        assertReading(THREAD + "tipDepth-dimension", "1.8", "1.8000000000000114", "1.8");
        assertReading(THREAD + "rootDiameter-dimension", "7.123", "7.122999999999", "7.123");
        assertReading(THREAD + "length-dimension", "14", "14.0000000000011", "14.0000000000011");
        assertReading(THREAD + "drillDepth-dimension", "18.5", "18.50012345", "18.50012345");
        assertReading("segment-3-diameter", "8", "7.99999999999999", "7.99999999999999");
        assertReading(THREAD + "note-1", "1.25", null, "");
    }

    private static void assertReading(String dimension, String nominal, String cad, String expected) throws IOException
    {
        var json = JsonMapper.builder().build();
        var meta = json.createObjectNode().put("mode", "group");
        var points = json.createArrayNode();
        var point = points.addObject().put("itemId", "item").put("positionId", "point")
            .put("number", 1).put("change", "initial");
        var design = point.putObject("design").put("part", "stem").put("unit", "mm")
            .put("dimensionId", dimension).put("nominal", new BigDecimal(nominal));
        if (cad == null) design.putNull("cadValue");
        else design.put("cadValue", new BigDecimal(cad));
        var record = json.createObjectNode().put("reason", "RULE_PENDING");
        record.putObject("input").putObject("reading").put("kind", "NUMBER").put("value", "+6.800000000010");

        byte[] bytes = DrawingReportWorkbook.write(meta, points, Map.of("item\0point", record));
        try (var workbook = new XSSFWorkbook(new ByteArrayInputStream(bytes)))
        {
            var row = workbook.getSheet("检验作业表").getRow(5);
            assertEquals(nominal, row.getCell(5).getStringCellValue(), dimension);
            assertEquals(expected, row.getCell(8).getStringCellValue(), dimension);
            assertEquals("+6.800000000010", row.getCell(9).getStringCellValue(), dimension);
        }
    }
}
