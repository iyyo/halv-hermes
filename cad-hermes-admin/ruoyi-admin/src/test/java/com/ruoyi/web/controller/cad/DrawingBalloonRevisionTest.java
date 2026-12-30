package com.ruoyi.web.controller.cad;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;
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

/** @author wwj */
class DrawingBalloonRevisionTest
{
    private static final String DEVICE = "a".repeat(64);
    private static final String JOB = "2677c386-8414-4659-a11e-afe289db217b";
    private static final String DRAWING = "9e598f61-8956-4733-803e-9518fe03b5a8";
    private final JsonMapper json = new JsonMapper();
    private JdbcTemplate jdbc;
    private DrawingBalloonService balloons;
    private DrawingReportService reports;

    @BeforeEach
    void setup() throws Exception
    {
        jdbc = DrawingFeedbackTest.feedbackDatabase(JOB, DEVICE);
        for (String table : List.of("balloon", "measurement", "report"))
            jdbc.execute(Files.readString(Path.of("../sql/cad_hermes_drawing_" + table + ".sql")));
        var feedback = new DrawingFeedbackService(jdbc, json);
        balloons = new DrawingBalloonService(jdbc, json, feedback);
        reports = new DrawingReportService(jdbc, json, feedback);
    }

    @AfterEach
    void closeDatabase()
    {
        jdbc.execute("shutdown");
    }

    private ObjectNode target()
    {
        return json.createObjectNode().put("jobId", JOB).put("operation", "精加工").put("mode", "group");
    }

    private ObjectNode revision(int revision)
    {
        return target().put("revision", revision).put("requestId", UUID.randomUUID().toString());
    }

    private ObjectNode identity(String feature, int number)
    {
        String item = DRAWING + "/" + feature + "Diameter";
        return json.createObjectNode().put("key", json.writeValueAsString(new String[] { item, null }))
            .put("number", number).put("signature", "sig-" + feature);
    }

    private ObjectNode layout(int revision, int boreX)
    {
        var body = revision(revision);
        var rows = body.putArray("rows");
        var outer = identity("outer", 1).put("locked", true).put("retired", false);
        outer.putArray("center").add(0).add(25);
        var bore = identity("bore", 2).put("locked", false).put("retired", false);
        bore.putArray("center").add((double) boreX).add(25.0);
        rows.add(outer).add(bore);
        return body;
    }

    private ObjectNode report(int revision)
    {
        var body = revision(revision).put("batch", "B1").put("piece", "01");
        var points = body.putArray("points");
        for (String feature : List.of("outer", "bore"))
        {
            String item = DRAWING + "/" + feature + "Diameter";
            var point = identity(feature, points.size() + 1).put("itemId", item)
                .put("positionId", item + "/" + feature).put("change", "initial");
            int diameter = "outer".equals(feature) ? 200 : 80;
            point.putObject("design").put("drawingId", DRAWING).put("part", "flange")
                .put("ruleVersion", "flange-section/1").put("featureId", feature)
                .put("dimensionId", feature + "-dimension").put("name", feature).put("positionLabel", feature)
                .put("statement", "Ø" + diameter).put("unit", "mm").put("nominal", diameter)
                .putNull("lowerLimit").putNull("upperLimit").put("cadValue", diameter).put("handle", "A" + diameter);
            points.add(point);
        }
        return body;
    }

    private void rejectEdit(ObjectNode edit)
    {
        var conflict = assertThrows(ResponseStatusException.class, () -> balloons.save(1, DEVICE, edit));
        assertEquals(HttpStatus.CONFLICT, conflict.getStatusCode());
    }

