package com.ruoyi.web.controller.cad;

import com.ruoyi.common.annotation.Anonymous;
import com.ruoyi.common.core.domain.AjaxResult;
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

/**
 * 桌面端按图版和工序读写检验气泡草稿。
 * @author wwj
 */
@RestController
public class DrawingBalloonController
{
    private final DesktopKeys keys;
    private final DrawingBalloonService service;

    public DrawingBalloonController(DesktopKeys keys, DrawingBalloonService service)
    {
        this.keys = keys;
        this.service = service;
    }

    @Anonymous
    @PostMapping("/cad/desktop/balloons/read")
    public AjaxResult read(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device,
        @RequestBody JsonNode body)
    {
        return AjaxResult.success(service.read(owner(key, device), device, body));
    }

    @Anonymous
    @PostMapping("/cad/desktop/balloons")
    public AjaxResult save(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device,
        @RequestBody JsonNode body)
    {
        return AjaxResult.success(service.save(owner(key, device), device, body));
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
        var result = AjaxResult.error(status, error.getReason());
        if (error instanceof DrawingInspectionArchive.Conflict)
            result.put("reason", "INSPECTION_MISMATCH");
        return ResponseEntity.status(status).body(result);
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<AjaxResult> invalidRequest()
    {
        return ResponseEntity.badRequest().body(AjaxResult.error(400, "请核对检验气泡的请求格式"));
    }
}
