package com.ruoyi.web.controller.cad;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.annotation.JsonDeserialize;
import tools.jackson.databind.json.JsonMapper;

/** @author wwj */
@Service
public class DrawingFeedbackService
{
    private static final int EXPECTED_LIMIT = 500;

    public enum Category { 尺寸, 公差, 结构, 孔位, 剖视, 标注, 图层, 漏件, 企标, 气泡, 检验表, 其他 }
    public enum State { NEW, NEED_INFO, ACTIVE, REVIEW, RESOLVED, CLOSED }
    public enum Action { CLAIM, REQUEST_INFO, SUPPLY, SUBMIT, ACCEPT, RETURN, CLOSE, REOPEN }

    /** 端视图法兰外接正方形左上角为原点，按边长归一化。 */
    public record Region(String viewId, @JsonDeserialize(using = DrawingFeedbackJson.PageNumber.class) Integer page,
        @JsonDeserialize(using = DrawingFeedbackJson.Coordinate.class) BigDecimal x,
        @JsonDeserialize(using = DrawingFeedbackJson.Coordinate.class) BigDecimal y,
        @JsonDeserialize(using = DrawingFeedbackJson.Coordinate.class) BigDecimal width,
        @JsonDeserialize(using = DrawingFeedbackJson.Coordinate.class) BigDecimal height)
    {
        public Region
        {
            // 同一位置的 0.10 和 0.1 应命中同一个请求。
            x = normalize(x);
            y = normalize(y);
            width = normalize(width);
            height = normalize(height);
        }

        private static BigDecimal normalize(BigDecimal value)
        {
            return value == null ? null : value.stripTrailingZeros();
        }

        boolean valid()
        {
            return "end-view".equals(viewId) && Integer.valueOf(1).equals(page)
                && fits(x, width) && fits(y, height);
        }

        private static boolean fits(BigDecimal start, BigDecimal length)
        {
            if (start == null || length == null || length.doubleValue() <= 0 || length.compareTo(BigDecimal.ONE) > 0)
                return false;
            if (start.signum() == 0) return true;
            double offset = start.doubleValue();
            if (offset <= 0 || offset >= 1 || length.equals(BigDecimal.ONE)) return false;
            if (start.add(length).compareTo(BigDecimal.ONE) <= 0) return true;
            // 桌面拖到右边或下边时使用 1 - 起点。只接受该浮点减法的精确回传值。
            return start.compareTo(BigDecimal.valueOf(offset)) == 0
                && length.compareTo(BigDecimal.valueOf(1 - offset)) == 0;
        }
    }

    public record Create(@NotNull @Pattern(regexp = DrawingJobController.JOB_ID) String requestId,
        @NotNull @Pattern(regexp = DrawingJobController.JOB_ID) String drawingId, @NotNull Category category,
        @Size(max = 128) String featureId, @NotBlank @Size(max = 2000) String description, Region region,
        @Size(max = EXPECTED_LIMIT) @JsonDeserialize(using = DrawingFeedbackJson.Text.class) String expected,
        @Pattern(regexp = "ISSUE") String rating, DrawingFeedbackAttachment attachment, DrawingFeedbackBalloon balloon)
    {
        public Create(String requestId, String drawingId, Category category, String featureId, String description)
        {
            this(requestId, drawingId, category, featureId, description, null, null, null);
        }

        public Create(String requestId, String drawingId, Category category, String featureId, String description,
            Region region, String expected)
        {
            this(requestId, drawingId, category, featureId, description, region, expected, null);
        }

        public Create(String requestId, String drawingId, Category category, String featureId, String description,
            Region region, String expected, String rating)
        {
            this(requestId, drawingId, category, featureId, description, region, expected, rating, null);
        }

        public Create(String requestId, String drawingId, Category category, String featureId, String description,
            Region region, String expected, String rating, DrawingFeedbackAttachment attachment)
        {
            this(requestId, drawingId, category, featureId, description, region, expected, rating, attachment, null);
        }
    }
    public record Change(@NotNull @Pattern(regexp = DrawingJobController.JOB_ID) String requestId,
        @Positive int revision, @NotNull Action action, @NotBlank @Size(max = 2000) String note,
        @Pattern(regexp = DrawingJobController.JOB_ID) @JsonDeserialize(using = DrawingFeedbackJson.Text.class) String repairJobId,
        @Size(max = 1000) @JsonDeserialize(using = DrawingFeedbackJson.Text.class) String regression)
    {
        public Change(String requestId, int revision, Action action, String note)
        {
            this(requestId, revision, action, note, null, null);
        }
    }
    record Member(long tenant, long user, LocalDateTime since) {}
    public record Ticket(String id, String drawingId, Category category, String featureId, String description,
        State state, int revision, Long assignee, LocalDateTime createdAt,
        @JsonInclude(JsonInclude.Include.NON_NULL) Region region, @JsonInclude(JsonInclude.Include.NON_NULL) String expected,
        @JsonInclude(JsonInclude.Include.NON_NULL) String rating, String attachmentName,
        @JsonInclude(JsonInclude.Include.NON_NULL) DrawingFeedbackBalloon balloon)
    {
        public Ticket(String id, String drawingId, Category category, String featureId, String description,
            State state, int revision, Long assignee, LocalDateTime createdAt, Region region, String expected, String rating)
        {
            this(id, drawingId, category, featureId, description, state, revision, assignee, createdAt,
                region, expected, rating, null, null);
        }
    }
    public record Repair(String jobId, LocalDateTime createdAt, List<DrawingRepairOptions.Change> changes, String regression) {}
    public record Event(int revision, Action action, String note, LocalDateTime createdAt,
        @JsonInclude(JsonInclude.Include.NON_NULL) Repair repair) {}
    public record Detail(Ticket ticket, List<Event> events, DrawingFeedbackAttachment attachment)
    {
        public Detail(Ticket ticket, List<Event> events) { this(ticket, events, null); }
    }
    public record Page(List<Ticket> rows, long total) {}

