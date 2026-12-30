package com.ruoyi.web.controller.cad;

import com.ruoyi.common.annotation.Anonymous;
import com.ruoyi.common.core.domain.AjaxResult;
import com.ruoyi.common.utils.SecurityUtils;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

/** @author wwj */
@RestController
public class DrawingFeedbackController
{
    private final DesktopKeys keys;
    private final DrawingFeedbackService service;

    public DrawingFeedbackController(DesktopKeys keys, DrawingFeedbackService service)
    {
        this.keys = keys;
        this.service = service;
    }

    private long owner(String key, String device)
    {
        Long user = keys.authorizedUser(key, device);
        if (user == null || user <= 0) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "桌面授权无效");
        return user;
    }

    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<AjaxResult> failure(ResponseStatusException error)
    {
        int status = error.getStatusCode().value();
        return ResponseEntity.status(status).body(AjaxResult.error(status, error.getReason()));
    }

    @ExceptionHandler({HttpMessageNotReadableException.class, MethodArgumentNotValidException.class})
    public ResponseEntity<AjaxResult> invalidRequest()
    {
        return ResponseEntity.badRequest().body(AjaxResult.error(400, "请核对请求标识、评价和反馈内容"));
    }

    @Anonymous
    @GetMapping("/cad/desktop/drawing-versions/{id}/rating")
    public AjaxResult rating(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device, @PathVariable("id") String drawingId)
    {
        return AjaxResult.success(service.rating(owner(key, device), device, drawingId));
    }

    @Anonymous
    @PutMapping("/cad/desktop/drawing-versions/{id}/rating")
    public AjaxResult rate(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device, @PathVariable("id") String drawingId,
        @Valid @RequestBody DrawingRatingHistory.Request input)
    {
        return AjaxResult.success(service.rate(owner(key, device), device, drawingId, input));
    }

    @Anonymous
    @PostMapping("/cad/desktop/drawing-feedback")
    public AjaxResult create(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device,
        @Valid @RequestBody DrawingFeedbackService.Create input)
    {
        return AjaxResult.success(service.create(owner(key, device), device, input));
    }

    @Anonymous
    @GetMapping("/cad/desktop/drawing-feedback")
    public AjaxResult own(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device,
        @RequestParam String drawingId, @RequestParam(defaultValue = "1") int page)
    {
        return AjaxResult.success(service.own(owner(key, device), device, drawingId, page));
    }

    @Anonymous
    @GetMapping("/cad/desktop/drawing-feedback/{id}")
    public AjaxResult desktopDetail(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device, @PathVariable String id,
        @RequestParam String drawingId)
    {
        return AjaxResult.success(service.desktopDetail(owner(key, device), device, drawingId, id));
    }

    @Anonymous
    @PostMapping("/cad/desktop/drawing-feedback/{id}/actions")
    public AjaxResult desktopChange(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device, @PathVariable String id,
        @RequestParam String drawingId, @Valid @RequestBody DrawingFeedbackService.Change input)
    {
        return AjaxResult.success(service.desktopChange(owner(key, device), device, drawingId, id, input));
    }

    @PreAuthorize("@ss.hasPermi('cad:feedback:manage')")
    @GetMapping("/cad/manage/drawing-feedback")
    public AjaxResult list(@RequestParam(required = false) DrawingFeedbackService.State state,
        @RequestParam(defaultValue = "1") int page, @RequestParam(defaultValue = "20") int size)
    {
        return AjaxResult.success(service.list(SecurityUtils.getUserId(), state, page, size));
    }

    @PreAuthorize("@ss.hasPermi('cad:feedback:manage')")
    @GetMapping("/cad/manage/drawing-feedback/{id}")
    public AjaxResult detail(@PathVariable String id)
    {
        return AjaxResult.success(service.detail(SecurityUtils.getUserId(), id, true));
    }

    @PreAuthorize("@ss.hasPermi('cad:feedback:manage')")
    @GetMapping("/cad/manage/drawing-feedback/{id}/repairs")
    public AjaxResult repairs(@PathVariable String id)
    {
        return AjaxResult.success(service.repairs(SecurityUtils.getUserId(), id));
    }

    @PreAuthorize("@ss.hasPermi('cad:feedback:manage')")
    @PostMapping("/cad/manage/drawing-feedback/{id}/transitions")
    public AjaxResult transition(@PathVariable String id, @Valid @RequestBody DrawingFeedbackService.Change input)
    {
        return AjaxResult.success(service.change(SecurityUtils.getUserId(), id, input, true));
    }
}
