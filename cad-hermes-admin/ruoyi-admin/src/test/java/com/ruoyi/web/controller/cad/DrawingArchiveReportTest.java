package com.ruoyi.web.controller.cad;

import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 首份报告无历史草稿和实测记录，按图版归档独立核对标注和测点。
 * @author wwj
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class DrawingArchiveReportTest extends DrawingReportHttpFixture
{
    private static final String REPORTS = "/cad/desktop/reports";
    private static final String LEFT = "stem-detail-1-centerHole";
    private static final String RIGHT = "stem-detail-3-centerHole";
    private static final String BOUNDARY = "----CadDrawingArchiveBoundary";

    @BeforeAll
    void prepareArchiveTable()
    {
        jdbc.execute("alter table cad_desktop_drawing_archive alter column created_at set default current_timestamp(3)");
        jdbc.execute("alter table cad_desktop_drawing_archive alter column id set not null");
        jdbc.execute("alter table cad_desktop_drawing_archive add primary key (id)");
        jdbc.execute("alter table cad_desktop_drawing_archive add (name varchar(255),dwg blob,pdf blob,geometry clob)");
    }

    @Override
    @BeforeEach
    void archiveVersion()
    {
        // 图版主记录和检验清单均由归档接口写入。
        job = UUID.randomUUID().toString();
    }

    @Test
    void rejectsSwappedHandlesOfEqualCenterHoleDiametersOnFirstExport() throws Exception
    {
        var original = centerHoles(LEFT, RIGHT);
        archive(original, true, 200);
        // 六项轴段尺寸后，左右端各五项，首项均为 Ø2.5。
        var swapped = swapHandles(original, 6, 11);
        rejectFirstExport(saveBalloons(swapped, "group"), 16);
    }

    @Test
    void rejectsOmittingAnEntireCenterHoleAndItsBalloonsOnFirstExport() throws Exception
    {
        archive(centerHoles(LEFT, RIGHT), true, 200);
        rejectFirstExport(saveBalloons(centerHoles(LEFT), "group"), 11);
    }

    @Test
    void rejectsSwappedTaperPinHandlesAcrossAllHolesOnFirstExport() throws Exception
    {
        var original = taperPin();
        archive(original, true, 200);
        rejectFirstExport(saveBalloons(swapHandles(original, 0, 1), "hole"), 4);
    }

    @Test
    void rejectsRemovingAllOtherDiameterPointsAndBalloonsOnFirstExport() throws Exception
    {
        var original = taperPin();
        archive(original, true, 200);
        original.withArray("items").remove(1);
        rejectFirstExport(saveBalloons(original, "hole"), 2);
    }

    @Test
    void rejectsRemovingOtherDiameterAndRelabelingDatumAsThroughHoles() throws Exception
    {
        archive(taperPin(), true, 200);
        rejectFirstExport(saveBalloons(throughHoles(), "hole"), 2);
    }

    @Test
    void acceptsFirstExportInArchiveOrder() throws Exception
    {
        var original = taperPin();
        archive(original, true, 200);
        assertExport(saveBalloons(original, "hole"), 4);
    }

    @Test
    void acceptsFirstExportWithReversedItemsAndPositions() throws Exception
    {
        var original = taperPin();
        archive(original, true, 200);
        var report = saveBalloons(original, "hole");
        var ordered = report.get("points");
        var reversed = report.putArray("points");
        for (int i = ordered.size() - 1; i >= 0; i--) reversed.add(ordered.get(i));
        assertExport(report, 4);
    }

    @Test
    void retriesSameArchiveButRejectsChangedOrRemovedInspectionAndKeepsOriginal() throws Exception
    {
        var original = centerHoles(LEFT, RIGHT);
        archive(original, true, 200);
        archive(original, true, 200);
        archive(swapHandles(original, 6, 11), true, 409);
        archive(null, true, 409);
        archive(original, true, 200);
        assertExport(saveBalloons(original, "group"), 16);
    }

    @Test
    void legacyPdfStillExportsWithoutAcquiringAnInspection() throws Exception
    {
        archive(null, true, 200);
        archive(null, true, 200);
        archive(taperPin(), true, 409);
        assertExport(saveBalloons(throughHoles(), "hole"), 2);
        assertEquals(0, inspectionCount());
    }

    @Test
    void onlyLegacyUploadCanUseAGeometryPreview() throws Exception
    {
        archive(taperPin(), false, 400);
        assertNoArchive();
        archive(null, false, 200);
        assertEquals(0, inspectionCount());
    }

    @Test
    void rejectsAnInspectionFromAnotherVersionBeforeArchiving() throws Exception
    {
        archive(taperPin().put("jobId", UUID.randomUUID().toString()), true, 400);
        assertNoArchive();
        archive(taperPin(), true, 200);
    }

    @Test
    void rollsBackDrawingWhenInspectionInsertFailsAndAllowsRetry() throws Exception
    {
        jdbc.execute("alter table cad_drawing_inspection_archive add constraint fail_inspection check (job_id <> '" + job + "')");
        try
        {
            var failed = upload(taperPin(), true);
            assertEquals(500, json.readTree(failed.body()).path("code").asInt());
            assertNoArchive();
        }
        finally
        {
            jdbc.execute("alter table cad_drawing_inspection_archive drop constraint fail_inspection");
        }
        archive(taperPin(), true, 200);
    }

    private int inspectionCount()
    {
        return jdbc.queryForObject("select count(*) from cad_drawing_inspection_archive where job_id=?", Integer.class, job);
    }

    private void assertNoArchive()
    {
        assertEquals(0, jdbc.queryForObject("select count(*) from cad_desktop_drawing_archive where id=?", Integer.class, job));
        assertEquals(0, inspectionCount());
    }

    private static String part(String field, String filename, String type, String value)
    {
        String disposition = "Content-Disposition: form-data; name=\"" + field + "\"";
        if (filename != null) disposition += "; filename=\"" + filename + "\"";
        return "--" + BOUNDARY + "\r\n" + disposition + "\r\nContent-Type: " + type + "\r\n\r\n" + value + "\r\n";
    }

    private HttpResponse<byte[]> upload(ObjectNode inspection, boolean pdf) throws Exception
    {
        String body = part("name", null, "text/plain", "drawing.dwg")
            + part("dwg", "drawing.dwg", "application/octet-stream", "AC1032-drawing");
        body += pdf ? part("pdf", "drawing.pdf", "application/pdf", "%PDF-1.7")
            : part("geometry", null, "text/plain", "[{\"type\":\"circle\",\"center\":[0,0],\"radius\":10}]");
        if (inspection != null) body += part("inspection", "inspection.json", "application/json", inspection.toString());
        body += "--" + BOUNDARY + "--\r\n";
        return send("/cad/desktop/drawing-archive/" + job, "multipart/form-data; boundary=" + BOUNDARY,
            HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8));
    }

    private void archive(ObjectNode inspection, boolean pdf, int status) throws Exception
    {
        var response = upload(inspection, pdf);
        assertEquals(status, response.statusCode(), () -> new String(response.body(), StandardCharsets.UTF_8));
        if (status != 200) return;
        var receipt = json.readTree(response.body());
        assertEquals(200, receipt.path("code").asInt(), receipt::toString);
        var flag = receipt.at("/data/inspectionArchived");
        if (inspection == null) assertTrue(flag.isMissingNode());
        else
        {
            assertTrue(flag.isBoolean() && flag.booleanValue(), receipt::toString);
            assertEquals(1, inspectionCount());
        }
    }

    private ObjectNode manifest()
    {
        return json.createObjectNode().put("schemaVersion", 1).put("jobId", job);
    }

    private void item(ArrayNode items, String key, String feature, String dimension, String name, double nominal)
    {
        String id = DRAWING + "/" + key;
        boolean flange = "holes".equals(feature);
        var item = items.addObject().put("itemId", id);
        item.putObject("design").put("drawingId", DRAWING).put("part", flange ? "flange" : "stem")
            .put("ruleVersion", flange ? "flange-section/1" : "stem-machining/1")
            .put("featureId", feature).put("dimensionId", dimension).put("name", name)
            .put("statement", name + " " + nominal + " mm").put("unit", "mm").put("nominal", nominal)
            .putNull("lowerLimit").putNull("upperLimit").put("cadValue", Math.nextUp(nominal))
            .put("handle", Integer.toHexString(160 + items.size()));
        var positions = item.putArray("positions");
        if (flange)
        {
            positions.addObject().put("id", id + "/hole-0-of-1").put("label", "孔 1");
            positions.addObject().put("id", id + "/hole-1-of-2").put("label", "孔 2");
        }
        else positions.addObject().put("id", id + "/" + feature).put("label", name);
    }

    private ObjectNode centerHoles(String... ends)
    {
        var source = manifest();
        var items = source.putArray("items");
        for (int i = 1; i <= 3; i++)
        {
            String feature = "segment-" + i;
            String name = "轴段 " + i;
            item(items, feature + "-length", feature, feature + "-length", name + "长度", 20 + i);
            item(items, feature + "-diameter", feature, feature + "-diameter", name + "轴径", 12 + i);
        }
        for (String end : ends)
        {
            item(items, end + "/diameter", end, end + "-diameter-dimension", "中心孔小径", 2.5);
            item(items, end + "/outerDiameter", end, end + "-outerDiameter-dimension", "保护锥大径", 8);
            item(items, end + "/seatDiameter", end, end + "-seatDiameter-dimension", "工作锥大径", 6.3);
            item(items, end + "/depth", end, end + "-depth-dimension", "端面至圆柱末端深度", 7);
            item(items, end + "/tipDepth", end, end + "-tipDepth-dimension", "钻尖深度", 0.75);
        }
        return source;
    }

    private ObjectNode taperPin()
    {
        var source = manifest();
        var items = source.putArray("items");
        item(items, "holeDiameter", "holes", "hole-dimension", "锥销孔小端直径", 3);
        item(items, "taperPin.otherDiameter", "holes", "taper-other-dimension", "锥销孔大端直径", 3 + 16.0 / 30);
        return source;
    }

    private ObjectNode throughHoles()
    {
        var source = manifest();
        item(source.putArray("items"), "holeDiameter", "holes", "hole-dimension", "通孔直径", 3);
        return source;
    }

    private ObjectNode swapHandles(ObjectNode original, int first, int second)
    {
        var changed = original.deepCopy();
        var left = changed.withObject("/items/" + first + "/design");
        var right = changed.withObject("/items/" + second + "/design");
        var handle = left.get("handle");
        assertNotEquals(handle, right.get("handle"));
        left.set("handle", right.get("handle"));
        right.set("handle", handle);
        return changed;
    }

    private ObjectNode saveBalloons(ObjectNode source, String mode) throws Exception
    {
        var target = json.createObjectNode().put("jobId", job).put("mode", mode).put("operation", "钻孔");
        var layout = target.deepCopy().put("revision", 0).put("requestId", UUID.randomUUID().toString());
        var rows = layout.putArray("rows");
        var request = target.put("requestId", UUID.randomUUID().toString()).put("batch", "B1").put("piece", "01");
        var points = request.putArray("points");
        for (JsonNode item : source.get("items"))
        {
            String id = item.get("itemId").stringValue();
            for (JsonNode position : item.get("positions"))
            {
                String positionId = position.get("id").stringValue();
                String hole = "hole".equals(mode) ? positionId.substring(id.length() + 1) : null;
                String key = json.writeValueAsString(new String[] { id, hole });
                int number = rows.size() + 1;
                var identity = json.createObjectNode().put("key", key).put("number", number).put("signature", "dim-" + number);
                var row = identity.deepCopy().put("retired", false).put("locked", true);
                row.putArray("center").add(20 * number).add(80);
                rows.add(row);
                var point = identity.put("itemId", id).put("positionId", positionId).put("change", "initial");
                var design = ((ObjectNode) item.get("design")).deepCopy();
                design.set("positionLabel", position.get("label"));
                point.set("design", design);
                points.add(point);
            }
        }
        var saved = post("/cad/desktop/balloons", layout, 200);
        assertEquals(points.size(), saved.get("rows").size());
        return request.set("revision", saved.get("revision"));
    }

    private void rejectFirstExport(ObjectNode request, int count) throws Exception
    {
        assertEquals(count, request.get("points").size());
        var error = postBody(REPORTS, request, 409);
        assertEquals("INSPECTION_MISMATCH", error.path("reason").stringValue());
        assertEquals(0, jdbc.queryForObject("select count(*) from cad_drawing_report where job_id=?", Integer.class, job));
    }

    private void assertExport(ObjectNode request, int count) throws Exception
    {
        var result = post(REPORTS, request, 200);
        assertEquals(count, result.get("pointCount").asInt());
        assertEquals(0, result.get("measuredCount").asInt());
    }
}