    private final JdbcTemplate jdbc;
    private final DrawingFeedbackTickets tickets;
    private final DrawingFeedbackEvents events;
    private final DrawingRatingHistory ratings;

    public DrawingFeedbackService(JdbcTemplate jdbc, JsonMapper json)
    {
        this.jdbc = jdbc;
        this.tickets = new DrawingFeedbackTickets(jdbc, json);
        this.events = new DrawingFeedbackEvents(jdbc, json);
        this.ratings = new DrawingRatingHistory(jdbc);
    }

    Member member(Long user, boolean manage)
    {
        return member(jdbc, user, manage);
    }

    static Member member(JdbcTemplate jdbc, Long user, boolean manage)
    {
        if (user == null || user <= 0) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "请重新登录");
        return jdbc.query("""
            select m.tenant_id, m.valid_from from cad_feedback_member m
            join sys_user u on u.user_id=m.user_id
            where m.user_id=? and m.tenant_id>0 and u.status='0' and u.del_flag='0'
              and m.valid_from<=current_timestamp(3) and (m.can_manage=true or ?=false)
            """, (row, index) -> new Member(row.getLong(1), user, row.getTimestamp(2).toLocalDateTime()), user, manage)
            .stream().findFirst().orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN, "请核对企业反馈权限"));
    }

    private ResponseStatusException missing()
    {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "图纸或反馈记录不可用");
    }

    static ResponseStatusException conflict()
    {
        return new ResponseStatusException(HttpStatus.CONFLICT, "工单内容或状态已变化，请刷新后重试");
    }

    void requireArchive(Member owner, String device, String drawingId, boolean lock)
    {
        if (drawingId == null || !drawingId.matches(DrawingJobController.JOB_ID))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "图版标识无效");
        var archives = jdbc.queryForList("""
            select id from cad_desktop_drawing_archive where id=? and user_id=? and device_fingerprint=?
              and created_at>=?
            """ + (lock ? " for update" : ""), String.class, drawingId, owner.user(), device, owner.since());
        if (archives.isEmpty()) throw missing();
    }

    @Transactional(readOnly = true)
    public DrawingRatingHistory.Result rating(long user, String device, String drawingId)
    {
        var owner = member(user, false);
        requireArchive(owner, device, drawingId, false);
        return ratings.current(owner, device, drawingId, false);
    }

    @Transactional
    public DrawingRatingHistory.Result rate(long user, String device, String drawingId, DrawingRatingHistory.Request input)
    {
        var owner = member(user, false);
        requireArchive(owner, device, drawingId, true);
        return ratings.append(owner, device, drawingId, input, null);
    }

    @Transactional(readOnly = true)
    public Page own(long user, String device, String drawingId, int page)
    {
        var owner = member(user, false);
        if (page < 1) throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        requireArchive(owner, device, drawingId, false);
        String filter = " from cad_drawing_feedback where tenant_id=? and user_id=? and drawing_id=? and created_at>=?";
        long total = jdbc.queryForObject("select count(*)" + filter, Long.class,
            owner.tenant(), user, drawingId, owner.since());
        var rows = jdbc.query(DrawingFeedbackTickets.SELECT + filter + " order by created_at desc,id desc limit 10 offset ?",
            tickets::read, owner.tenant(), user, drawingId, owner.since(), (page - 1L) * 10);
        return new Page(rows, total);
    }

    @Transactional
    public Ticket create(long user, String device, Create input)
    {
        Member owner = member(user, false);
        if (input.region() != null && !input.region().valid())
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请在第 1 页端视图范围内框选有效区域");
        if (input.expected() != null && input.expected().length() > EXPECTED_LIMIT)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "期望值最多 500 个字符");
        if (input.rating() != null && !"ISSUE".equals(input.rating()))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "随工单提交的评价仅支持 ISSUE");
        requireArchive(owner, device, input.drawingId(), true);
        String id = UUID.randomUUID().toString();
        var result = tickets.insertOrReplay(owner, device, input, id);
        if (input.rating() != null && id.equals(result.id()))
            ratings.append(owner, device, input.drawingId(), new DrawingRatingHistory.Request(input.requestId(), input.rating()), id);
        return result;
    }

    public Page list(long user, State state, int page, int size)
    {
        var member = member(user, true);
        if (page < 1 || size < 1 || size > 100) throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        String filter = " from cad_drawing_feedback where tenant_id=?";
        var args = new java.util.ArrayList<Object>();
        args.add(member.tenant());
        if (state != null) {
            filter += " and state=?";
            args.add(state.name());
        }
        long total = jdbc.queryForObject("select count(*)" + filter, Long.class, args.toArray());
        args.add(size);
        args.add((page - 1L) * size);
        var rows = jdbc.query(DrawingFeedbackTickets.SELECT + filter + " order by created_at desc,id desc limit ? offset ?",
            tickets::read, args.toArray());
        return new Page(rows, total);
    }

    private Ticket find(Member member, String id, boolean manage, boolean lock)
    {
        String sql = DrawingFeedbackTickets.SELECT
            + " from cad_drawing_feedback where tenant_id=? and id=? and (?=true or (user_id=? and created_at>=?))";
        return jdbc.query(sql + (lock ? " for update" : ""), tickets::read, member.tenant(), id, manage,
            member.user(), member.since()).stream().findFirst().orElseThrow(this::missing);
    }

    @Transactional(readOnly = true)
    public Detail desktopDetail(long user, String device, String drawingId, String id)
    {
        var owner = member(user, false);
        requireArchive(owner, device, drawingId, false);
        var item = find(owner, id, false, false);
        if (!drawingId.equals(item.drawingId())) throw missing();
        return detail(owner, item, true);
    }

    @Transactional
    public Ticket desktopChange(long user, String device, String drawingId, String id, Change input)
    {
        var owner = member(user, false);
        requireArchive(owner, device, drawingId, true);
        if (!drawingId.equals(find(owner, id, false, true).drawingId())) throw missing();
        return change(user, id, input, false);
    }

    @Transactional(readOnly = true)
    public Detail detail(long user, String id, boolean manage)
    {
        var member = member(user, manage);
        var item = find(member, id, manage, false);
        return detail(member, item, manage);
    }

    private Detail detail(Member member, Ticket item, boolean includeAttachment)
    {
        return new Detail(item, events.history(member.tenant(), item.id()),
            includeAttachment ? tickets.attachment(member, item) : null);
    }

    @Transactional(readOnly = true)
    public List<DrawingRepairOptions.Option> repairs(long user, String id)
    {
        var manager = member(user, true);
        var item = find(manager, id, true, false);
        return new DrawingRepairOptions(jdbc).list(manager.tenant(), item.id());
    }

    @Transactional
    public Ticket change(long user, String id, Change input, boolean manage)
    {
        var member = member(user, manage);
        var item = find(member, id, manage, true);
        DrawingFeedbackEvents.validateRepair(input, manage);
        if (events.replayed(member, item.id(), input)) return item;
        if (item.revision() != input.revision()) throw conflict();
        State next = nextState(item, input.action(), manage, user);
        events.append(member, item, input, next);
        return find(member, item.id(), manage, false);
    }

    private State nextState(Ticket ticket, Action action, boolean manage, long user)
    {
        State state = ticket.state();
        boolean assigned = Objects.equals(ticket.assignee(), user);
        if (manage) {
            if (state == State.NEW && action == Action.CLAIM) return State.ACTIVE;
            if (assigned && state == State.ACTIVE && action == Action.REQUEST_INFO) return State.NEED_INFO;
            if (assigned && state == State.ACTIVE && action == Action.SUBMIT) return State.REVIEW;
            if (!assigned && state == State.REVIEW && action == Action.ACCEPT) return State.RESOLVED;
            if (!assigned && state == State.REVIEW && action == Action.RETURN) return State.ACTIVE;
            if (assigned && state == State.ACTIVE && action == Action.CLOSE) return State.CLOSED;
        } else {
            if (state == State.NEED_INFO && action == Action.SUPPLY) return State.ACTIVE;
            if ((state == State.RESOLVED || state == State.CLOSED || state == State.REVIEW) && action == Action.REOPEN)
                return State.ACTIVE;
        }
        throw conflict();
    }
}
