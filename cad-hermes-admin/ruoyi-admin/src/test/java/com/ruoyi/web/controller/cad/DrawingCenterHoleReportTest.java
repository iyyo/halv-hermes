package com.ruoyi.web.controller.cad;

import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.assertEquals;

/** @author wwj */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class DrawingCenterHoleReportTest extends DrawingReportHttpFixture
{
    private static final String REPORTS = "/cad/desktop/reports";
    private static final String MEASUREMENTS = "/cad/desktop/measurements";
    private static final List<String> SEGMENTS = List.of("segment-左端", "segment-2", "segment-R");
    private static final String LEFT = "stem-detail-1-centerHole";
    private static final String RIGHT = "stem-detail-3-centerHole";

    private ObjectNode target()
    {
        return json.createObjectNode().put("jobId", job).put("operation", "钻中心孔").put("mode", "group")
            .put("requestId", UUID.randomUUID().toString());
    }

    private void point(ArrayNode points, String feature, String parameter, String name, double nominal)
    {
        boolean detail = feature.startsWith("stem-detail-");
        String dimension = feature + "-" + parameter + (detail ? "-dimension" : "");
        String item = DRAWING + "/" + (detail ? feature + "/" + parameter : dimension);
        String key = json.writeValueAsString(new String[] { item, null });
        int number = points.size() + 1;
        var row = points.addObject().put("key", key).put("number", number).put("signature", "stem-" + number)
            .put("change", "initial").put("itemId", item).put("positionId", item + "/" + feature);
        row.putObject("design").put("drawingId", DRAWING).put("part", "stem").put("ruleVersion", "stem-machining/1")
            .put("featureId", feature).put("dimensionId", dimension).put("name", name).put("positionLabel", name)
            .put("statement", name + " " + nominal + " mm").put("unit", "mm").put("nominal", nominal)
            .putNull("lowerLimit").putNull("upperLimit").put("cadValue", Math.nextUp(nominal))
            .put("handle", Integer.toHexString(160 + number));
    }

    private ObjectNode draft(String... features)
    {
        var request = target().put("revision", 1).put("batch", "B1").put("piece", "01");
        var points = request.putArray("points");
        for (int i = 0; i < SEGMENTS.size(); i++)
        {
            String name = "轴段 " + (i + 1);
            point(points, SEGMENTS.get(i), "length", name + "长度", 20 + i);
            point(points, SEGMENTS.get(i), "diameter", name + "轴径", 12 + i);
        }
        for (String feature : features)
        {
            point(points, feature, "diameter", "中心孔小径", 2.5);
            point(points, feature, "outerDiameter", "保护锥大径", 8);
            point(points, feature, "seatDiameter", "工作锥大径", 6.3);
            point(points, feature, "depth", "端面至圆柱末端深度", 7);
            point(points, feature, "tipDepth", "钻尖深度", 0.75);
        }
        return request;
    }

    private void layout(ObjectNode request) throws Exception
    {
        var layout = target().put("revision", 0);
        var rows = layout.putArray("rows");
        for (JsonNode point : request.get("points"))
        {
            var row = rows.addObject().put("retired", false).put("locked", true);
            for (String field : List.of("key", "number", "signature")) row.set(field, point.get(field));
            row.putArray("center").add(20 * rows.size()).add(80);
        }
        post("/cad/desktop/balloons", layout, 200);
    }

    private ObjectNode measurement(JsonNode point)
    {
        var body = json.createObjectNode().put("jobId", job).put("requestId", UUID.randomUUID().toString()).putNull("previousId");
        for (String key : List.of("itemId", "positionId", "design")) body.set(key, point.get(key));
        body.putObject("scope").put("operation", "钻中心孔").put("batch", "B1").put("piece", "01");
        body.putObject("input").put("instrument", "轮廓仪").put("gaugeId", "C01").putNull("validUntil")
            .putNull("environment").putObject("reading").put("kind", "NUMBER").put("value", "2.501");
        return body;
    }

    @Test
    void keepsMeasurementsSeparateAcrossEndsAndRevisions() throws Exception
    {
        var request = draft(LEFT, RIGHT);
        layout(request);
        var left = request.at("/points/6");
        var saved = post(MEASUREMENTS, measurement(left), 200);
        assertEquals(job, saved.get("jobId").stringValue());
        assertEquals(DRAWING, saved.at("/design/drawingId").stringValue());
        assertEquals(1, post(REPORTS, request, 200).get("measuredCount").asInt());
        post(MEASUREMENTS, measurement(request.at("/points/11")), 200);
        request.put("requestId", UUID.randomUUID().toString());
        assertEquals(2, post(REPORTS, request, 200).get("measuredCount").asInt());

        archiveVersion();
        var revised = draft(RIGHT);
        layout(revised);
        var report = post(REPORTS, revised, 200);
        assertEquals(11, report.get("pointCount").asInt());
        assertEquals(0, report.get("measuredCount").asInt());
    }

    @Test
    void rejectsCrossedDesignsAndMissingCadEvidenceAtBothEntries() throws Exception
    {
        var request = draft(LEFT);
        var design = request.withObject("/points/6/design");
        for (var wrong : List.of(design.deepCopy().put("part", "flange"), design.deepCopy().put("featureId", RIGHT),
            design.deepCopy().put("drawingId", job), design.deepCopy().put("dimensionId", LEFT + "-note-1"),
            design.deepCopy().put("name", "保护锥大径"), design.deepCopy().put("unit", "°"),
            design.deepCopy().putNull("handle"), design.deepCopy().put("handle", "000"),
            design.deepCopy().putNull("cadValue"), design.deepCopy().put("cadValue", 2.501),
            design.deepCopy().put("nominal", 0).put("cadValue", 0),
            design.deepCopy().put("nominal", 2.5001).put("cadValue", 2.5001)))
        {
            var bad = request.deepCopy();
            var changed = bad.withObject("/points/6").set("design", wrong);
            post(MEASUREMENTS, measurement(changed), 400);
            post(REPORTS, bad, 400);
        }
        var point = request.withObject("/points/6");
        point.put("positionId", point.get("itemId").stringValue() + "/" + RIGHT);
        post(MEASUREMENTS, measurement(point), 400);
        post(REPORTS, request, 400);
    }

    @Test
    void checksSegmentAndBothConeLengths() throws Exception
    {
        var request = draft(LEFT, RIGHT);
        layout(request);
        for (double[] change : List.of(new double[] { 7, 12 }, new double[] { 8, 8 }, new double[] { 6, 6.3 },
            new double[] { 9, 3.78 }, new double[] { 10, 13 }, new double[] { 15, 15 }))
        {
            var bad = request.deepCopy();
            bad.withObject("/points/" + (int) change[0] + "/design").put("nominal", change[1]).put("cadValue", change[1]);
            post(REPORTS, bad, 409);
        }
        var reused = request.deepCopy();
        reused.withObject("/points/11/design").put("handle", "00A7");
        post(REPORTS, reused, 409);
        request.withObject("/points/9/design").put("nominal", 3.783).put("cadValue", 3.783);
        assertEquals(16, post(REPORTS, request, 200).get("pointCount").asInt());
    }

    @Test
    void rejectsHandlesSharedAcrossSegmentsAndFeaturesButAllowsSquarePositions() throws Exception
    {
        var request = draft(LEFT);
        var points = request.withArray("points");
        point(points, "stem-detail-3-square", "side", "方头对边", 9);
        layout(request);

        var side = request.withObject("/points/11");
        String position = side.get("positionId").stringValue();
        side.put("positionId", position + "/0");
        side.withObject("/design").put("positionLabel", "对边 0°");
        var other = side.deepCopy().put("positionId", position + "/90");
        other.withObject("/design").put("positionLabel", "对边 90°");
        points.add(other);

        // a1 属于首段长度，a7 属于左端中心孔小径。
        var crossed = request.deepCopy();
        crossed.withObject("/points/4/design").put("handle", "00A1");
        post(REPORTS, crossed, 409);
        var segment = request.deepCopy();
        segment.withObject("/points/6/design").put("handle", "00A1");
        post(REPORTS, segment, 409);
        var square = request.deepCopy();
        square.withObject("/points/11/design").put("handle", "00A7");
        square.withObject("/points/12/design").put("handle", "00A7");
        post(REPORTS, square, 409);
        assertEquals(13, post(REPORTS, request, 200).get("pointCount").asInt());
    }

    @Test
    void rejectsIncompleteEndDespiteCompletePlan() throws Exception
    {
        var request = draft(LEFT);
        request.withArray("points").remove(10);
        layout(request);
        post(REPORTS, request, 409);
    }

    @Test
    void rejectsInteriorHole() throws Exception
    {
        var request = draft("stem-detail-2-centerHole");
        layout(request);
        post(REPORTS, request, 409);
    }

    @Test
    void rejectsSecondMachiningFeatureOnSameEnd() throws Exception
    {
        var request = draft(LEFT);
        point(request.withArray("points"), "stem-detail-1-square", "side", "方头对边", 10);
        layout(request);
        post(REPORTS, request, 409);
    }
}
