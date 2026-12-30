package com.ruoyi.web.controller.cad;

import com.ruoyi.common.core.domain.AjaxResult;
import com.ruoyi.common.utils.SecurityUtils;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import java.nio.charset.StandardCharsets;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.multipart.support.MissingServletRequestPartException;
import org.springframework.web.server.ResponseStatusException;

/** @author wwj */
@RestController
@RequestMapping("/cad/manage/rule-sources")
public class DrawingRuleSourceController
{
    public record Retry(@NotNull @Pattern(regexp = "(?i)" + DrawingJobController.JOB_ID) String requestId) {}

    private final DrawingRuleSourceService service;

    public DrawingRuleSourceController(DrawingRuleSourceService service)
    {
        this.service = service;
    }

    @PreAuthorize("@ss.hasPermi('cad:rule:list')")
    @GetMapping
    public AjaxResult list(@RequestParam(defaultValue = "1") int pageNum, @RequestParam(defaultValue = "20") int pageSize,
        @RequestParam(required = false) String keyword)
    {
        return AjaxResult.success(service.list(SecurityUtils.getUserId(), pageNum, pageSize, keyword));
    }

    @PreAuthorize("@ss.hasPermi('cad:rule:edit')")
    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public AjaxResult upload(@RequestParam MultipartFile file, @RequestParam String requestId,
        @RequestParam String kind, @RequestParam String series, @RequestParam String edition,
        @RequestParam String status, @RequestParam String location)
    {
        var metadata = new DrawingRuleSourceService.Metadata(kind, series, edition, status, location);
        var receipt = service.importSource(SecurityUtils.getUserId(), requestId, metadata, file);
        String message = receipt.duplicate() ? "相同文件已入库，已定位到原资料" : "资料已入库，请核对出处";
        return AjaxResult.success(message, receipt.source());
    }

    @PreAuthorize("@ss.hasPermi('cad:rule:list')")
    @GetMapping("/{id}")
    public AjaxResult detail(@PathVariable String id)
    {
        return AjaxResult.success(service.detail(SecurityUtils.getUserId(), id));
    }

    @PreAuthorize("@ss.hasPermi('cad:rule:list')")
    @GetMapping("/{id}/file")
    public ResponseEntity<byte[]> file(@PathVariable String id)
    {
        var file = service.file(SecurityUtils.getUserId(), id);
        var disposition = ContentDisposition.attachment().filename(file.name(), StandardCharsets.UTF_8).build();
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
            .header(HttpHeaders.CONTENT_DISPOSITION, disposition.toString())
            .header("X-Content-Type-Options", "nosniff")
            .contentType(MediaType.APPLICATION_OCTET_STREAM).body(file.bytes());
    }

    @PreAuthorize("@ss.hasPermi('cad:rule:edit')")
    @PostMapping("/{id}/retry")
    public AjaxResult retry(@PathVariable String id, @Valid @RequestBody Retry input)
    {
        return AjaxResult.success(service.retry(SecurityUtils.getUserId(), id, input.requestId()));
    }

    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<AjaxResult> failure(ResponseStatusException error)
    {
        int status = error.getStatusCode().value();
        return ResponseEntity.status(status).body(AjaxResult.error(status, error.getReason()));
    }

    @ExceptionHandler({HttpMessageNotReadableException.class, MethodArgumentNotValidException.class,
        MissingServletRequestParameterException.class, MissingServletRequestPartException.class,
        MethodArgumentTypeMismatchException.class})
    public ResponseEntity<AjaxResult> invalidRequest()
    {
        return ResponseEntity.badRequest().body(AjaxResult.error(400, "请核对资料文件、请求标识和参数格式"));
    }
}
