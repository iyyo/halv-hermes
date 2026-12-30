package com.ruoyi.web.controller.cad;

import com.ruoyi.web.controller.cad.DrawingFeedbackService.Category;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Create;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class DrawingBalloonScopeTest extends DrawingReportHttpFixture
{
    private static final String SAVE = "/cad/desktop/balloons";
    private static final String READ = SAVE + "/read";
    private static final String OPERATION = "钻孔 · 装夹 A";
    private static final String PITCH = DRAWING + "/g2/pitchDiameter";
    private static final String HOLES = DRAWING + "/g2/holeDiameter";
    private static final String RECESS = DRAWING + "/g2/counterbore.diameter";
    private static final String DEPTH = DRAWING + "/g2/counterbore.depth";
    private static final String FIRST = "g2-hole-0-of-1";
    private static final String SECOND = "g2-hole-1-of-2";

    private void archive()
    {
        var manifest = json.createObjectNode().put("schemaVersion", 1).put("jobId", job);
        var items = manifest.putArray("items");
        item(items, PITCH, "holes", "pitch", 80, "group");
        item(items, HOLES, "holes", "hole", 12, FIRST, SECOND);
        String[] recesses = { "g2-counterbore-hole-0-of-1", "g2-counterbore-hole-1-of-2" };
        item(items, RECESS, "counterbores", "counterbore-diameter", 18, recesses);
        item(items, DEPTH, "counterbores", "counterbore-depth", 4, recesses);
        DrawingInspectionArchive.parse(job, manifest.toString()).insert(jdbc, job);
    }

    private void item(ArrayNode items, String id, String feature, String dimension, int value, String... instances)
    {
        var item = items.addObject().put("itemId", id);
        item.putObject("design").put("drawingId", DRAWING).put("part", "flange").put("ruleVersion", "flange-section/1")
            .put("featureId", "g2-" + feature).put("dimensionId", "g2-" + dimension + "-dimension")
            .put("name", dimension).put("statement", dimension).put("unit", "mm").put("nominal", value)
            .putNull("lowerLimit").putNull("upperLimit").put("cadValue", value).put("handle", "A" + items.size());
        var positions = item.putArray("positions");
        for (String instance : instances)
            positions.addObject().put("id", id + "/" + instance).put("label", instance);
    }

    private ObjectNode target(String mode)
    {
        return json.createObjectNode().put("jobId", job).put("operation", OPERATION).put("mode", mode);
    }

    private ObjectNode layout(String mode, int revision, String... ids)
    {
        var input = target(mode).put("requestId", UUID.randomUUID().toString()).put("revision", revision);
        if (ids.length > 0) input.set("itemIds", json.valueToTree(ids));
        input.putArray("rows");
        return input;
    }

    private ObjectNode add(ObjectNode input, String id, String hole)
    {
        var rows = input.withArray("rows");
        return rows.addObject().put("key", json.writeValueAsString(new String[] { id, hole }))
            .put("number", rows.size()).put("signature", "v1").putNull("center").put("locked", false).put("retired", false);
    }

    private JsonNode stored(int revision)
    {
        return json.readTree(jdbc.queryForObject("select rows_json from cad_drawing_balloon where job_id=? and revision=?",
            String.class, job, revision));
    }

    @Test
    void validatesTrimmedIdsAndKeepsTheReadTargetStrict() throws Exception
    {
        var input = layout("group", 0);
        add(input, HOLES, null);
        post(READ, target("group").set("itemIds", json.createArrayNode().add(HOLES)), 400);
        for (JsonNode ids : List.of(json.nullNode(), json.stringNode(HOLES), json.createArrayNode(),
            json.createArrayNode().add(12), json.createArrayNode().add(" \uFEFF"), json.createArrayNode().add("x".repeat(513)),
            json.createArrayNode().add(HOLES).add("\u00A0" + HOLES + " ")))
            post(SAVE, input.set("itemIds", ids), 400);
        var ids = input.putArray("itemIds").add(" " + "x".repeat(512) + " ");
        for (int i = 1; i < 2048; i++) ids.add("id-" + i);
        var parsed = DrawingBalloonRequest.save(input).itemIds();
        assertEquals(2048, parsed.size());
        assertEquals("x".repeat(512), parsed.get(0));
        ids.add("extra");
        post(SAVE, input, 400);
    }

    @Test
    void requiresAnAuthorizedManifestOnlyForExplicitSelection() throws Exception
    {
        var input = layout("group", 0, HOLES);
        add(input, HOLES, null);
        post(SAVE, input.deepCopy().put("jobId", UUID.randomUUID().toString()), 404);
        assertEquals("INSPECTION_MISMATCH", postBody(SAVE, input, 409).path("reason").stringValue());
        input.remove("itemIds");
        var saved = post(SAVE, input, 200);
        assertFalse(saved.has("itemIds"));
        assertEquals(saved.get("rows"), stored(1));
        assertEquals(saved, post(READ, target("group"), 200));
    }

    @Test
    void keepsOperationAndModeIndependentAndMapsRecessesToThroughHoles() throws Exception
    {
        archive();
        var input = layout("hole", 0, "\uFEFF" + PITCH + " ", RECESS);
        add(input, PITCH, null);
        add(input, RECESS, SECOND);
        add(input, RECESS, FIRST);
        var saved = post(SAVE, input, 200);
        assertEquals(json.createArrayNode().add(PITCH).add(RECESS), saved.get("itemIds"));
        assertEquals(input.get("rows"), saved.get("rows"));
        assertEquals(OPERATION, saved.get("operation").stringValue());
        assertEquals(json.createObjectNode().set("rows", saved.get("rows")).set("itemIds", saved.get("itemIds")), stored(1));

        var group = layout("group", 0, HOLES);
        add(group, HOLES, null);
        var grouped = post(SAVE, group, 200);
        var other = layout("group", 0, DEPTH).put("operation", "钻孔 · 装夹 B");
        add(other, DEPTH, null);
        var second = post(SAVE, other, 200);
        assertEquals(saved, post(READ, target("hole"), 200));
        assertEquals(grouped, post(READ, target("group"), 200));
        assertEquals(second, post(READ, target("group").set("operation", other.get("operation")), 200));
    }

    @Test
    void requiresExactlyTheActiveKeysForAllPositionsInDrawingOrder() throws Exception
    {
        archive();
        var holes = layout("hole", 0, HOLES);
        add(holes, HOLES, FIRST);
        post(SAVE, holes, 409);
        for (String wrong : List.of("hole-1-of-2", "g2-hole-1-of-4", "g2-counterbore-hole-1-of-2"))
        {
            var edit = holes.deepCopy();
            add(edit, HOLES, wrong);
            post(SAVE, edit, 409);
        }
        var last = add(holes, HOLES, SECOND).put("retired", true);
        post(SAVE, holes, 409);
        last.put("retired", false);
        post(SAVE, holes.deepCopy().put("mode", "group"), 409);
        var extra = add(holes, PITCH, null);
        post(SAVE, holes, 409);
        holes.putArray("itemIds").add(HOLES).add(PITCH);
        post(SAVE, holes, 409);
        holes.putArray("itemIds").add(PITCH).add(HOLES);
        extra.put("key", PITCH);
        post(SAVE, holes, 409);
        String unknown = DRAWING + "/reference";
        extra.put("key", json.writeValueAsString(new String[] { unknown, null }));
        holes.putArray("itemIds").add(HOLES).add(unknown);
        post(SAVE, holes, 409);
        assertEquals(0, post(READ, target("hole"), 200).get("revision").asInt());
    }

    @Test
    void replaysTheOriginalScopeAcrossRetirementAndRestoration() throws Exception
    {
        archive();
        var original = layout("group", 0, PITCH, HOLES);
        add(original, PITCH, null);
        add(original, HOLES, null);
        var saved = post(SAVE, original, 200);
        var changed = original.deepCopy();
        changed.putArray("itemIds").add(HOLES);
        post(SAVE, changed, 409);
        changed.remove("itemIds");
        post(SAVE, changed, 409);
        var narrow = layout("group", 1, HOLES);
        add(narrow, PITCH, null).put("retired", true).put("signature", "changed");
        add(narrow, HOLES, null);
        post(SAVE, narrow, 409);
        narrow.withObject("/rows/0").put("signature", "v1");
        var scoped = post(SAVE, narrow, 200);
        var full = layout("group", 2);
        for (String id : List.of(PITCH, HOLES, RECESS, DEPTH)) add(full, id, null);
        var latest = post(SAVE, full, 200);
        assertTrue(stored(3).isArray());
        assertFalse(latest.has("itemIds"));
        original.putArray("itemIds").add(" " + PITCH).add(HOLES);
        assertEquals(saved, post(SAVE, original, 200));
        assertEquals(scoped, post(SAVE, narrow, 200));
        assertEquals(latest, post(READ, target("group"), 200));
    }

    @Test
    void feedbackRequiresAnActiveRowInTheSavedScope() throws Exception
    {
        archive();
        var layout = layout("group", 0, HOLES);
        var active = add(layout, HOLES, null);
        var retired = add(layout, PITCH, null).put("retired", true);
        post(SAVE, layout, 200);
        var feedback = new DrawingFeedbackService(jdbc, json);
        var denied = assertThrows(ResponseStatusException.class, () -> feedback.create(1, DEVICE, ticket(retired, PITCH)));
        assertEquals(HttpStatus.CONFLICT, denied.getStatusCode());
        var accepted = ticket(active, HOLES);
        assertEquals(accepted.balloon(), feedback.create(1, DEVICE, accepted).balloon());

        // 即使存储行误标为有效，也不能为工序范围外的特性新建工单。
        var stored = (ObjectNode) stored(1);
        stored.withObject("/rows/1").put("retired", false);
        jdbc.update("update cad_drawing_balloon set rows_json=? where job_id=?", stored.toString(), job);
        var outside = assertThrows(ResponseStatusException.class, () -> feedback.create(1, DEVICE, ticket(retired, PITCH)));
        assertEquals(HttpStatus.CONFLICT, outside.getStatusCode());
    }

    private Create ticket(JsonNode row, String item)
    {
        var balloon = new DrawingFeedbackBalloon(OPERATION, "group", 1, row.get("key").stringValue(),
            row.get("number").intValue(), "v1", item, "重复");
        return new Create(UUID.randomUUID().toString(), job, Category.气泡, null, "请复核", null, null, null, null, balloon);
    }
}
