package com.ruoyi.web.controller.cad;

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
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

/** @author wwj */
@RestController
@RequestMapping("/cad/manage")
@PreAuthorize("@ss.hasPermi('cad:feedback:manage')")
public class DrawingRegressionController
{
    private final DrawingRegressionService service;

    public DrawingRegressionController(DrawingRegressionService service)
    {
        this.service = service;
    }

    @GetMapping("/drawing-feedback/{id}/regression")
    public AjaxResult preview(@PathVariable String id)
    {
        return AjaxResult.success(service.preview(SecurityUtils.getUserId(), id));
    }

    @PostMapping("/drawing-feedback/{id}/regression")
    public AjaxResult approve(@PathVariable String id, @RequestBody JsonNode input)
    {
        if (!input.isObject() || input.size() != 3 || !input.path("revision").isIntegralNumber()
            || !input.path("revision").canConvertToInt() || !input.path("digest").isString()
            || !input.path("confirmDefect").isBoolean())
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请核对工单修订和入集授权");
        var approval = new DrawingRegressionService.Approval(input.get("revision").intValue(),
            input.get("digest").stringValue(), input.get("confirmDefect").booleanValue());
        return AjaxResult.success(service.approve(SecurityUtils.getUserId(), id, approval));
    }

    @GetMapping("/drawing-regressions")
    public AjaxResult list(@RequestParam(defaultValue = "1") int page, @RequestParam(defaultValue = "20") int size)
    {
        return AjaxResult.success(service.list(SecurityUtils.getUserId(), page, size));
    }

    @GetMapping("/drawing-regressions/{id}/{revision}")
    public AjaxResult download(@PathVariable String id, @PathVariable int revision)
    {
        return AjaxResult.success(service.load(SecurityUtils.getUserId(), id, revision));
    }

    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<AjaxResult> failure(ResponseStatusException error)
    {
        int status = error.getStatusCode().value();
        return ResponseEntity.status(status).body(AjaxResult.error(status, error.getReason()));
    }

    @ExceptionHandler({HttpMessageNotReadableException.class, MethodArgumentTypeMismatchException.class})
    public ResponseEntity<AjaxResult> invalid()
    {
        return ResponseEntity.badRequest().body(AjaxResult.error(400, "请核对工单修订、入集授权及分页参数"));
    }
}
