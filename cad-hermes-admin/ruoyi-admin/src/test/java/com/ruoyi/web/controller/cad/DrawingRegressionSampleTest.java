package com.ruoyi.web.controller.cad;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;
import static com.ruoyi.web.controller.cad.DrawingRegressionSample.extract;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
class DrawingRegressionSampleTest
{
    private static final JsonMapper JSON = new JsonMapper();
    private static final String FAMILY = UUID.randomUUID().toString();
    private static final String CHILD = UUID.randomUUID().toString();
    private static final String OTHER = UUID.randomUUID().toString();

    private final ObjectNode original = sheet(FAMILY, null, FAMILY, 4);
    private final ObjectNode repair = sheet(CHILD, FAMILY, FAMILY, 8);

    @Test
    void emitsOnlyRelativePositionsAndNativeReadingsFromArchivedFourToEightHoleViews()
    {
        // 与桌面真实清单一致，孔位 1/4 从原第 2 孔变为修复版第 3 孔，句柄随图版变化。
        var sample = extract(archived(original), archived(repair));
        assertNotNull(sample);
        String payload = JSON.writeValueAsString(sample);
        assertEquals(JSON.readTree("""
            {
              "schemaVersion":1, "kind":"FLANGE_HOLE_COUNT", "ruleVersion":"flange-end-view/1", "units":"mm",
              "outerDiameter":200, "boreDiameter":100, "pitchDiameter":150, "holeDiameter":18,
              "before":{"holeCount":4, "cadValue":18,
                "positions":["hole-0-of-1","hole-1-of-4","hole-1-of-2","hole-3-of-4"]},
              "after":{"holeCount":8, "cadValue":18,
                "positions":["hole-0-of-1","hole-1-of-8","hole-1-of-4","hole-3-of-8",
                             "hole-1-of-2","hole-5-of-8","hole-3-of-4","hole-7-of-8"]}
            }
            """), JSON.readTree(payload));
        assertEquals(sample, JSON.readValue(payload, DrawingRegressionSample.class));
    }

    @Test
    void ignoresPrivateTextAndItemOrderAndNormalizesEquivalentNumbers()
    {
        var expected = extract(original, repair);
        assertNotNull(expected);
        design(repair, 2).put("statement", "客户内部备注").put("cadValue", new BigDecimal("18.000"));
        design(repair, 0).put("name", "内部图号").put("nominal", 200.0);
        point(repair, 2, 1).put("label", "员工姓名");
        var items = repair.withArray("items");
        var first = items.get(0);
        items.set(0, items.get(3));
        items.set(3, first);
        assertEquals(expected, extract(archived(original), archived(repair)));
    }

    @Test
    void acceptsReductionFromAnIntermediateRevisionAndFractionalDiameters()
    {
        var reduced = sheet(OTHER, CHILD, FAMILY, 1);
        for (var view : List.of(repair, reduced))
            design(view, 2).put("nominal", 17.25).put("cadValue", 17.25).put("statement", "孔径 Ø17.25 mm");
        var sample = extract(archived(repair), archived(reduced));
        assertNotNull(sample);
        assertEquals(8, sample.before().holeCount());
        assertEquals(List.of("hole-0-of-1"), sample.after().positions());
        assertEquals(new BigDecimal("17.25"), sample.after().cadValue());
    }

    @Test
    void requiresDirectParentSameFamilyAndChangedCount()
    {
        assertNull(extract(original, archived(sheet(CHILD, FAMILY, OTHER, 8))));
        assertNull(extract(original, archived(sheet(CHILD, OTHER, FAMILY, 8))));
        assertNull(extract(original, archived(sheet(CHILD, null, FAMILY, 8))));
        assertNull(extract(original, archived(sheet(CHILD, FAMILY, FAMILY, 4))));
        assertNull(extract(repair, original));
        assertNull(extract(original, repair.put("jobId", FAMILY)));
    }

    @Test
    void rejectsIncompleteOrUnsupportedViews()
    {
        assertNull(extract(null, repair));
        assertNull(extract(original, null));
        assertNull(extract(original, JSON.createObjectNode()));
        assertNull(extract(original, repair.deepCopy().put("schemaVersion", 2)));
        var section = repair.deepCopy();
        for (var item : section.get("items")) ((ObjectNode) item.get("design")).put("ruleVersion", "flange-section/1");
        assertNull(extract(original, archived(section)));
        var missing = original.deepCopy();
        missing.withArray("items").remove(1);
        assertNull(extract(archived(missing), repair));
        var extra = original.deepCopy();
        extra.withArray("items").addObject().put("itemId", FAMILY + "/counterbore.diameter");
        assertNull(extract(extra, repair));
    }

