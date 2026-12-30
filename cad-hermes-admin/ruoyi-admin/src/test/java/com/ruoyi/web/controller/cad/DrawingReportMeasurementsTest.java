package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.sql.SQLException;
import java.sql.Types;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.UUID;
import javax.sql.rowset.RowSetMetaDataImpl;
import javax.sql.rowset.RowSetProvider;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowCallbackHandler;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** @author wwj */
class DrawingReportMeasurementsTest
{
    private static final String JOB = "2677c386-8414-4659-a11e-afe289db217b";
    private static final String DRAWING = "71b2e9fc-9ab4-4c30-87ab-665d0eab40f2";
    private static final String ITEM = DRAWING + "/holeDiameter";
    private static final LocalDateTime SINCE = LocalDateTime.of(2026, 10, 1, 0, 0);
    private final JsonMapper json = new JsonMapper();
    private final DrawingReportRequest.Create request = report();
    private final DrawingReportService.Access access = new DrawingReportService.Access(
        new DrawingFeedbackService.Member(11, 42, SINCE), "device", request.target());
    private final Readings jdbc = new Readings();

    private DrawingReportRequest.Create report()
    {
        var body = json.createObjectNode().put("jobId", JOB).put("operation", "终检").put("mode", "group")
            .put("revision", 2).put("piece", "01").put("batch", "B1").put("requestId", UUID.randomUUID().toString());
        var points = body.putArray("points");
        for (String hole : List.of("hole-0-of-1", "hole-1-of-3", "hole-2-of-3"))
        {
            var point = points.addObject().put("itemId", ITEM).put("positionId", ITEM + "/" + hole)
                .put("key", json.writeValueAsString(new String[] { ITEM, null })).put("number", 1)
                .put("signature", "hole-1").put("change", "initial");
            point.putObject("design").put("drawingId", DRAWING).put("part", "flange")
                .put("ruleVersion", "flange-section/1").put("featureId", "holes").put("dimensionId", "hole-dimension")
                .put("name", "孔径").put("positionLabel", hole).put("statement", "Ø8 mm").put("unit", "mm")
                .put("nominal", 8).putNull("lowerLimit").putNull("upperLimit").put("cadValue", 8).put("handle", "13");
        }
        return DrawingReportRequest.create(body);
    }

    private ObjectNode reading(int index, String id, String previous, String value)
    {
        var point = request.points().get(index);
        var row = json.createObjectNode().put("id", id).put("previous_id", previous).put("job_id", JOB)
            .put("request_id", UUID.randomUUID().toString()).put("user_id", "42").put("recorded_ms", "1000")
            .put("operation_name", "终检").put("batch_no", "B1").put("piece_no", "01").put("item_id", ITEM)
            .put("position_id", point.get("positionId").stringValue()).put("reason", "RULE_PENDING")
            .put("design_json", json.writeValueAsString(point.get("design")));
        var input = json.createObjectNode().put("instrument", "内径千分尺").put("gaugeId", "G01");
        input.putObject("reading").put("kind", "NUMBER").put("value", value);
        return row.put("input_json", json.writeValueAsString(input));
    }

    @Test
    void exportsDirectPreviousReadingAndIdsSeparatelyFromLatestFirstAndUnmeasuredPoints() throws IOException
    {
        jdbc.latest.add(reading(1, "first", null, "8.0010"));
        jdbc.latest.add(reading(0, "third", "second", "+8.0030").put("reason", "EXPIRED"));
        jdbc.latest.add(reading(2, "other", null, "7.012").put("batch_no", "b1"));
        jdbc.previous.add(reading(0, "second", "original", "8.0020"));
        var records = DrawingReportMeasurements.load(jdbc, json, access, request);
        assertEquals(2, records.size());
        assertEquals(2, jdbc.calls);
        var meta = json.createObjectNode().put("mode", "group").put("pointCount", 3).put("measuredCount", 2);
        byte[] bytes = DrawingReportWorkbook.write(meta, request.points(), records);
        try (var book = new XSSFWorkbook(new ByteArrayInputStream(bytes)))
        {
            var sheet = book.getSheetAt(0);
            var retested = sheet.getRow(5);
            assertEquals("上次实测读数", sheet.getRow(4).getCell(31).getStringCellValue());
            assertEquals("+8.0030", retested.getCell(9).getStringCellValue());
            assertEquals("待复核", retested.getCell(10).getStringCellValue());
            assertEquals("量具已过期", retested.getCell(12).getStringCellValue());
            assertEquals("G01", retested.getCell(16).getStringCellValue());
            assertEquals("third", retested.getCell(21).getStringCellValue());
            assertEquals("second", retested.getCell(22).getStringCellValue());
            assertEquals("8.0020", retested.getCell(31).getStringCellValue());
            assertEquals("8.0010", sheet.getRow(6).getCell(9).getStringCellValue());
            assertEquals("", sheet.getRow(6).getCell(31).getStringCellValue());
            assertEquals("未测", sheet.getRow(7).getCell(10).getStringCellValue());
            assertEquals("", sheet.getRow(7).getCell(31).getStringCellValue());
        }
    }

