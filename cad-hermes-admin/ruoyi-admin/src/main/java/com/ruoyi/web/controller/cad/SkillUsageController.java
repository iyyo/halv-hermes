package com.ruoyi.web.controller.cad;

import java.util.Map;
import java.util.ArrayList;
import java.util.List;
import com.ruoyi.common.annotation.Anonymous;
import com.ruoyi.common.core.domain.AjaxResult;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

/** @author wwj */
@RestController
public class SkillUsageController
{
    private final JdbcTemplate jdbc;
    private final DesktopKeys keys;
    private final SkillGroups groups;

    public SkillUsageController(JdbcTemplate jdbc, DesktopKeys keys, SkillGroups groups)
    {
        this.jdbc = jdbc;
        this.keys = keys;
        this.groups = groups;
    }

    public record Invocation(String eventId, String skillId, String version, String groupId, Integer groupRevision,
        String catalogRevision, String invocationSource) { }

    @Anonymous
    @Transactional
    @PostMapping("/cad/desktop/skill-usage")
    public ResponseEntity<?> report(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device, @RequestBody Invocation event)
    {
        if (!keys.accepts(key, device)) return ResponseEntity.status(401).build();
        if (event.eventId() == null || !event.eventId().matches("[a-f0-9-]{36}")
            || event.skillId() == null || !event.skillId().matches("[a-z][a-z0-9-]{0,63}")
            || event.version() == null || !event.version().matches("[0-9]{1,8}\\.[0-9]{1,8}\\.[0-9]{1,8}"))
            return ResponseEntity.badRequest().build();
        boolean hasRoute = event.groupId() != null || event.groupRevision() != null || event.catalogRevision() != null
            || event.invocationSource() != null;
        if (hasRoute && !validRoute(event)) return ResponseEntity.badRequest().build();
        jdbc.update("""
            insert into cad_skill_usage(event_id, skill_id, version, user_id, device_fingerprint)
            select ?, p.skill_id, p.version, k.user_id, k.device_fingerprint
            from cad_skill_package p cross join cad_desktop_key k
            where p.skill_id = ? and p.version = ? and k.key_digest = ? and k.device_fingerprint = ?
            and k.revoked = false and (k.expires_at is null or k.expires_at > current_timestamp)
            on duplicate key update event_id = event_id
            """, event.eventId(), event.skillId(), event.version(), DesktopKeys.digest(key), device);
        if (hasRoute)
            jdbc.update("""
                insert into cad_skill_route_usage(event_id, group_id, group_revision, catalog_revision, skill_id, version,
                    user_id, device_fingerprint)
                select ?, ?, ?, ?, ?, ?, k.user_id, k.device_fingerprint from cad_desktop_key k
                where k.key_digest = ? and k.device_fingerprint = ? and k.revoked = false
                    and (k.expires_at is null or k.expires_at > current_timestamp)
                on duplicate key update event_id = event_id
                """, event.eventId(), event.groupId(), event.groupRevision(), event.catalogRevision(), event.skillId(),
                event.version(), DesktopKeys.digest(key), device);
        return ResponseEntity.noContent().build();
    }

    private boolean validRoute(Invocation event)
    {
        if (event.groupId() == null || !event.groupId().matches("[a-z][a-z0-9-]{0,63}")
            || event.groupRevision() == null || event.groupRevision() < 1
            || event.catalogRevision() == null || !event.catalogRevision().matches("catalog-[a-f0-9]{24}")
            || !"semantic".equals(event.invocationSource())) return false;
        var catalog = groups.catalog();
        if (!catalog.catalogRevision().equals(event.catalogRevision())) return false;
        return catalog.groups().stream().filter(group -> group.groupId().equals(event.groupId())
                && group.revision() == event.groupRevision() && group.automaticRouting())
            .flatMap(group -> group.members().stream())
            .anyMatch(member -> member.automaticRouting() && member.skillId().equals(event.skillId())
                && member.version().equals(event.version()));
    }

    @GetMapping("/cad/manage/skill-usage")
    @PreAuthorize("@ss.hasRole('admin')")
    public AjaxResult list(@RequestParam String skillId, @RequestParam String version,
        @RequestParam(defaultValue = "") String user, @RequestParam(defaultValue = "1") int page,
        @RequestParam(defaultValue = "10") int limit)
    {
        int size = Math.max(1, Math.min(100, limit));
        int offset = (Math.max(1, Math.min(100000, page)) - 1) * size;
        String from = " from cad_skill_usage e left join sys_user u on u.user_id = e.user_id "
            + "left join cad_skill_route_usage r on r.event_id = e.event_id where e.skill_id = ? and e.version = ?";
        var filters = new ArrayList<Object>(List.of(skillId, version));
        if (!user.isBlank())
        {
            from += " and u.user_name = ?";
            filters.add(user);
        }
        Long total = jdbc.queryForObject("select count(*)" + from, Long.class, filters.toArray());
        filters.add(size);
        filters.add(offset);
        var rows = jdbc.query("select e.user_id, u.user_name, e.version, e.used_at, r.group_id, r.group_revision" + from
            + " order by e.used_at desc, e.event_id limit ? offset ?", (row, index) -> Map.of(
                "userId", row.getLong("user_id"), "userName", row.getString("user_name") == null ? "已删除用户" : row.getString("user_name"),
                "version", row.getString("version"), "usedAt", row.getTimestamp("used_at").toLocalDateTime().toString(),
                "groupId", row.getString("group_id") == null ? "" : row.getString("group_id"),
                "groupRevision", row.getObject("group_revision") == null ? 0 : row.getInt("group_revision")),
            filters.toArray());
        return AjaxResult.success(Map.of("rows", rows, "total", total));
    }
}
