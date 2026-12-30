package com.ruoyi.web.controller.cad;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
class DrawingRepairOptionsTest
{
    private static final JsonMapper JSON = new JsonMapper();
    private final String sourceId = UUID.randomUUID().toString();
    private final String childId = UUID.randomUUID().toString();
    private JdbcTemplate jdbc;
    private DrawingRepairOptions options;
    private String ticket;

    static void archive(JdbcTemplate jdbc, String sourceId, String childId) throws Exception
    {
        jdbc.execute(Files.readString(Path.of("../sql/cad_hermes_drawing_report.sql")));
        var parent = sheet(sourceId, null, sourceId, 4, 18);
        DrawingInspectionArchive.parse(sourceId, parent).insert(jdbc, sourceId);
        revision(jdbc, childId, sourceId, sourceId, 8, 18);
    }

    private static void revision(JdbcTemplate jdbc, String job, String parent, String family, int count, int diameter)
    {
        jdbc.update("""
            insert into cad_desktop_drawing_archive select ?,user_id,device_fingerprint,current_timestamp(3)
            from cad_desktop_drawing_archive where id=?
            """, job, parent);
        DrawingInspectionArchive.parse(job, sheet(job, parent, family, count, diameter)).insert(jdbc, job);
    }

    private static String sheet(String job, String parent, String family, int count, int diameter)
    {
        var root = JSON.createObjectNode().put("schemaVersion", 1).put("jobId", job);
        if (parent != null) root.put("parentId", parent);
        String id = family + "/holeDiameter";
        var item = root.putArray("items").addObject().put("itemId", id);
        item.putObject("design").put("drawingId", family).put("part", "flange")
            .put("featureId", "holes").put("dimensionId", "hole-dimension").put("ruleVersion", "flange-end-view/1")
            .put("name", "通孔直径").put("statement", "孔径 Ø" + diameter + " mm").put("nominal", diameter)
            .put("unit", "mm").putNull("lowerLimit").putNull("upperLimit").putNull("handle").putNull("cadValue");
        var positions = item.putArray("positions");
        for (int index = 0; index < count; index++)
        {
            int divisor = java.math.BigInteger.valueOf(count).gcd(java.math.BigInteger.valueOf(index)).intValue();
            positions.addObject().put("id", id + "/hole-" + index / divisor + "-of-" + count / divisor)
                .put("label", "孔 " + (index + 1));
        }
        return root.toString();
    }

    @BeforeEach
    void setup() throws Exception
    {
        jdbc = DrawingFeedbackTest.feedbackDatabase(sourceId, "device");
        archive(jdbc, sourceId, childId);
        var input = new DrawingFeedbackService.Create(UUID.randomUUID().toString(), sourceId,
            DrawingFeedbackService.Category.孔位, "hole-1-of-4", "应为八孔");
        ticket = new DrawingFeedbackService(jdbc, JSON).create(1, "device", input).id();
        options = new DrawingRepairOptions(jdbc);
    }

    @Test
    void bindsRevisionToOriginalAndRejectsSelfReferencesAndConflictingRetries()
    {
        var revised = DrawingInspectionArchive.parse(childId, sheet(childId, sourceId, sourceId, 8, 18));
        DrawingInspectionArchive.verifyRetry(jdbc, childId, revised);
        for (String invalid : List.of(childId, "invalid"))
        {
            var error = assertThrows(ResponseStatusException.class, () ->
                DrawingInspectionArchive.parse(childId, sheet(childId, invalid, sourceId, 8, 18)));
            assertEquals(400, error.getStatusCode().value());
        }
        for (String parent : new String[] { null, UUID.randomUUID().toString() })
        {
            var retry = DrawingInspectionArchive.parse(childId, sheet(childId, parent, sourceId, 8, 18));
            assertThrows(DrawingInspectionArchive.Conflict.class, () -> DrawingInspectionArchive.verifyRetry(jdbc, childId, retry));
        }
        assertEquals(sourceId, jdbc.queryForObject("select parent_id from cad_drawing_revision where job_id=?", String.class, childId));
    }

    @Test
    void computesChangesByCharacteristicFromDirectChildrenOnly()
    {
        revision(jdbc, UUID.randomUUID().toString(), childId, sourceId, 8, 20);
        revision(jdbc, UUID.randomUUID().toString(), sourceId, UUID.randomUUID().toString(), 8, 20);
        var expected = new DrawingRepairOptions.Change("孔数", "4 个", "8 个");
        var selected = options.require(10, ticket, childId);
        assertEquals(List.of(expected), selected.changes());
        assertEquals(List.of(selected), options.list(10, ticket));
        assertThrows(ResponseStatusException.class, () -> options.require(10, ticket, sourceId));
        String second = UUID.randomUUID().toString();
        revision(jdbc, second, sourceId, sourceId, 4, 20);
        assertEquals(List.of(new DrawingRepairOptions.Change("通孔直径", "孔径 Ø18 mm", "孔径 Ø20 mm")),
            options.require(10, ticket, second).changes());
    }

    @Test
    void rechecksTenantOwnerDeviceAndMembershipPeriod()
    {
        assertTrue(options.list(11, ticket).isEmpty());
        assertThrows(ResponseStatusException.class, () -> options.require(11, ticket, childId));
        jdbc.update("update cad_desktop_drawing_archive set user_id=2 where id=?", childId);
        assertTrue(options.list(10, ticket).isEmpty());
        jdbc.update("update cad_desktop_drawing_archive set user_id=1,device_fingerprint='other' where id=?", childId);
        assertThrows(ResponseStatusException.class, () -> options.require(10, ticket, childId));
        jdbc.update("update cad_desktop_drawing_archive set device_fingerprint='device',created_at='2000-01-01' where id=?", childId);
        assertTrue(options.list(10, ticket).isEmpty());
        jdbc.update("update cad_desktop_drawing_archive set created_at=current_timestamp(3) where id=?", childId);
        assertEquals(1, options.list(10, ticket).size());
        jdbc.update("update cad_feedback_member set tenant_id=11 where user_id=1");
        assertTrue(options.list(10, ticket).isEmpty());
    }

    @Test
    void missingOriginalOrMissingEvidenceDoesNotExposeAnyRevisions()
    {
        jdbc.update("delete from cad_drawing_inspection_archive where job_id=?", childId);
        assertTrue(options.list(10, ticket).isEmpty());
        revision(jdbc, UUID.randomUUID().toString(), sourceId, sourceId, 4, 18);
        assertTrue(options.list(10, ticket).get(0).changes().isEmpty());
        jdbc.update("delete from cad_desktop_drawing_archive where id=?", sourceId);
        assertTrue(options.list(10, ticket).isEmpty());
    }
}
