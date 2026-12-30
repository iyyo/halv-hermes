package com.ruoyi.web.controller.cad;

import com.ruoyi.common.annotation.Anonymous;
import com.ruoyi.common.core.domain.AjaxResult;
import com.ruoyi.common.utils.SecurityUtils;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

/**
 * 企业规则按管理账号的权限和企业成员关系审核。桌面只能查询当前生效的规则。
 * @author wwj
 */
@RestController
public class DrawingRuleController
{
    private final DrawingRuleService service;
    private final DesktopKeys keys;

    public DrawingRuleController(DrawingRuleService service, DesktopKeys keys)
    {
        this.service = service;
        this.keys = keys;
    }

    @Anonymous
    @PostMapping("/cad/desktop/rules/resolve")
    public AjaxResult resolve(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device, @RequestBody JsonNode input)
    {
        Long user = keys.authorizedUser(key, device);
        if (user == null || user <= 0) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "桌面授权无效");
        return AjaxResult.success(service.resolve(user, input));
    }

    @PreAuthorize("@ss.hasPermi('cad:rule:list')")
    @GetMapping("/cad/manage/rule-candidates")
    public AjaxResult candidates(@RequestParam(required = false) String state,
        @RequestParam(defaultValue = "1") int pageNum, @RequestParam(defaultValue = "20") int pageSize)
    {
        return AjaxResult.success(service.candidates(SecurityUtils.getUserId(), state, pageNum, pageSize));
    }

    @PreAuthorize("@ss.hasPermi('cad:rule:list')")
    @GetMapping("/cad/manage/rule-candidates/{id}")
    public AjaxResult detail(@PathVariable String id)
    {
        return AjaxResult.success(service.detail(SecurityUtils.getUserId(), id));
    }

    @PreAuthorize("@ss.hasPermi('cad:rule:edit')")
    @PostMapping("/cad/manage/rule-candidates")
    public AjaxResult create(@RequestBody JsonNode input)
    {
        return AjaxResult.success(service.create(SecurityUtils.getUserId(), input));
    }

    @PreAuthorize("@ss.hasPermi('cad:rule:review')")
    @PostMapping("/cad/manage/rule-candidates/{id}/reviews")
    public AjaxResult review(@PathVariable String id, @RequestBody JsonNode input)
    {
        return AjaxResult.success(service.review(SecurityUtils.getUserId(), id, input));
    }

    @PreAuthorize("@ss.hasPermi('cad:rule:list')")
    @GetMapping("/cad/manage/rule-releases/current")
    public AjaxResult current(@RequestParam String series, @RequestParam String operation, @RequestParam String end)
    {
        return AjaxResult.success(service.current(SecurityUtils.getUserId(), series, operation, end));
    }

    @PreAuthorize("@ss.hasPermi('cad:rule:list')")
    @GetMapping("/cad/manage/rule-releases")
    public AjaxResult releases(@RequestParam(required = false) String series,
        @RequestParam(required = false) String operation, @RequestParam(required = false) String end,
        @RequestParam(defaultValue = "1") int pageNum, @RequestParam(defaultValue = "20") int pageSize)
    {
        return AjaxResult.success(service.releases(SecurityUtils.getUserId(), series, operation, end, pageNum, pageSize));
    }

    @PreAuthorize("@ss.hasPermi('cad:rule:publish')")
    @PostMapping("/cad/manage/rule-releases")
    public AjaxResult release(@RequestBody JsonNode input)
    {
        return AjaxResult.success(service.release(SecurityUtils.getUserId(), input));
    }

    @PreAuthorize("@ss.hasPermi('cad:rule:list')")
    @GetMapping("/cad/manage/rule-usage")
    public AjaxResult usage(@RequestParam String releaseId, @RequestParam(defaultValue = "1") int pageNum,
        @RequestParam(defaultValue = "20") int pageSize)
    {
        return AjaxResult.success(service.usage(SecurityUtils.getUserId(), releaseId, pageNum, pageSize));
    }

    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<AjaxResult> failure(ResponseStatusException error)
    {
        int status = error.getStatusCode().value();
        return ResponseEntity.status(status).body(AjaxResult.error(status, error.getReason()));
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<AjaxResult> invalidRequest()
    {
        return ResponseEntity.badRequest().body(AjaxResult.error(400, "请核对企业规则的请求格式"));
    }
}