    @Test
    void checksEveryDiameterAndRequiresItsOwnNativeReadingOnBothSides()
    {
        for (int index = 0; index < 4; index++)
        {
            var changed = repair.deepCopy();
            var item = design(changed, index);
            int different = item.get("nominal").intValue() + 1;
            item.put("cadValue", different);
            assertNull(extract(original, archived(changed)));
            item.put("nominal", different);
            assertNull(extract(original, archived(changed)));

            var missing = original.deepCopy();
            design(missing, index).putNull("cadValue").putNull("handle");
            assertNull(extract(archived(missing), repair));
            var missingRepair = repair.deepCopy();
            design(missingRepair, index).putNull("cadValue").putNull("handle");
            assertNull(extract(original, archived(missingRepair)));
            var ambiguous = repair.deepCopy();
            design(ambiguous, index).put("upperLimit", different);
            assertNull(extract(original, archived(ambiguous)));
        }
        design(repair, 2).put("cadValue", "18");
        assertNull(extract(original, repair));
        design(repair, 2).put("cadValue", 18).put("handle", "03D");
        assertNull(extract(original, repair));
    }

    @Test
    void acceptsReadbackNoiseOnAllFourDiametersAndKeepsBothNativeHoleValues()
    {
        for (var view : List.of(original, repair))
            design(view, 2).put("nominal", 20).put("statement", "孔径 Ø20 mm");
        design(original, 0).put("cadValue", 200.0000000005);
        design(repair, 1).put("cadValue", 99.9999999995);
        design(original, 3).put("cadValue", 149.9999999995);
        design(original, 2).put("cadValue", 19.999999999999996);
        design(repair, 2).put("cadValue", 20.000000000000004);

        var sample = extract(archived(original), archived(repair));
        assertNotNull(sample);
        assertEquals(BigDecimal.valueOf(20), sample.holeDiameter());
        assertEquals(new BigDecimal("19.999999999999996"), sample.before().cadValue());
        assertEquals(new BigDecimal("20.000000000000004"), sample.after().cadValue());

        design(repair, 2).put("nominal", 20.0000000005);
        assertNull(extract(original, repair));
    }

    @Test
    void acceptsTheAbsoluteToleranceBoundaryButRejectsExcessAndNonPositiveReadings()
    {
        for (var view : List.of(original, repair))
            design(view, 2).put("nominal", 1e-9).put("cadValue", 1e-9);
        var hole = design(repair, 2);
        hole.put("cadValue", 2e-9);
        assertNotNull(extract(original, repair));
        hole.put("cadValue", Math.nextUp(2e-9));
        assertNull(extract(original, repair));
        hole.put("cadValue", 0);
        assertNull(extract(original, repair));
    }

    @Test
    void rejectsWrongFeatureDimensionUnitsAndGroupEvenWhenDiametersMatch()
    {
        for (String field : List.of("part", "ruleVersion", "drawingId", "unit", "dimensionId", "featureId"))
        {
            for (int index = 0; index < 4; index++)
            {
                var changed = repair.deepCopy();
                design(changed, index).put(field, "other");
                assertNull(extract(original, changed), field + "@" + index);
            }
        }
        // 附加孔组也可独立通过通用归档校验，不能拿它冒充首组。
        String group = FAMILY + "/g2/";
        ((ObjectNode) repair.at("/items/2")).put("itemId", group + "holeDiameter");
        design(repair, 2).put("featureId", "g2-holes").put("dimensionId", "g2-hole-dimension");
        for (var point : repair.at("/items/2/positions"))
        {
            String id = point.get("id").stringValue();
            ((ObjectNode) point).put("id", id.replace(FAMILY + "/holeDiameter/", group + "holeDiameter/g2-"));
        }
        ((ObjectNode) repair.at("/items/3")).put("itemId", group + "pitchDiameter");
        design(repair, 3).put("featureId", "g2-holes").put("dimensionId", "g2-pitch-dimension");
        point(repair, 3, 0).put("id", group + "pitchDiameter/group");
        assertNull(extract(original, archived(repair)));
    }

    @Test
    void rejectsWrongSingletonAndDuplicateMissingForeignOrOutOfOrderHoleInstances()
    {
        for (int index : List.of(0, 1, 3))
        {
            var changed = repair.deepCopy();
            point(changed, index, 0).put("id", changed.get("items").get(index).get("itemId").stringValue() + "/other");
            assertNull(extract(original, changed));
        }
        String prefix = FAMILY + "/holeDiameter/";
        for (String id : List.of(prefix + "hole-0-of-1", prefix + "hole-2-of-16", prefix + "hole-1-of-7",
            prefix + "g2-hole-1-of-8", OTHER + "/holeDiameter/hole-1-of-8", FAMILY + "/pitchDiameter/hole-1-of-8"))
        {
            var changed = repair.deepCopy();
            point(changed, 2, 1).put("id", id);
            assertNull(extract(original, changed), id);
        }
        point(repair, 2, 1).put("id", prefix + "hole-1-of-4");
        point(repair, 2, 2).put("id", prefix + "hole-1-of-8");
        var mismatch = assertThrows(ResponseStatusException.class, () -> archived(repair));
        assertEquals(409, mismatch.getStatusCode().value());
        // 归档允许整行调序。即使孔号与 ID 一致，回归也要求原始周向顺序。
        point(repair, 2, 1).put("label", "通孔 3");
        point(repair, 2, 2).put("label", "通孔 2");
        assertNull(extract(original, archived(repair)));
        assertNull(extract(original, sheet(CHILD, FAMILY, FAMILY, 0)));
    }