    @Test
    void distinguishesGaugeReadingsAcrossRetest() throws IOException
    {
        jdbc.latest.add(reading(0, "second", "first", "").put("input_json",
            "{\"reading\":{\"kind\":\"GAUGE\",\"go\":true,\"noGo\":false}}"));
        jdbc.latest.add(reading(1, "next", "prior", "8.00"));
        jdbc.previous.add(reading(1, "prior", null, "8.01"));
        jdbc.previous.add(reading(0, "first", null, "").put("input_json",
            "{\"reading\":{\"kind\":\"GAUGE\",\"go\":false,\"noGo\":true}}"));
        var records = DrawingReportMeasurements.load(jdbc, json, access, request);
        assertEquals(2, jdbc.calls);
        var meta = json.createObjectNode().put("mode", "group");
        try (var book = new XSSFWorkbook(new ByteArrayInputStream(DrawingReportWorkbook.write(meta, request.points(), records))))
        {
            var row = book.getSheetAt(0).getRow(5);
            assertEquals("通端 通过 · 止端 不通过", row.getCell(9).getStringCellValue());
            assertEquals("通端 不通过 · 止端 通过", row.getCell(31).getStringCellValue());
            assertEquals("待复核", row.getCell(10).getStringCellValue());
            assertEquals("8.01", book.getSheetAt(0).getRow(6).getCell(31).getStringCellValue());
        }
    }

    private void conflict()
    {
        var error = assertThrows(ResponseStatusException.class,
            () -> DrawingReportMeasurements.load(jdbc, json, access, request));
        assertEquals(HttpStatus.CONFLICT, error.getStatusCode());
    }

    @Test
    void rejectsDanglingSelfReferencingCrossVersionOrCrossPointRetests()
    {
        jdbc.latest.add(reading(0, "new", "old", "8.003"));
        conflict();
        var old = reading(0, "old", null, "8.002");
        for (var invalid : List.of(old.deepCopy().put("job_id", DRAWING), old.deepCopy().put("id", "unrelated"),
            old.deepCopy().put("piece_no", "02"), old.deepCopy().put("operation_name", "初检"),
            old.deepCopy().put("design_json", "{}"), reading(1, "old", null, "8.002")))
        {
            jdbc.previous.clear();
            jdbc.previous.add(invalid);
            conflict();
        }
        jdbc.latest.get(0).put("id", "old");
        jdbc.previous.set(0, old);
        conflict();
    }

    @Test
    void rejectsDuplicateAndOrphanReadingsEvenWhenCountsAreBelowPointCount()
    {
        jdbc.latest.add(reading(0, "first", null, "8.001"));
        jdbc.latest.add(reading(0, "duplicate", null, "8.002"));
        conflict();
        jdbc.latest.get(1).put("position_id", ITEM + "/hole-1-of-4");
        conflict();
        jdbc.latest.remove(1);
        jdbc.latest.get(0).put("design_json", "{}");
        conflict();
        assertEquals(3, jdbc.calls);
    }

    // 仅向真实的行映射器供给内存行，不创建数据源。
    private static final class Readings extends JdbcTemplate
    {
        final List<ObjectNode> latest = new ArrayList<>();
        final List<ObjectNode> previous = new ArrayList<>();
        int calls;

        @Override
        public void query(String sql, RowCallbackHandler callback, Object... args)
        {
            calls++;
            boolean current = sql.contains("max(event_id)");
            assertEquals(List.of(11L, 42L, "device", JOB, SINCE), Arrays.asList(args).subList(0, 5));
            assertEquals(sql.chars().filter(c -> c == '?').count(), args.length);
            if (current) assertEquals(List.of("终检", "B1", "01"), Arrays.asList(args).subList(5, 8));
            else
            {
                assertTrue(sql.contains("and id in ("));
                var ids = new HashSet<String>();
                for (var record : latest)
                    if (record.hasNonNull("previous_id")) ids.add(record.get("previous_id").stringValue());
                assertEquals(ids, new HashSet<>(Arrays.asList(args).subList(5, args.length)));
            }
            for (var record : current ? latest : previous) send(callback, record);
        }

        private static void send(RowCallbackHandler callback, ObjectNode record)
        {
            try (var row = RowSetProvider.newFactory().createCachedRowSet())
            {
                var columns = new ArrayList<>(record.propertyNames());
                var meta = new RowSetMetaDataImpl();
                meta.setColumnCount(columns.size());
                for (int i = 0; i < columns.size(); i++)
                {
                    meta.setColumnName(i + 1, columns.get(i));
                    meta.setColumnType(i + 1, Types.VARCHAR);
                }
                row.setMetaData(meta);
                row.moveToInsertRow();
                for (String column : columns) row.updateString(column, record.get(column).stringValue(null));
                row.insertRow();
                row.moveToCurrentRow();
                assertTrue(row.next());
                callback.processRow(row);
            }
            catch (SQLException error)
            {
                throw new AssertionError(error);
            }
        }
    }
}
