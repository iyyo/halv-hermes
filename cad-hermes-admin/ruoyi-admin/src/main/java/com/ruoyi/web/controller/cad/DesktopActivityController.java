package com.ruoyi.web.controller.cad;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import com.alibaba.fastjson2.JSON;
import com.alibaba.fastjson2.JSONException;

import com.ruoyi.common.annotation.Anonymous;
import com.ruoyi.common.core.domain.AjaxResult;
import com.ruoyi.common.core.page.TableDataInfo;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.http.HttpStatus;

@RestController
public class DesktopActivityController
{
    private static final long FILE_LIMIT = 8L * 1024 * 1024;
    private final JdbcTemplate jdbc;
    private final DesktopKeys keys;

    record ChatTurn(String model, String question, String answer, long durationMs) {}

    @Anonymous
    @PostMapping(path = "/cad/desktop/chat-turns/{turnKey}", consumes = MediaType.APPLICATION_JSON_VALUE)
    public AjaxResult archiveChat(@PathVariable String turnKey,
        @RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device,
        @RequestBody ChatTurn turn)
    {
        Long userId = keys.authorizedUser(key, device);
        if (userId == null) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED);
        if (!turnKey.matches("[0-9a-f]{64}") || !validText(turn.model(), 200)
            || !validText(turn.question(), 262144) || !validText(turn.answer(), 262144) || turn.durationMs() < 0)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        jdbc.update("""
            insert into cad_desktop_chat_turn (turn_key, user_id, model, question, answer, status, duration_ms)
            values (?, ?, ?, ?, ?, 'success', ?) on duplicate key update id = id
            """, turnKey, userId, turn.model(), turn.question(), turn.answer(), turn.durationMs());
        return AjaxResult.success();
    }

    private static boolean validText(String value, int maxLength)
    {
        return value != null && value.length() <= maxLength && !value.isBlank();
    }

    public DesktopActivityController(JdbcTemplate jdbc, DesktopKeys keys)
    {
        this.jdbc = jdbc;
        this.keys = keys;
    }

    @Anonymous
    @PostMapping(path = "/cad/desktop/drawing-archive/{id}", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public AjaxResult upload(@PathVariable String id,
        @RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device,
        @RequestParam String name, @RequestParam MultipartFile dwg,
        @RequestParam(required = false) MultipartFile pdf,
        @RequestParam(required = false) String geometry) throws IOException
    {
        Long userId = keys.authorizedUser(key, device);
        if (userId == null) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "桌面授权无效");
        if (!id.matches(DrawingJobController.JOB_ID) || name.isBlank() || name.length() > 255
            || name.chars().anyMatch(c -> c < 32 || c == 127 || c == '/' || c == '\\'))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "图纸标识或名称无效");
        byte[] drawing = validatedFile(dwg, 6, "AC10[0-9]{2}");
        byte[] preview = pdf == null ? null : validatedFile(pdf, 5, "%PDF-");
        if (preview == null)
        {
            try
            {
                if (geometry == null || geometry.length() > 262_144 || JSON.parseArray(geometry).isEmpty())
                    throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "缺少图纸预览");
            }
            catch (JSONException exception)
            {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "图纸预览格式无效");
            }
        }
        try
        {
            jdbc.update("""
                insert into cad_desktop_drawing_archive (id, user_id, device_fingerprint, name, dwg, pdf, geometry)
                values (?, ?, ?, ?, ?, ?, ?)
                """, id, userId, device, name, drawing, preview, preview == null ? geometry : null);
        }
        catch (DuplicateKeyException exception)
        {
            if (jdbc.queryForList("select id from cad_desktop_drawing_archive where id = ? and user_id = ? and device_fingerprint = ?",
                String.class, id, userId, device).isEmpty()) throw new ResponseStatusException(HttpStatus.CONFLICT);
        }
        return AjaxResult.success();
    }

    private static byte[] validatedFile(MultipartFile file, int length, String signature) throws IOException
    {
        if (file.getSize() > FILE_LIMIT) throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "单文件最大 8 MiB");
        if (file.getSize() <= length) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "图纸文件为空");
        byte[] data = file.getBytes();
        if (!new String(data, 0, length, StandardCharsets.US_ASCII).matches(signature))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "图纸文件格式无效");
        return data;
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @GetMapping("/cad/manage/activity/{kind}")
    public TableDataInfo list(@PathVariable String kind, @RequestParam(defaultValue = "1") int pageNum,
        @RequestParam(defaultValue = "10") int pageSize, @RequestParam(required = false) String user,
        @RequestParam(required = false) String keyword,
        @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate start,
        @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate end)
    {
        boolean chat = "chat".equals(kind);
        if (!chat && !"drawings".equals(kind)) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        if (pageNum < 1 || pageSize < 1 || pageSize > 100 || user != null && user.length() > 100
            || keyword != null && keyword.length() > 255 || start != null && end != null && start.isAfter(end))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "查询条件无效");
        String table = chat ? "cad_desktop_chat_turn" : "cad_desktop_drawing_archive";
        StringBuilder from = new StringBuilder(" from ").append(table)
            .append(" a left join sys_user u on u.user_id = a.user_id where 1 = 1");
        List<Object> args = new ArrayList<>();
        if (user != null && !user.isBlank())
        {
            from.append(" and (locate(?, u.user_name) > 0 or locate(?, u.nick_name) > 0)");
            args.add(user);
            args.add(user);
        }
        if (keyword != null && !keyword.isBlank())
        {
            from.append(chat ? " and locate(?, a.model) > 0" : " and locate(?, a.name) > 0");
            args.add(keyword);
        }
        if (start != null)
        {
            from.append(" and a.created_at >= ?");
            args.add(start);
        }
        if (end != null)
        {
            from.append(" and a.created_at < ?");
            args.add(end.plusDays(1));
        }
        Long total = jdbc.queryForObject("select count(*)" + from, Long.class, args.toArray());
        args.add(pageSize);
        args.add((pageNum - 1L) * pageSize);
        String fields = chat ? "a.model, a.status, a.duration_ms durationMs"
            : "a.name, case when a.pdf is not null then 'pdf' else 'geometry' end previewType";
        var rows = jdbc.queryForList("select a.id, a.user_id userId, u.user_name userName, a.created_at createdAt, "
            + fields + from + " order by a.created_at desc, a.id desc limit ? offset ?", args.toArray());
        var result = new TableDataInfo(rows, total == null ? 0 : total);
        result.setCode(200);
        return result;
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @GetMapping("/cad/manage/activity/drawings/{id}/geometry")
    public AjaxResult geometry(@PathVariable String id)
    {
        if (!id.matches(DrawingJobController.JOB_ID)) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        var rows = jdbc.queryForList("select geometry from cad_desktop_drawing_archive where id = ? and geometry is not null",
            String.class, id);
        if (rows.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        return AjaxResult.success(JSON.parseArray(rows.get(0)));
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @GetMapping("/cad/manage/activity/chat/{id}")
    public AjaxResult chat(@PathVariable long id)
    {
        var rows = jdbc.queryForList("select question, answer from cad_desktop_chat_turn where id = ?", id);
        if (rows.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        return AjaxResult.success(rows.get(0));
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @GetMapping("/cad/manage/activity/drawings/{id}/{format}")
    public ResponseEntity<byte[]> file(@PathVariable String id, @PathVariable String format)
    {
        boolean pdf = "pdf".equals(format);
        if (!id.matches(DrawingJobController.JOB_ID) || !pdf && !"dwg".equals(format))
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        var rows = jdbc.query("select name, " + (pdf ? "pdf" : "dwg") + " from cad_desktop_drawing_archive where id = ?",
            (row, index) -> new Artifact(row.getString(1), row.getBytes(2)), id);
        if (rows.isEmpty() || rows.get(0).data() == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        var file = rows.get(0);
        var disposition = (pdf ? ContentDisposition.inline() : ContentDisposition.attachment())
            .filename(file.name().replaceFirst("(?i)\\.dwg$", "") + "." + format, StandardCharsets.UTF_8).build();
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
            .header(HttpHeaders.CONTENT_DISPOSITION, disposition.toString())
            .header("X-Content-Type-Options", "nosniff")
            .contentType(pdf ? MediaType.APPLICATION_PDF : MediaType.APPLICATION_OCTET_STREAM).body(file.data());
    }

    private record Artifact(String name, byte[] data) { }
}
