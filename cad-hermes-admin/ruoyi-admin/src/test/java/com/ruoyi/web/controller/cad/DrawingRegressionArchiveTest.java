package com.ruoyi.web.controller.cad;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;
import static com.ruoyi.web.controller.cad.DrawingFeedbackService.*;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
class DrawingRegressionArchiveTest
{
    private static final JsonMapper JSON = new JsonMapper();
    private final String sourceId = uuid();
    private final String childId = uuid();
    private JdbcTemplate jdbc;
    private DrawingFeedbackService feedback;
    private DrawingRegressionService regression;
    private Ticket accepted;

    // 两版实图的检验归档共用图纸族。保留原生回读、标注句柄和逐孔顺序，图版标识由调用方提供。
    private static final String ITEMS = """
        [
          {"itemId":"%1$s/outerDiameter",
           "design":{"drawingId":"%1$s","part":"flange","ruleVersion":"flange-end-view/1",
                     "featureId":"outer","dimensionId":"outer-dimension","name":"外径",
                     "statement":"外径 Ø200 mm","unit":"mm","nominal":200,
                     "lowerLimit":null,"upperLimit":null,"cadValue":200,"handle":"%2$s"},
           "positions":[{"id":"%1$s/outerDiameter/outer","label":"外圆"}]},
          {"itemId":"%1$s/boreDiameter",
           "design":{"drawingId":"%1$s","part":"flange","ruleVersion":"flange-end-view/1",
                     "featureId":"bore","dimensionId":"bore-dimension","name":"内孔直径",
                     "statement":"内孔 Ø100 mm","unit":"mm","nominal":100,
                     "lowerLimit":null,"upperLimit":null,"cadValue":100,"handle":"%3$s"},
           "positions":[{"id":"%1$s/boreDiameter/bore","label":"内孔"}]},
          {"itemId":"%1$s/holeDiameter",
           "design":{"drawingId":"%1$s","part":"flange","ruleVersion":"flange-end-view/1",
                     "featureId":"holes","dimensionId":"hole-dimension","name":"通孔直径",
                     "statement":"孔径 Ø18 mm","unit":"mm","nominal":18,
                     "lowerLimit":null,"upperLimit":null,"cadValue":18,"handle":"%4$s"},
           "positions":%6$s},
          {"itemId":"%1$s/pitchDiameter",
           "design":{"drawingId":"%1$s","part":"flange","ruleVersion":"flange-end-view/1",
                     "featureId":"holes","dimensionId":"pitch-dimension","name":"分度圆直径",
                     "statement":"分度圆直径 Ø150 mm","unit":"mm","nominal":150,
                     "lowerLimit":null,"upperLimit":null,"cadValue":150,"handle":"%5$s"},
           "positions":[{"id":"%1$s/pitchDiameter/group","label":"孔组"}]}
        ]
        """;

    static void archive(JdbcTemplate jdbc, String sourceId, String childId) throws Exception
    {
        jdbc.execute(Files.readString(Path.of("../sql/cad_hermes_drawing_report.sql")));
        jdbc.execute(Files.readString(Path.of("../sql/cad_hermes_drawing_regression.sql")));
        var before = List.of("hole-0-of-1", "hole-1-of-4", "hole-1-of-2", "hole-3-of-4");
        inspection(sourceId, sourceId, before, "39", "4C", "6A", "5B").insert(jdbc, sourceId);

        jdbc.update("""
            insert into cad_desktop_drawing_archive (id,user_id,device_fingerprint,created_at)
            select ?,user_id,device_fingerprint,current_timestamp(3) from cad_desktop_drawing_archive where id=?
            """, childId, sourceId);
        var after = List.of("hole-0-of-1", "hole-1-of-8", "hole-1-of-4", "hole-3-of-8",
            "hole-1-of-2", "hole-5-of-8", "hole-3-of-4", "hole-7-of-8");
        inspection(sourceId, childId, after, "3D", "50", "6E", "5F").insert(jdbc, childId);
    }

