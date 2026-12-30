package com.ruoyi.web.controller.cad;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Member;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

/** @author wwj */
@Service
public class DrawingRuleSourceService
{
    public record Source(String id, String name, String kind, String series, String edition, String status,
        String location, String sha256, String createdAt, @JsonInclude(JsonInclude.Include.ALWAYS) String preview) {}
    public record Page(List<Source> rows, long total) {}
    public record Metadata(String kind, String series, String edition, String status, String location)
    {
        void validate()
        {
            if (kind == null || !Set.of("FRAME", "STANDARD", "DRAWING").contains(kind)
                || status == null || !Set.of("REVIEWED", "PRODUCTION", "VOID").contains(status))
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "资料类别或状态无效");
            if (!valid(series, 64) || !valid(edition, 64) || location == null || location.isBlank()
                || location.length() > 512 || location.indexOf(0) >= 0)
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请填写系列、版次和出处，最多分别为 64、64、512 字");
        }

        private static boolean valid(String value, int limit)
        {
            return value != null && !value.isBlank() && value.equals(value.strip()) && value.length() <= limit
                && value.chars().noneMatch(Character::isISOControl);
        }
    }

    private static final String SELECT = """
        select id,file_name,kind,series,edition,source_status,source_location,sha256,created_at,preview
        from cad_rule_source where tenant_id=?
        """;
    private static final RowMapper<Source> SOURCE = (row, index) -> new Source(row.getString("id"),
        row.getString("file_name"), row.getString("kind"), row.getString("series"), row.getString("edition"),
        row.getString("source_status"), row.getString("source_location"), row.getString("sha256"),
        row.getTimestamp("created_at").toLocalDateTime().toString(), row.getString("preview"));

    private final JdbcTemplate jdbc;
    private final DrawingFeedbackService feedback;

    public DrawingRuleSourceService(JdbcTemplate jdbc, DrawingFeedbackService feedback)
    {
        this.jdbc = jdbc;
        this.feedback = feedback;
    }

    static void requireSource(JdbcTemplate jdbc, long tenantId, String sourceId, String series)
    {
        sourceId = requireId(sourceId);
        var matches = jdbc.query("""
            select series from cad_rule_source where tenant_id=? and id=? and source_status in ('REVIEWED','PRODUCTION')
            """, (row, index) -> row.getString(1), tenantId, sourceId);
        if (matches.isEmpty() || !matches.get(0).equals(series))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请选用本企业同系列、未作废的资料");
    }

    private static String requireId(String id)
    {
        if (id == null || !id.matches("(?i)" + DrawingJobController.JOB_ID))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "资料标识和请求标识须为 UUID");
        return id.toLowerCase(Locale.ROOT);
    }

    private static ResponseStatusException missing()
    {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "资料不存在或不可访问");
    }

    @Transactional(readOnly = true)
    public Page list(Long user, int pageNum, int pageSize, String keyword)
    {
        long tenant = feedback.member(user, true).tenant();
        if (pageNum < 1 || pageSize < 1 || pageSize > 50)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "页码从 1 开始，每页 1 至 50 条");
        var args = new ArrayList<Object>();
        args.add(tenant);
        String filter = "";
        if (keyword != null && !keyword.isBlank()) {
            if (keyword.length() > 512)
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "检索词最多 512 字");
            filter = " and locate(lower(?),lower(concat_ws(' ',file_name,series,edition,source_location)))>0";
            args.add(keyword.strip());
        }
        long total = jdbc.queryForObject("select count(*) from cad_rule_source where tenant_id=?" + filter,
            Long.class, args.toArray());
        args.add(pageSize);
        args.add((pageNum - 1L) * pageSize);
        var rows = jdbc.query(SELECT + filter + " order by event_id desc limit ? offset ?", SOURCE, args.toArray());
        return new Page(rows, total);
    }

    @Transactional(readOnly = true)
    public Source detail(Long user, String id)
    {
        return find(feedback.member(user, true).tenant(), id, false);
    }

    private Source find(long tenant, String id, boolean lock)
    {
        id = requireId(id);
        return jdbc.query(SELECT + " and id=?" + (lock ? " for update" : ""), SOURCE, tenant, id)
            .stream().findFirst().orElseThrow(DrawingRuleSourceService::missing);
    }

    @Transactional(readOnly = true)
    public DrawingRuleSourceFile file(Long user, String id)
    {
        return original(feedback.member(user, true).tenant(), id);
    }

    private DrawingRuleSourceFile original(long tenant, String id)
    {
        id = requireId(id);
        var file = jdbc.query("""
            select file_name,original_data,sha256 from cad_rule_source where tenant_id=? and id=?
            """, (row, index) -> new DrawingRuleSourceFile(row.getString(1), row.getBytes(2), row.getString(3)),
            tenant, id).stream().findFirst().orElseThrow(DrawingRuleSourceService::missing);
        file.verify();
        return file;
    }

    record Receipt(Source source, boolean duplicate) {}

    @Transactional
    public Source upload(Long user, String requestId, Metadata metadata, MultipartFile upload)
    {
        return importSource(user, requestId, metadata, upload).source();
    }

    @Transactional
    public Receipt importSource(Long user, String requestId, Metadata metadata, MultipartFile upload)
    {
        var member = feedback.member(user, true);
        requestId = requireId(requestId);
        metadata.validate();
        var file = DrawingRuleSourceFile.read(upload);
        String id = UUID.randomUUID().toString();
        // 唯一键串行化同租户同摘要的并发导入，已有资料的原件和出处不可覆盖。
        jdbc.update("""
            insert into cad_rule_source
            (id,tenant_id,author_id,file_name,kind,series,edition,source_status,source_location,sha256,original_data)
            values (?,?,?,?,?,?,?,?,?,?,?) on duplicate key update id=id
            """, id, member.tenant(), member.user(), file.name(), metadata.kind(), metadata.series(),
            metadata.edition(), metadata.status(), metadata.location(), file.sha256(), file.bytes());
        var source = jdbc.query(SELECT + " and sha256=? for update", SOURCE, member.tenant(), file.sha256())
            .stream().findFirst().orElseThrow(DrawingRuleSourceService::missing);
        if (!metadata.equals(new Metadata(source.kind(), source.series(), source.edition(), source.status(), source.location())))
            throw new ResponseStatusException(HttpStatus.CONFLICT, "相同文件已有不同的资料信息，请核对原资料的系列、版次、状态和出处");
        register(member, requestId, source.id(), "UPLOAD", file.name());
        if (!id.equals(source.id())) return new Receipt(source, true);
        return new Receipt(parse(member.tenant(), source, file), false);
    }

    @Transactional
    public Source retry(Long user, String id, String requestId)
    {
        var member = feedback.member(user, true);
        requestId = requireId(requestId);
        var source = find(member.tenant(), id, true);
        if (!register(member, requestId, source.id(), "RETRY", source.name())) return source;
        return parse(member.tenant(), source, original(member.tenant(), id));
    }

    private Source parse(long tenant, Source source, DrawingRuleSourceFile file)
    {
        String preview = file.preview();
        if (preview == null || preview.equals(source.preview())) return source;
        jdbc.update("update cad_rule_source set preview=? where tenant_id=? and id=?", preview, tenant, source.id());
        return find(tenant, source.id(), true);
    }

    private boolean register(Member member, String requestId, String sourceId, String action, String filename)
    {
        try {
            jdbc.update("""
                insert into cad_rule_source_request (tenant_id,actor_id,request_id,source_id,request_action,file_name)
                values (?,?,?,?,?,?)
                """, member.tenant(), member.user(), requestId, sourceId, action, filename);
            return true;
        } catch (DuplicateKeyException duplicate) {
            var prior = jdbc.query("""
                select source_id,request_action,file_name from cad_rule_source_request
                where tenant_id=? and actor_id=? and request_id=? for update
                """, (row, index) -> sourceId.equals(row.getString(1)) && action.equals(row.getString(2))
                && filename.equals(row.getString(3)), member.tenant(), member.user(), requestId);
            if (prior.isEmpty() || !prior.get(0))
                throw new ResponseStatusException(HttpStatus.CONFLICT, "请求标识已用于其他资料或操作");
            return false;
        }
    }
}
