package com.ruoyi.web.controller.cad;

import com.ruoyi.web.controller.cad.DrawingReportService.Access;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;
import static com.ruoyi.web.controller.cad.DrawingBalloonRequest.fields;
import static com.ruoyi.web.controller.cad.DrawingBalloonRequest.text;

/**
 * 在首次出图时固定测点与 CAD 标注的对应关系。归档不依赖气泡编号、工序或实测记录。
 * @author wwj
 */
record DrawingInspectionArchive(String manifest, String parentId, Map<String, JsonNode> designs,
                                Map<String, Integer> pointCounts)
{
    private static final JsonMapper JSON = JsonMapper.builder()
        .enable(DeserializationFeature.FAIL_ON_READING_DUP_TREE_KEY, DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
        .build();

    static DrawingInspectionArchive read(String job, MultipartFile file) throws IOException
    {
        if (file == null) return null;
        if (file.getSize() > 8L * 1024 * 1024)
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "图版检验清单超过 8 MiB");
        try
        {
            return parse(job, StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(file.getBytes())).toString());
        }
        catch (CharacterCodingException error)
        {
            throw invalid("检验清单应使用 UTF-8 编码");
        }
    }

    static DrawingInspectionArchive parse(String job, String source)
    {
        JsonNode root;
        try
        {
            root = JSON.readTree(source);
        }
        catch (JacksonException error)
        {
            throw invalid("检验清单 JSON 无效");
        }
        String parent = null;
        if (root != null && root.has("parentId"))
        {
            fields(root, "schemaVersion", "jobId", "parentId", "items");
            parent = root.get("parentId").stringValue("");
            if (!parent.matches(DrawingJobController.JOB_ID) || parent.equals(job))
                throw invalid("改版须关联有效的原图版");
        }
        else fields(root, "schemaVersion", "jobId", "items");
        JsonNode version = root.get("schemaVersion");
        if (!version.isIntegralNumber() || !version.canConvertToInt() || version.intValue() != 1
            || !job.equals(root.get("jobId").stringValue("")))
            throw invalid("检验清单版本或图版标识不符");
        JsonNode items = root.get("items");
        if (!items.isArray() || items.isEmpty()) throw invalid("缺少图版检验特性");

        var points = JSON.createArrayNode();
        var designs = new HashMap<String, JsonNode>();
        var pointCounts = new LinkedHashMap<String, Integer>();
        var associations = new DrawingReportPositions();
        var handles = new HashSet<Long>();
        var dimensions = new HashSet<String>();
        for (JsonNode item : items)
        {
            fields(item, "itemId", "design", "positions");
            String id = text(item.get("itemId"), 512);
            JsonNode positions = item.get("positions");
            if (!positions.isArray() || positions.isEmpty() || positions.size() > 8192 - points.size())
                throw invalid("每项须有测点，图版最多 8192 个测点");
            if (pointCounts.putIfAbsent(id, positions.size()) != null) throw invalid("图版检验特性重复");
            if (!(item.get("design") instanceof ObjectNode shared) || shared.has("positionLabel"))
                throw invalid("检验特性设计数据无效");

            for (int i = 0; i < positions.size(); i++)
            {
                JsonNode position = positions.get(i);
                fields(position, "id", "label");
                String positionId = text(position.get("id"), 512);
                var input = shared.deepCopy().put("positionLabel", text(position.get("label"), 512));
                ObjectNode design = DrawingMeasurementRequest.design(input, id, positionId);
                DrawingReportSnapshot.verifyIdentity(id, positionId, design);
                if (i == 0)
                    checkItem(points.isEmpty() ? design : points.get(0).get("design"), design, dimensions, handles);
                var point = points.addObject().put("itemId", id).put("positionId", positionId);
                point.set("design", design);
                associations.verify(point, design);
                if (designs.putIfAbsent(DrawingReportRequest.pointKey(point), design) != null)
                    throw invalid("同一检验特性的测点重复");
            }
        }
        associations.verifySquareSides();
        DrawingReportSnapshot.verifyPatterns(points);
        DrawingReportSnapshot.verifyHoleLabels(points);
        if (parent != null && job.equals(points.get(0).get("design").get("drawingId").stringValue()))
            throw invalid("图纸首版不能关联父版");
        return new DrawingInspectionArchive(source, parent, designs, pointCounts);
    }

    private static void checkItem(JsonNode first, JsonNode design, Set<String> dimensions, Set<Long> handles)
    {
        if (!first.get("drawingId").equals(design.get("drawingId")) || !first.get("part").equals(design.get("part"))
            || !first.get("ruleVersion").equals(design.get("ruleVersion")))
            throw invalid("检验清单包含不同图纸或规则版本");
        if (!dimensions.add(design.get("dimensionId").stringValue())) throw invalid("检验特性重复引用标注");
        JsonNode handle = design.get("handle");
        if (handle.isNull() && design.get("cadValue").isNull()) return;
        if (design.get("cadValue").isNull() || !DrawingMeasurementRequest.CAD_HANDLE.matcher(handle.stringValue("")).matches()
            || !handles.add(Long.parseUnsignedLong(handle.stringValue(), 16)))
            throw invalid("图版 CAD 回读与标注句柄缺失或重复");
    }

    void insert(JdbcTemplate jdbc, String job)
    {
        jdbc.update("insert into cad_drawing_inspection_archive (job_id,manifest_json) values (?,?)", job, manifest);
        if (parentId != null)
            jdbc.update("insert into cad_drawing_revision (job_id,parent_id) values (?,?)", job, parentId);
    }

    // 调用方已在同一事务内按授权用户、设备锁定归档主记录。
    static DrawingInspectionArchive load(JdbcTemplate jdbc, String job)
    {
        return jdbc.query("select manifest_json from cad_drawing_inspection_archive where job_id=? for update",
            (row, index) -> parse(job, row.getString(1)), job).stream().findFirst().orElse(null);
    }

    static void verifyRetry(JdbcTemplate jdbc, String job, DrawingInspectionArchive retry)
    {
        var saved = load(jdbc, job);
        if (saved == null && retry == null) return;
        if (saved == null || retry == null || !Objects.equals(saved.parentId, retry.parentId)
            || saved.designs.size() != retry.designs.size())
            throw new Conflict("重传的检验清单与原归档不符");
        retry.designs.forEach(saved::verifyDesign);
    }

    static Set<String> verifyReport(JdbcTemplate jdbc, Access access, JsonNode itemIds, JsonNode points)
    {
        var saved = load(jdbc, access.target().jobId());
        if (saved == null)
        {
            if (itemIds != null) throw new Conflict("此图版缺少检验清单，无法核对工序范围");
            return Set.of();
        }

        var selected = saved.selectedItems(itemIds);
        int expected = saved.designs.size();
        if (!selected.isEmpty()) expected = selected.stream().mapToInt(saved.pointCounts::get).sum();
        if (expected != points.size()) throw new Conflict("检验草稿测点数量与归档清单不符");
        // 请求已按特性和测点联合去重。数量相同且每一点都在选中的归档内，才能完整覆盖该范围。
        for (JsonNode point : points)
        {
            if (!selected.isEmpty() && !selected.contains(point.get("itemId").stringValue()))
                throw new Conflict("检验草稿包含工序范围外的特性");
            saved.verifyDesign(DrawingReportRequest.pointKey(point), point.get("design"));
        }
        return selected;
    }

    // 省略范围才代表全图。按归档顺序逐项匹配，重复、乱序和不存在的特性均无法匹配完。
    private Set<String> selectedItems(JsonNode itemIds)
    {
        if (itemIds == null) return Set.of();
        if (!itemIds.isArray() || itemIds.isEmpty() || itemIds.size() > 2048)
            throw new Conflict("已保存的工序检验范围无效");
        var selected = new HashSet<String>();
        for (String id : pointCounts.keySet())
        {
            if (!id.equals(itemIds.get(selected.size()).stringValue(""))) continue;
            selected.add(id);
            if (selected.size() == itemIds.size()) return selected;
        }
        throw new Conflict("工序检验特性或顺序与图版清单不符");
    }

    void verifyMeasurement(DrawingMeasurementRequest.Submission request)
    {
        var target = request.target();
        verifyDesign(target.itemId() + '\0' + target.positionId(), request.design());
    }

    private void verifyDesign(String key, JsonNode submitted)
    {
        JsonNode expected = designs.get(key);
        if (expected == null || !expected.equals(DrawingMeasurementService::compareDesign, submitted))
            throw new Conflict("测点、标注句柄或设计值与同版检验清单不符");
    }

    private static ResponseStatusException invalid(String message)
    {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, message);
    }

    static final class Conflict extends ResponseStatusException
    {
        Conflict(String message)
        {
            super(HttpStatus.CONFLICT, message);
        }
    }
}