    private static DrawingInspectionArchive inspection(String sourceId, String jobId, List<String> holes,
        String outerHandle, String boreHandle, String holeHandle, String pitchHandle)
    {
        var positions = JSON.createArrayNode();
        for (int i = 0; i < holes.size(); i++)
        {
            positions.addObject().put("id", sourceId + "/holeDiameter/" + holes.get(i)).put("label", "通孔 " + (i + 1));
        }
        var root = JSON.createObjectNode().put("schemaVersion", 1).put("jobId", jobId);
        if (!sourceId.equals(jobId)) root.put("parentId", sourceId);
        root.set("items", JSON.readTree(ITEMS.formatted(sourceId, outerHandle, boreHandle, holeHandle,
            pitchHandle, JSON.writeValueAsString(positions))));
        return DrawingInspectionArchive.parse(jobId, JSON.writeValueAsString(root));
    }

    private static String uuid()
    {
        return UUID.randomUUID().toString();
    }

    @BeforeEach
    void acceptRepair() throws Exception
    {
        jdbc = DrawingFeedbackTest.feedbackDatabase(sourceId, "device");
        archive(jdbc, sourceId, childId);
        feedback = new DrawingFeedbackService(jdbc, JSON);
        regression = new DrawingRegressionService(jdbc, JSON);
        var issue = new Create(uuid(), sourceId, Category.孔位, "hole-1-of-4", "孔数错误");
        String id = feedback.create(1, "device", issue).id();
        feedback.change(2, id, new Change(uuid(), 1, Action.CLAIM, "认领"), true);
        feedback.change(2, id, new Change(uuid(), 2, Action.SUBMIT, "修复", childId, "4→8"), true);
        accepted = feedback.change(4, id, new Change(uuid(), 3, Action.ACCEPT, "验证通过"), true);
        assertEquals(State.RESOLVED, accepted.state());
    }

    @AfterEach
    void close()
    {
        if (jdbc != null) jdbc.execute("shutdown");
    }

    @Test
    void admitsOnlyTheReviewedHoleCountChangeUntilTheTicketReopens()
    {
        String id = accepted.id();
        var repair = feedback.detail(4, id, true).events().get(1).repair();
        assertNotNull(repair);
        assertEquals(childId, repair.jobId());
        assertEquals(List.of(new DrawingRepairOptions.Change("孔数", "4 个", "8 个")), repair.changes());

        var preview = regression.preview(4, id);
        assertEquals("READY", preview.phase(), preview::reason);
        assertEquals(accepted.revision(), preview.revision());
        assertUnavailable(regression, id, preview.revision());
        var approval = new DrawingRegressionService.Approval(preview.revision(), preview.digest(), true);
        var approved = regression.approve(4, id, approval);
        assertEquals("ACTIVE", approved.phase(), approved::reason);
        var sample = regression.load(4, id, approved.revision());
        assertEquals(preview.sample(), sample);
        assertEquals(4, sample.before().holeCount());
        assertEquals(8, sample.after().holeCount());
        assertEquals(sample.before().positions().get(1), sample.after().positions().get(2));
        assertSanitizedSample(sample);

        var reopen = new Change(uuid(), accepted.revision(), Action.REOPEN, "重开");
        assertEquals(State.ACTIVE, feedback.desktopChange(1, "device", sourceId, id, reopen).state());
        assertUnavailable(regression, id, approved.revision());
        assertEquals("UNAVAILABLE", regression.preview(4, id).phase());
    }

    @Test
    void rejectsAlternatingHolesMissingFromTheOriginalDespiteValidRelativePositions()
    {
        var original = manifest(sourceId);
        var positions = original.withArray("/items/2/positions");
        // 剩下的 0/1、1/2 看似完整的两孔，原标签仍为通孔 1、通孔 3。
        positions.remove(3);
        positions.remove(1);
        assertRejected(original, "检验表孔组或孔号与测点位置不符");
    }

    @ParameterizedTest
    @ValueSource(strings = {"16×通孔 Ø18 mm", "16×Ø18"})
    void rejectsRenumberedRepairWhenTheDrawingCallsForTwiceAsManyHoles(String statement)
    {
        var repair = manifest(childId);
        repair.withObject("/items/2/design").put("statement", statement);
        assertRejected(repair, "孔组测点数量与图纸注法不符");
    }

