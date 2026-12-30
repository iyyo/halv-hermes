package com.ruoyi.web.controller.cad;

import com.ruoyi.common.annotation.Anonymous;
import com.ruoyi.common.core.domain.AjaxResult;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

/** @author wwj */
@RestController
public class DrawingMeasurementController
{
    private final DesktopKeys keys;
    private final DrawingMeasurementService service;

    public DrawingMeasurementController(DesktopKeys keys, DrawingMeasurementService service)
    {
        this.keys = keys;
        this.service = service;
    }

    @Anonymous
    @PostMapping("/cad/desktop/measurements")
    public AjaxResult save(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device,
        @Valid @RequestBody JsonNode body)
    {
        return AjaxResult.success(service.save(owner(key, device), device, body));
    }

    @Anonymous
    @PostMapping("/cad/desktop/measurements/history")
    public AjaxResult history(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device,
        @Valid @RequestBody JsonNode body)
    {
        return AjaxResult.success(service.history(owner(key, device), device, body));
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
        return ResponseEntity.badRequest().body(AjaxResult.error(400, "请核对实测记录的请求格式"));
    }

    private long owner(String key, String device)
    {
        Long user = keys.authorizedUser(key, device);
        if (user == null || user <= 0) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "桌面授权无效");
        return user;
    }
}