    @Test
    void retirementPreservesLockedPositionAndSignatureAcrossSavesAndRetry()
    {
        var original = layout(0, 80);
        var saved = balloons.save(1, DEVICE, original);
        var retire = layout(1, 60);
        var outer = retire.withObject("/rows/0").put("retired", true);
        outer.putArray("center").add(0.0).add(25.0);
        var moved = retire.deepCopy();
        moved.withObject("/rows/0").putArray("center").add(10).add(25);
        rejectEdit(moved);
        var unlocked = retire.deepCopy();
        unlocked.withObject("/rows/0").put("locked", false);
        rejectEdit(unlocked);
        var retired = balloons.save(1, DEVICE, retire);
        assertEquals(2, retired.get("revision").intValue());
        var forged = layout(2, 50);
        forged.withObject("/rows/0").put("retired", true).put("signature", "different");
        rejectEdit(forged);
        assertEquals(saved, balloons.save(1, DEVICE, original));
        assertEquals(retired, balloons.read(1, DEVICE, target()));

        var restored = layout(2, 50);
        restored.withObject("/rows/0").putArray("center").add(5).add(25);
        assertEquals(3, balloons.save(1, DEVICE, restored).get("revision").intValue());
    }

    @Test
    void overlappingCentersCanBeSavedAsDraftButCannotBeFrozenInAReport()
    {
        var overlapping = layout(0, 0);
        var retired = identity("removed", 3).put("locked", true).put("retired", true);
        retired.putArray("center").add(0).add(25);
        overlapping.withArray("rows").add(retired);
        var draft = balloons.save(1, DEVICE, overlapping);
        var conflict = assertThrows(ResponseStatusException.class, () -> reports.create(1, DEVICE, report(1)));
        assertEquals(HttpStatus.CONFLICT, conflict.getStatusCode());
        assertEquals(draft, balloons.read(1, DEVICE, target()));
        assertEquals(0, jdbc.queryForObject("select count(*) from cad_drawing_report", Integer.class));

        var adjusted = layout(1, 80);
        adjusted.withArray("rows").add(retired);
        var saved = balloons.save(1, DEVICE, adjusted);
        var meta = reports.create(1, DEVICE, report(2));
        var frozen = reports.read(1, DEVICE, target().set("id", meta.get("id")));
        assertEquals(json.readTree(json.writeValueAsString(saved)), frozen.get("plan"));
        assertEquals(2, meta.get("pointCount").intValue());
    }

    @Test
    void rejectsStaleRevisionAndChangedArchiveDesignButKeepsFrozenLayoutAndWorkbook()
    {
        var request = report(1);
        var manifest = json.createObjectNode().put("schemaVersion", 1).put("jobId", JOB).put("parentId", DRAWING);
        var items = manifest.putArray("items");
        for (JsonNode point : request.get("points"))
        {
            var design = (ObjectNode) point.get("design").deepCopy();
            var item = items.addObject().set("itemId", point.get("itemId")).set("design", design);
            item.putArray("positions").addObject().set("id", point.get("positionId")).set("label", design.remove("positionLabel"));
        }
        DrawingInspectionArchive.parse(JOB, json.writeValueAsString(manifest)).insert(jdbc, JOB);
        var saved = balloons.save(1, DEVICE, layout(0, 80));
        var meta = reports.create(1, DEVICE, request);
        var read = target().set("id", meta.get("id"));
        var frozen = reports.read(1, DEVICE, read);
        assertEquals(json.readTree(json.writeValueAsString(saved)), frozen.get("plan"));
        var moved = layout(1, 60);
        moved.withObject("/rows/0").putArray("center").add(-50).add(25);
        balloons.save(1, DEVICE, moved);
        rejectEdit(layout(1, 70));
        var stale = assertThrows(ResponseStatusException.class, () -> reports.create(1, DEVICE, report(1)));
        assertEquals(HttpStatus.CONFLICT, stale.getStatusCode());
        var changed = report(2);
        changed.withObject("/points/0/design").put("handle", "AB");
        assertThrows(DrawingInspectionArchive.Conflict.class, () -> reports.create(1, DEVICE, changed));
        assertEquals(meta, reports.create(1, DEVICE, request));
        assertEquals(frozen, reports.read(1, DEVICE, read));
        assertEquals(1, jdbc.queryForObject("select count(*) from cad_drawing_report", Integer.class));
    }
}