    @Test
    void rejectsAnotherGroupsCalloutWithTheCorrectCount()
    {
        var repair = manifest(childId);
        repair.withObject("/items/2/design").put("statement", "G2 8×通孔 Ø18 mm");
        assertRejected(repair, "测点孔组与图纸注法不符");
    }

    @Test
    void keepsLegacyCustomLabelsWhenTheCountAndPositionsAgree()
    {
        var original = manifest(sourceId);
        original.withObject("/items/2/positions/1").put("label", "定位孔 A");
        original.withObject("/items/2/design").put("statement", "4×通孔 Ø18 mm");
        var parsed = DrawingInspectionArchive.parse(sourceId, original.toString());
        jdbc.update("update cad_drawing_inspection_archive set manifest_json=? where job_id=?", parsed.manifest(), sourceId);
        var preview = regression.preview(4, accepted.id());
        assertEquals("READY", preview.phase(), preview::reason);
        assertEquals("hole-1-of-4", preview.sample().before().positions().get(1));
    }

    private ObjectNode manifest(String jobId)
    {
        String saved = jdbc.queryForObject("select manifest_json from cad_drawing_inspection_archive where job_id=?",
            String.class, jobId);
        return JSON.readValue(saved, ObjectNode.class);
    }

    private void assertRejected(ObjectNode manifest, String reason)
    {
        String jobId = manifest.get("jobId").stringValue();
        String source = manifest.toString();
        var error = assertThrows(ResponseStatusException.class, () -> DrawingInspectionArchive.parse(jobId, source));
        assertEquals(409, error.getStatusCode().value());
        assertEquals(reason, error.getReason());

        // 模拟旧版已入库的缺损清单，审核时须重新校验两版，即使脱敏投影未变。
        String id = accepted.id();
        var ready = regression.preview(4, id);
        assertEquals("READY", ready.phase(), ready::reason);
        var approval = new DrawingRegressionService.Approval(ready.revision(), ready.digest(), true);
        jdbc.update("update cad_drawing_inspection_archive set manifest_json=? where job_id=?", source, jobId);
        var unavailable = regression.preview(4, id);
        assertEquals("UNAVAILABLE", unavailable.phase());
        assertNull(unavailable.sample());
        var rejected = assertThrows(ResponseStatusException.class, () -> regression.approve(4, id, approval));
        assertEquals(409, rejected.getStatusCode().value());
        assertEquals(0, regression.list(4, 1, 10).total());
    }

    private static void assertUnavailable(DrawingRegressionService regression, String id, int revision)
    {
        var error = assertThrows(ResponseStatusException.class, () -> regression.load(4, id, revision));
        assertEquals(409, error.getStatusCode().value(), error::getMessage);
    }

    private void assertSanitizedSample(DrawingRegressionSample sample)
    {
        // 清单仅能证明相对周向测点。完整比较落库和读取的对象，防止额外字段泄露原图信息。
        var expected = JSON.readTree("""
            {
              "schemaVersion":1, "kind":"FLANGE_HOLE_COUNT", "ruleVersion":"flange-end-view/1", "units":"mm",
              "outerDiameter":200, "boreDiameter":100, "pitchDiameter":150, "holeDiameter":18,
              "before":{"holeCount":4, "cadValue":18, "positions":[
                "hole-0-of-1","hole-1-of-4","hole-1-of-2","hole-3-of-4"]},
              "after":{"holeCount":8, "cadValue":18, "positions":[
                "hole-0-of-1","hole-1-of-8","hole-1-of-4","hole-3-of-8",
                "hole-1-of-2","hole-5-of-8","hole-3-of-4","hole-7-of-8"]}
            }
            """);
        String saved = jdbc.queryForObject("select sample_json from cad_feedback_regression", String.class);
        assertEquals(expected, JSON.readTree(saved));
        assertEquals(expected, JSON.readTree(JSON.writeValueAsString(sample)));
    }
}
