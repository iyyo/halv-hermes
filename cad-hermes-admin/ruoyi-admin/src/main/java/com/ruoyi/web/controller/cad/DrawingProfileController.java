package com.ruoyi.web.controller.cad;

import java.util.List;
import java.util.Map;

import com.ruoyi.common.core.domain.AjaxResult;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** Publishes immutable drawing profiles with an optimistic revision check. */
@RestController
@PreAuthorize("@ss.hasRole('admin')")
@RequestMapping("/cad/manage/drawing-profiles/{id}")
public class DrawingProfileController
{
    private final JdbcTemplate jdbc;
    private final TransactionTemplate tx;
    private final DrawingToolInvocations tools;

    public DrawingProfileController(JdbcTemplate jdbc, TransactionTemplate tx, DrawingToolInvocations tools)
    {
        this.jdbc = jdbc;
        this.tx = tx;
        this.tools = tools;
    }

    @GetMapping
    public AjaxResult history(@PathVariable String id)
    {
        return AjaxResult.success(jdbc.query("""
            select revision, default_model_id, skill_id, skill_version, min_client_version
            from cad_drawing_profile_version where profile_id = ? order by revision desc
            """, (row, index) -> new Version(row.getInt("revision"), row.getLong("default_model_id"),
                row.getString("skill_id"), row.getString("skill_version"), row.getString("min_client_version"), List.of(), Map.of()), id)
            .stream().map(row -> {
                var versions = tools.toolVersions(id, row.revision());
                return new Version(row.revision(), row.defaultModelId(), row.skillId(), row.skillVersion(),
                    row.minClientVersion(), List.copyOf(versions.keySet()), versions);
            }).toList());
    }

    @PostMapping("/publish")
    public ResponseEntity<AjaxResult> publish(@PathVariable String id, @Valid @RequestBody Publication input)
    {
        if (!id.matches("[a-zA-Z0-9_-]{1,64}") || !"omnicad-drafting".equals(input.skillId())
            || !"1.3.0".equals(input.skillVersion()) || input.toolIds().size() > 1 ||
            (input.toolIds().isEmpty() != (input.toolVersion() == null)) ||
            input.toolIds().stream().anyMatch(tool -> tool == null || !tools.enabled(tool) || tools.connector(tool, input.toolVersion()) == null))
        {
            return ResponseEntity.badRequest().body(AjaxResult.error("技能版本不受支持，或受管工具未启用"));
        }
        int revision = input.expectedRevision() + 1;
        try
        {
            Integer inserted = tx.execute(status -> {
            int count = jdbc.update("""
                insert into cad_drawing_profile_version
                    (profile_id, revision, default_model_id, skill_id, skill_version, min_client_version)
                select ?, ?, model.id, ?, ?, ? from cad_desktop_model model
                where model.id = ? and model.enabled = true
                    and ? = (select coalesce(max(version.revision), 0)
                        from cad_drawing_profile_version version where version.profile_id = ?)
                """, id, revision, input.skillId(), input.skillVersion(), input.minClientVersion(),
                input.defaultModelId(), input.expectedRevision(), id);
            if (count == 1 && !input.toolIds().isEmpty())
            {
                jdbc.update("insert into cad_drawing_profile_tool (profile_id, profile_revision, tool_id, tool_version) values (?, ?, ?, ?)",
                    id, revision, input.toolIds().get(0), input.toolVersion());
            }
            return count;
            });
            if (Integer.valueOf(1).equals(inserted))
            {
                return ResponseEntity.ok(AjaxResult.success(Map.of("profileVersion", revision)));
            }
        }
        catch (DuplicateKeyException | PessimisticLockingFailureException conflict)
        {
            return conflict();
        }
        Integer latest = jdbc.queryForObject("select coalesce(max(revision), 0) from cad_drawing_profile_version where profile_id = ?", Integer.class, id);
        if (latest != null && latest.intValue() != input.expectedRevision()) return conflict();
        return ResponseEntity.badRequest().body(AjaxResult.error("默认模型不存在或已停用"));
    }

    private static ResponseEntity<AjaxResult> conflict()
    {
        return ResponseEntity.status(409).body(AjaxResult.error(409, "配置已更新，请刷新后重试"));
    }

    public record Publication(@NotNull @Min(0) @Max(2147483646) Integer expectedRevision, @Min(1) long defaultModelId,
        @NotBlank String skillId, @NotBlank String skillVersion, @NotNull List<Long> toolIds,
        @NotBlank @Pattern(regexp = "[0-9]{1,8}\\.[0-9]{1,8}\\.[0-9]{1,8}") String minClientVersion,
        @Min(2) Integer toolVersion) {}

    public record Version(int revision, long defaultModelId, String skillId, String skillVersion, String minClientVersion,
        List<Long> toolIds, Map<Long, Integer> toolVersions) {}
}
