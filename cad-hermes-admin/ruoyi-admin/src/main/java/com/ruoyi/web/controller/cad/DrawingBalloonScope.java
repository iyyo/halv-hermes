package com.ruoyi.web.controller.cad;

import com.ruoyi.web.controller.cad.DrawingBalloonRequest.Save;
import java.util.HashSet;
import java.util.Set;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;
import static com.ruoyi.web.controller.cad.DrawingBalloonRequest.text;

/**
 * 全图沿用行数组。限定工序的快照同时保存按图纸顺序选取的特性。
 * @author wwj
 */
final class DrawingBalloonScope
{
    private static final Set<String> HOLE_FEATURES = Set.of("holes", "counterbores", "countersinks");

    private DrawingBalloonScope() {}

    static JsonNode pack(JsonMapper json, Save request)
    {
        if (request.itemIds() == null) return request.rows();
        return json.createObjectNode().set("rows", request.rows()).set("itemIds", json.valueToTree(request.itemIds()));
    }

    static JsonNode rows(JsonNode stored)
    {
        return stored.isArray() ? stored : stored.required("rows");
    }

    static void unpack(ObjectNode plan, JsonNode stored)
    {
        plan.set("rows", rows(stored));
        if (stored.isArray()) plan.remove("itemIds");
        else plan.set("itemIds", stored.required("itemIds"));
    }

    // 全图草稿沿用导出时的完整性校验。显式范围必须能在同版归档中逐项定位。
    static void verify(JsonMapper json, Save request, DrawingInspectionArchive archive)
    {
        if (archive == null) throw new DrawingInspectionArchive.Conflict("此图版缺少检验清单，只能保存全图排布");
        var expected = new HashSet<String>();
        int selected = 0;
        for (JsonNode item : json.readTree(archive.manifest()).get("items"))
        {
            String id = text(item.get("itemId"), 512);
            if (!id.equals(request.itemIds().get(selected))) continue;
            addKeys(json, expected, request.target().mode(), id, item);
            selected++;
            if (selected == request.itemIds().size()) break;
        }
        if (selected != request.itemIds().size())
            throw new DrawingInspectionArchive.Conflict("工序检验特性或顺序与图版清单不符");

        var active = new HashSet<String>();
        for (JsonNode row : request.rows())
            if (!row.get("retired").booleanValue()) active.add(row.get("key").stringValue());
        if (!expected.equals(active))
            throw new DrawingInspectionArchive.Conflict("有效气泡须与工序所选特性及全部孔位一致");
    }

    private static void addKeys(JsonMapper json, Set<String> keys, String mode, String id, JsonNode item)
    {
        JsonNode design = item.get("design");
        String feature = text(design.get("featureId"), 512);
        // 分度圆与孔径共用特征。逐孔时沉孔按对应通孔编号，其他特性仍共用一个气泡。
        if (!"hole".equals(mode) || !"flange".equals(design.get("part").stringValue())
            || id.endsWith("/pitchDiameter") || !HOLE_FEATURES.contains(feature.substring(feature.lastIndexOf('-') + 1)))
        {
            keys.add(json.writeValueAsString(new String[] { id, null }));
            return;
        }
        for (JsonNode position : item.get("positions"))
        {
            String instance = text(position.get("id"), 512).substring(id.length() + 1);
            keys.add(json.writeValueAsString(new String[] { id, DrawingFlangePoint.throughHole(instance) }));
        }
    }
}
