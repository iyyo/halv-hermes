package com.ruoyi.web.controller.cad;

import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

/** @author wwj */
class DrawingRoughnessRequestTest
{
    private static final String DRAWING = "71b2e9fc-9ab4-4c30-87ab-665d0eab40f2";
    private static final String JOB = "2677c386-8414-4659-a11e-afe289db217b";
    private static final String READING = "+1.580000000000";
    private final JsonMapper json = new JsonMapper();

    private ObjectNode design(String feature, double nominal)
    {
        return json.createObjectNode().put("drawingId", DRAWING).put("part", "stem").put("ruleVersion", "stem-profile/1")
            .put("featureId", feature).put("dimensionId", feature + "-roughness").put("positionLabel", "轴段 2")
            .put("name", "轴段 2 外圆粗糙度 Rz").put("statement", "轴段 2 外圆粗糙度 Rz " + nominal + " μm · 要求去除材料")
            .put("unit", "\u03BCm").put("nominal", nominal).putNull("lowerLimit").putNull("upperLimit")
            .put("cadValue", nominal).put("handle", "0000000000000a71");
    }

    private ObjectNode measurement(ObjectNode design)
    {
        String item = DRAWING + "/" + design.get("dimensionId").stringValue();
        var body = json.createObjectNode().put("jobId", JOB).put("requestId", UUID.randomUUID().toString())
            .putNull("previousId").put("itemId", item).put("positionId", item + "/" + design.get("featureId").stringValue());
        body.set("design", design);
        body.putObject("scope").put("operation", "精磨").put("batch", "B1").put("piece", "01");
        body.putObject("input").put("instrument", "粗糙度仪").put("gaugeId", "R01").putNull("validUntil")
            .putNull("environment").putObject("reading").put("kind", "NUMBER").put("value", READING);
        return body;
    }

    private ObjectNode report(ObjectNode body)
    {
        var request = json.createObjectNode().put("jobId", JOB).put("requestId", UUID.randomUUID().toString())
            .put("operation", "精磨").put("batch", "B1").put("piece", "01").put("mode", "group").put("revision", 1);
        String item = body.get("itemId").stringValue();
        request.putArray("points").addObject().put("key", json.writeValueAsString(new String[] { item, null }))
            .put("number", 1).put("signature", "v1-783e6ec4306a5f72").put("change", "initial")
            .put("itemId", item).set("positionId", body.get("positionId")).set("design", body.get("design"));
        return request;
    }

    private void accept(ObjectNode design)
    {
        var body = measurement(design);
        var submission = DrawingMeasurementRequest.submission(body);
        assertEquals(design, submission.design());
        assertEquals(READING, submission.input().get("reading").get("value").stringValue());
        assertEquals(design, DrawingReportRequest.create(report(body)).points().get(0).get("design"));
    }

    private void reject(ObjectNode design)
    {
        var body = measurement(design);
        var request = report(body);
        var saveError = assertThrows(ResponseStatusException.class, () -> DrawingMeasurementRequest.submission(body));
        var reportError = assertThrows(ResponseStatusException.class, () -> DrawingReportRequest.create(request));
        assertEquals(HttpStatus.BAD_REQUEST, saveError.getStatusCode());
        assertEquals(HttpStatus.BAD_REQUEST, reportError.getStatusCode());
        assertEquals(saveError.getReason(), reportError.getReason());
    }

    @Test
    void acceptsDesktopSegmentIdsAndDesignBoundsWhilePreservingTwelveReadingDecimals()
    {
        accept(design("segment-2", 0.000001));
        accept(design("segment-导向_A-2", 12.123456).put("cadValue", 12.1234560005));
        accept(design("segment-" + "轴".repeat(40), 1_000_000));
    }

    @Test
    void rejectsWrongPartCrossedSegmentsInvalidIdsAndIncorrectUnits()
    {
        var valid = design("segment-2", 1.6);
        reject(valid.deepCopy().put("part", "flange"));
        reject(valid.deepCopy().put("featureId", "segment-1"));
        reject(valid.deepCopy().put("dimensionId", "segment-2-diameter"));
        for (String feature : List.of("stem", "segment-", "segment-a.b", "segment-" + "a".repeat(41)))
            reject(design(feature, 1.6));
        for (String unit : List.of("mm", "\u00B5m", "um"))
            reject(valid.deepCopy().put("unit", unit));
    }

    @Test
    void rejectsInvalidNominalEvenWhenCadValueAgrees()
    {
        for (double nominal : new double[] { -1, 0, 0.0000001, 1.0000001, 1_000_000.000001 })
            reject(design("segment-2", nominal));
    }

    @Test
    void requiresMatchingReadbackAndNonzeroHexHandle()
    {
        var valid = design("segment-2", 1.6);
        reject(valid.deepCopy().putNull("cadValue").putNull("handle"));
        reject(valid.deepCopy().putNull("cadValue"));
        reject(valid.deepCopy().putNull("handle"));
        for (String handle : List.of("0", "0000", "0xA7", "G1", "A".repeat(17)))
            reject(valid.deepCopy().put("handle", handle));
        for (double reading : new double[] { -1, 0, 1.600000002, 3.2 })
            reject(valid.deepCopy().put("cadValue", reading));
    }

    @Test
    void keepsLegacyStemDiameterWithoutReadback()
    {
        accept(design("segment-2", 40).put("dimensionId", "segment-2-diameter").put("name", "轴段 2 直径")
            .put("statement", "轴段 2 直径 Ø40 mm").put("unit", "mm").putNull("cadValue").putNull("handle"));
    }
}
