package com.ruoyi.web.controller.cad;

import com.ruoyi.common.core.domain.AjaxResult;
import com.ruoyi.common.utils.SecurityUtils;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.server.ResponseStatusException;

/** @author wwj */
@RestController
public class DrawingQualityController
{
    private final DrawingQualityService service;

    public DrawingQualityController(DrawingQualityService service)
    {
        this.service = service;
    }

    @PreAuthorize("@ss.hasPermi('cad:feedback:manage')")
    @GetMapping("/cad/manage/drawing-quality")
    public AjaxResult quality(@RequestParam(required = false) String from, @RequestParam(required = false) String to,
        @RequestParam(required = false) String ruleVersion, @RequestParam(required = false) DrawingQualityService.Metric metric,
        @RequestParam(defaultValue = "1") int page, @RequestParam(defaultValue = "20") int size)
    {
        return AjaxResult.success(service.query(SecurityUtils.getUserId(), from, to, ruleVersion, metric, page, size));
    }

    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<AjaxResult> failure(ResponseStatusException error)
    {
        int status = error.getStatusCode().value();
        return ResponseEntity.status(status).body(AjaxResult.error(status, error.getReason()));
    }

    @ExceptionHandler(MethodArgumentTypeMismatchException.class)
    public ResponseEntity<AjaxResult> invalidParameter()
    {
        return ResponseEntity.badRequest().body(AjaxResult.error(400, "请核对质量指标和分页参数"));
    }
}