    @Test
    void checksBothEdgesAndAdjacentHolesInBothVersions()
    {
        for (int[] invalid : List.of(new int[] {0, 168}, new int[] {1, 132}, new int[] {1, 0},
            new int[] {3, 117}, new int[] {2, 0}, new int[] {0, 1_000_001}))
        {
            var before = original.deepCopy();
            var after = repair.deepCopy();
            for (var view : List.of(before, after))
                design(view, invalid[0]).put("nominal", invalid[1]).put("cadValue", invalid[1]);
            assertNull(extract(archived(before), archived(after)));
        }
        // PCD 150、孔径 18 时，26 孔还有间隙，27 孔已相交。
        assertNotNull(extract(original, archived(sheet(CHILD, FAMILY, FAMILY, 26))));
        assertNull(extract(original, archived(sheet(CHILD, FAMILY, FAMILY, 27))));
        assertNull(extract(archived(sheet(FAMILY, null, FAMILY, 27)), repair));
    }

    @Test
    void enforcesTheCountLimitEvenWhenMoreHolesWouldFit()
    {
        var maximum = sheet(CHILD, FAMILY, FAMILY, 1994);
        var excessive = sheet(CHILD, FAMILY, FAMILY, 1995);
        for (var view : List.of(original, maximum, excessive))
            design(view, 2).put("nominal", 0.2).put("cadValue", 0.2).put("statement", "孔径 Ø0.2 mm");
        var sample = extract(original, maximum);
        assertNotNull(sample);
        assertEquals("hole-1993-of-1994", sample.after().positions().get(1993));
        assertNull(extract(original, excessive));
    }

    private static JsonNode archived(ObjectNode root)
    {
        var archive = DrawingInspectionArchive.parse(root.get("jobId").stringValue(), root.toString());
        return JSON.readTree(archive.manifest());
    }

    private static ObjectNode design(ObjectNode root, int index)
    {
        return (ObjectNode) root.get("items").get(index).get("design");
    }

    private static ObjectNode point(ObjectNode root, int item, int index)
    {
        return (ObjectNode) root.get("items").get(item).get("positions").get(index);
    }

    private static ObjectNode sheet(String job, String parent, String family, int count)
    {
        var root = JSON.createObjectNode().put("schemaVersion", 1).put("jobId", job);
        if (parent != null) root.put("parentId", parent);
        var items = root.putArray("items");
        add(items, family, "outerDiameter", "outer", "outer", "外径", "外径", 200, parent == null ? "39" : "3D")
            .addObject().put("id", family + "/outerDiameter/outer").put("label", "外圆");
        add(items, family, "boreDiameter", "bore", "bore", "内孔直径", "内孔", 100, parent == null ? "4C" : "50")
            .addObject().put("id", family + "/boreDiameter/bore").put("label", "内孔");
        var holes = add(items, family, "holeDiameter", "holes", "hole", "通孔直径", "孔径", 18, parent == null ? "6A" : "6E");
        for (int index = 0; index < count; index++)
        {
            int divisor = BigInteger.valueOf(count).gcd(BigInteger.valueOf(index)).intValue();
            holes.addObject().put("id", family + "/holeDiameter/hole-" + index / divisor + "-of-" + count / divisor)
                .put("label", "通孔 " + (index + 1));
        }
        add(items, family, "pitchDiameter", "holes", "pitch", "分度圆直径", "分度圆直径", 150, parent == null ? "5B" : "5F")
            .addObject().put("id", family + "/pitchDiameter/group").put("label", "孔组");
        return root;
    }

    private static ArrayNode add(ArrayNode items, String family, String key, String feature, String dimension,
                                 String name, String label, int diameter, String handle)
    {
        var item = items.addObject().put("itemId", family + "/" + key);
        item.putObject("design").put("drawingId", family).put("part", "flange").put("ruleVersion", "flange-end-view/1")
            .put("featureId", feature).put("dimensionId", dimension + "-dimension").put("name", name)
            .put("statement", label + " Ø" + diameter + " mm").put("unit", "mm").put("nominal", diameter)
            .putNull("lowerLimit").putNull("upperLimit").put("cadValue", diameter).put("handle", handle);
        return item.putArray("positions");
    }
}
