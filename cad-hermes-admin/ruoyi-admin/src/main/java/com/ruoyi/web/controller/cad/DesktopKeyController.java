package com.ruoyi.web.controller.cad;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.util.Map;

import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import com.ruoyi.common.annotation.Anonymous;
import com.ruoyi.common.annotation.Log;
import com.ruoyi.common.core.domain.AjaxResult;
import com.ruoyi.common.enums.BusinessType;

/** Separates administrator key management from desktop credential verification. */
@RestController
public class DesktopKeyController
{
    private final DesktopKeys keys;

    public DesktopKeyController(DesktopKeys keys)
    {
        this.keys = keys;
    }

    public record IssueRequest(long userId, @NotBlank @Size(max = 100) String label, Integer years) { }

    public record UpdateRequest(@NotBlank @Size(max = 100) String label) { }

    @PreAuthorize("@ss.hasRole('admin')")
    @GetMapping("/cad/manage/keys")
    public AjaxResult list()
    {
        return AjaxResult.success(keys.list());
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @Log(title = "查看激活码", businessType = BusinessType.OTHER, isSaveResponseData = false)
    @GetMapping("/cad/manage/keys/{id}")
    public ResponseEntity<AjaxResult> details(@PathVariable long id)
    {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
            .body(keys.findCode(id).map(AjaxResult::success).orElseGet(() -> AjaxResult.error("授权码不存在")));
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @Log(title = "桌面密钥", businessType = BusinessType.INSERT, isSaveResponseData = false)
    @PostMapping("/cad/manage/keys")
    public ResponseEntity<AjaxResult> issue(@Valid @RequestBody IssueRequest request)
    {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
            .body(AjaxResult.success(Map.of("key", keys.issue(request.userId(), request.label(), request.years()))));
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @Log(title = "桌面密钥", businessType = BusinessType.UPDATE)
    @PutMapping("/cad/manage/keys/{id}")
    public AjaxResult update(@PathVariable long id, @Valid @RequestBody UpdateRequest request)
    {
        return keys.updateLabel(id, request.label()) ? AjaxResult.success() : AjaxResult.error("授权码不存在");
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @Log(title = "桌面密钥", businessType = BusinessType.UPDATE)
    @DeleteMapping("/cad/manage/keys/{id}")
    public AjaxResult revoke(@PathVariable long id)
    {
        return keys.revoke(id) ? AjaxResult.success() : AjaxResult.error("密钥不存在或已撤销");
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @Log(title = "桌面密钥", businessType = BusinessType.DELETE)
    @DeleteMapping("/cad/manage/keys/{id}/record")
    public AjaxResult delete(@PathVariable long id)
    {
        return keys.delete(id) ? AjaxResult.success() : AjaxResult.error("授权码不存在");
    }

    @Anonymous
    @PostMapping("/cad/desktop/activate")
    public ResponseEntity<AjaxResult> activate(
        @RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device)
    {
        return accessResult(keys.activate(key, device));
    }

    @Anonymous
    @GetMapping("/cad/desktop/access")
    public ResponseEntity<AjaxResult> access(
        @RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device)
    {
        return accessResult(keys.accepts(key, device));
    }

    private ResponseEntity<AjaxResult> accessResult(boolean authorized)
    {
        if (!authorized)
        {
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).cacheControl(CacheControl.noStore())
                .body(AjaxResult.error(401, "激活码无效、已停用、已过期或已绑定其他设备"));
        }
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
            .body(AjaxResult.success(Map.of("authorized", true)));
    }
}
