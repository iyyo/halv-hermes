package com.ruoyi.web.controller.cad;

import com.ruoyi.web.controller.cad.DrawingReportRequest.Create;
import com.ruoyi.web.controller.cad.DrawingReportService.Access;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * 在图版锁内按测点冻结最新记录，复测另取直接前次读数。两次查询使用相同的归档和成员范围。
 * @author wwj
 */
final class DrawingReportMeasurements
{
    private static final int QUERY_SIZE = 500;
    private static final String SCOPE = """
        from cad_drawing_measurement
        where tenant_id=? and user_id=? and device_fingerprint=? and job_id=? and created_at>=?
        """;
    private static final String LATEST = DrawingMeasurementService.SELECT
        + " from cad_drawing_measurement where event_id in (select max(event_id) "
        + SCOPE + " and operation_name=? and batch_no=? and piece_no=? group by target_hash)";
    private static final String PREVIOUS = DrawingMeasurementService.SELECT + SCOPE + " and id in (%s)";

    private DrawingReportMeasurements() {}

    static Map<String, JsonNode> load(JdbcTemplate jdbc, JsonMapper json, Access access, Create request)
    {
        return load(jdbc, json, access, request, Set.of());
    }

    static Map<String, JsonNode> load(JdbcTemplate jdbc, JsonMapper json, Access access, Create request,
                                      Set<String> selected)
    {
        // 按已保存的工序范围筛选特性，范围内仍须查出所有测点，防止漏掉没有对应气泡的实测。
        var latest = new HashMap<String, JsonNode>();
        var owner = access.owner();
        var job = access.target().jobId();
        jdbc.query(LATEST, row -> {
            // 数据库排序规则可能忽略大小写，件号、批次和工序须与桌面逐字一致。
            if (!request.target().operation().equals(row.getString("operation_name"))
                || !request.batch().equals(row.getString("batch_no")) || !request.piece().equals(row.getString("piece_no")))
                return;
            if (!selected.isEmpty() && !selected.contains(row.getString("item_id"))) return;
            add(latest, DrawingMeasurementService.recordOf(json, row));
            if (latest.size() > request.points().size()) throw conflict("存在未关联检验测点的实测记录");
        }, owner.tenant(), owner.user(), access.device(), job, owner.since(),
            request.target().operation(), request.batch(), request.piece());
        var ids = new ArrayList<String>();
        for (JsonNode record : latest.values())
            if (!record.get("previousId").isNull()) ids.add(record.get("previousId").stringValue());
        var previous = previousMeasurements(jdbc, json, access, ids);
        verify(request, latest, previous);
        return latest;
    }

    private static Map<String, JsonNode> previousMeasurements(JdbcTemplate jdbc, JsonMapper json, Access access,
                                                               List<String> ids)
    {
        var result = new HashMap<String, JsonNode>();
        for (int start = 0; start < ids.size(); start += QUERY_SIZE)
        {
            var batch = ids.subList(start, Math.min(start + QUERY_SIZE, ids.size()));
            var args = new ArrayList<Object>(List.of(access.owner().tenant(), access.owner().user(),
                access.device(), access.target().jobId(), access.owner().since()));
            args.addAll(batch);
            String placeholders = String.join(",", Collections.nCopies(batch.size(), "?"));
            jdbc.query(PREVIOUS.formatted(placeholders), row -> {
                add(result, DrawingMeasurementService.recordOf(json, row));
            }, args.toArray());
        }
        return result;
    }

    private static void add(Map<String, JsonNode> records, ObjectNode record)
    {
        if (records.putIfAbsent(DrawingReportRequest.pointKey(record), record) != null)
            throw conflict("同一检验测点存在重复实测记录");
    }

    private static void verify(Create request, Map<String, JsonNode> latest, Map<String, JsonNode> previous)
    {
        int measured = 0;
        int retested = 0;
        for (JsonNode point : request.points())
        {
            String key = DrawingReportRequest.pointKey(point);
            var record = (ObjectNode) latest.get(key);
            if (record == null) continue;
            checkTarget(request, point, record);
            measured++;
            JsonNode id = record.get("previousId");
            if (id.isNull()) continue;
            JsonNode prior = previous.get(key);
            if (prior == null || !id.equals(prior.get("id")) || id.equals(record.get("id")))
                throw conflict("复测引用的上次记录缺失或与测点不符");
            checkTarget(request, point, prior);
            record.set("previousReading", prior.required("input").required("reading"));
            retested++;
        }
        if (measured != latest.size() || retested != previous.size())
            throw conflict("存在未关联检验测点的实测记录");
    }

    private static void checkTarget(Create request, JsonNode point, JsonNode record)
    {
        JsonNode scope = record.get("scope");
        if (!request.target().jobId().equals(record.get("jobId").stringValue())
            || !request.target().operation().equals(scope.get("operation").stringValue())
            || !request.batch().equals(scope.get("batch").stringValue())
            || !request.piece().equals(scope.get("piece").stringValue())
            || !record.get("design").equals(DrawingMeasurementService::compareDesign, point.get("design")))
            throw conflict("实测与同版检验特性、工序或工件不一致");
    }

    private static ResponseStatusException conflict(String message)
    {
        return new ResponseStatusException(HttpStatus.CONFLICT, message);
    }
}
