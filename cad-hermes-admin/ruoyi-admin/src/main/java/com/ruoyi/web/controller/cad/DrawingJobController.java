package com.ruoyi.web.controller.cad;

import java.util.List;
import java.util.Map;
import tools.jackson.databind.JsonNode;

import com.ruoyi.common.annotation.Anonymous;
import com.ruoyi.common.core.domain.AjaxResult;
import com.ruoyi.common.utils.SecurityUtils;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;

/** Binds a drawing job to its activated device and immutable published model route. */
@RestController
public class DrawingJobController
{
    static final String JOB_ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
    private final DesktopKeys keys;
    private final JdbcTemplate jdbc;
    private final DrawingToolInvocations tools;

    public DrawingJobController(DesktopKeys keys, JdbcTemplate jdbc, DrawingToolInvocations tools)
    {
        this.keys = keys;
        this.jdbc = jdbc;
        this.tools = tools;
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @PostMapping("/cad/manage/drawing-tools/{toolId}/revoke")
    public ResponseEntity<AjaxResult> revokeTool(@PathVariable long toolId)
    {
        if (toolId != DrawingTools.FLANGE_REVIEW) return failure(404, "cad_tool_missing");
        jdbc.update("insert into cad_drawing_tool_revocation (tool_id) values (?) on duplicate key update tool_id = ?", toolId, toolId);
        return ResponseEntity.ok(AjaxResult.success());
    }

    @Anonymous
    @PostMapping("/cad/desktop/drawing-jobs/{jobId}/tools/{toolId}/invoke")
    public ResponseEntity<AjaxResult> invoke(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device,
        @PathVariable String jobId, @PathVariable long toolId, @Valid @RequestBody Invocation input)
    {
        if (!jobId.matches(JOB_ID) || toolId <= 0) return failure(400, "cad_tool_invalid_request");
        var result = tools.invoke(key, device, jobId, toolId, input.invocationId(), input.arguments());
        return result.status() == 200 ? ResponseEntity.ok(AjaxResult.success(result.value())) : failure(result.status(), result.code());
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @PostMapping("/cad/manage/drawing-jobs/{jobId}/tools/{toolId}/invocations/{invocationId}/reconcile")
    public ResponseEntity<AjaxResult> reconcile(@PathVariable String jobId, @PathVariable long toolId, @PathVariable String invocationId)
    {
        if (!jobId.matches(JOB_ID) || !invocationId.matches(JOB_ID) || toolId <= 0)
            return failure(400, "cad_tool_invalid_request");
        var result = tools.reconcile(jobId, toolId, invocationId, SecurityUtils.getUserId());
        return result.status() == 200 ? ResponseEntity.ok(AjaxResult.success()) : failure(result.status(), result.code());
    }

    @Anonymous
    @PostMapping("/cad/desktop/drawing-jobs")
    public ResponseEntity<AjaxResult> bind(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device, @Valid @RequestBody Request input)
    {
        if (!keys.accepts(key, device)) return failure(401, "桌面授权无效");
        var existing = find(input.jobId(), device);
        if (!existing.isEmpty()) return ResponseEntity.ok(AjaxResult.success(existing.get(0)));
        if (!input.supportedProtocolVersions().contains(1)) return failure(409, "客户端绘图协议不兼容");
        var minimum = jdbc.queryForList("""
            select min_client_version from cad_drawing_profile_version
            where profile_id = 'default' order by revision desc limit 1
            """, String.class);
        if (minimum.isEmpty()) return failure(409, "尚无生效出图配置");
        if (compareVersion(input.clientVersion(), minimum.get(0)) < 0) return failure(409, "客户端版本低于出图配置要求");
        try
        {
            jdbc.update("""
                insert into cad_drawing_job (job_id, device_fingerprint, profile_revision, model_id,
                    upstream_model, upstream_url, upstream_key, skill_id, skill_version, protocol_version)
                select ?, ?, profile.revision, model.id, model.upstream_model, model.upstream_url, model.upstream_key,
                    profile.skill_id, profile.skill_version, 1
                from cad_drawing_profile_version profile join cad_desktop_model model on model.id = profile.default_model_id
                where profile.profile_id = 'default' and profile.min_client_version = ? and model.enabled = true
                    and profile.revision = (select max(revision) from cad_drawing_profile_version where profile_id = 'default')
                """, input.jobId(), device, minimum.get(0));
        }
        catch (DuplicateKeyException concurrent)
        {
            // The existing device-scoped row determines the response.
        }
        var bound = find(input.jobId(), device);
        return bound.isEmpty() ? failure(409, "无法绑定出图配置，请刷新后重试") : ResponseEntity.ok(AjaxResult.success(bound.get(0)));
    }

    private List<Binding> find(String id, String device)
    {
        return jdbc.query("""
            select profile_revision, model_id, skill_id, skill_version, protocol_version
            from cad_drawing_job where job_id = ? and device_fingerprint = ?
            """, (row, index) -> new Binding(row.getInt(1), row.getLong(2), row.getString(3), row.getString(4),
                List.of(), row.getInt(5), Map.of()), id, device).stream().map(row -> {
                    var versions = tools.toolVersions("default", row.profileVersion());
                    return new Binding(row.profileVersion(), row.modelId(), row.skillId(), row.skillVersion(),
                        List.copyOf(versions.keySet()), row.protocolVersion(), versions);
                }).toList();
    }

    private static int compareVersion(String left, String right)
    {
        String[] a = left.split("\\.");
        String[] b = right.split("\\.");
        for (int i = 0; i < 3; i++)
        {
            int difference = Integer.compare(Integer.parseInt(a[i]), Integer.parseInt(b[i]));
            if (difference != 0) return difference;
        }
        return 0;
    }

    private static ResponseEntity<AjaxResult> failure(int status, String message)
    {
        return ResponseEntity.status(status).body(AjaxResult.error(status, message));
    }

    @ExceptionHandler({HttpMessageNotReadableException.class, MethodArgumentNotValidException.class, MethodArgumentTypeMismatchException.class})
    public ResponseEntity<AjaxResult> invalidRequest()
    {
        return failure(400, "cad_drawing_invalid_request");
    }

    @ExceptionHandler(AccessDeniedException.class)
    public ResponseEntity<AjaxResult> accessDenied()
    {
        return failure(403, "cad_drawing_forbidden");
    }

    public record Request(@NotNull @Pattern(regexp = JOB_ID) String jobId,
        @NotNull @Pattern(regexp = "[0-9]{1,8}\\.[0-9]{1,8}\\.[0-9]{1,8}") String clientVersion,
        @NotNull List<@NotNull Integer> supportedProtocolVersions) {}

    public record Binding(int profileVersion, long modelId, String skillId, String skillVersion,
        List<Long> toolIds, int protocolVersion, Map<Long, Integer> toolVersions) {}
    public record Invocation(@NotNull @Pattern(regexp = JOB_ID) String invocationId, @NotNull JsonNode arguments) {}
}
