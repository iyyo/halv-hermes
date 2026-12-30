package com.ruoyi.web.controller.cad;

import com.ruoyi.common.core.domain.model.LoginUser;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;
import org.springframework.aop.framework.ProxyFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.transaction.annotation.AnnotationTransactionAttributeSource;
import org.springframework.transaction.interceptor.TransactionInterceptor;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;
import static com.ruoyi.web.controller.cad.DrawingFeedbackService.*;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
class DrawingFeedbackRepairTest
{
    private static final String NOTE = "已按原图修订";
    private static final String REGRESSION = "核对端视图\n孔数与图纸一致";
    private final JsonMapper json = new JsonMapper();
    private final String drawing = uuid();
    private final String child = uuid();
    private JdbcTemplate jdbc;
    private DrawingFeedbackService service;
    private String id;

    private static String uuid()
    {
        return UUID.randomUUID().toString();
    }

    @BeforeEach
    void prepare() throws Exception
    {
        jdbc = DrawingFeedbackTest.feedbackDatabase(drawing, "device");
        var transactions = new TransactionInterceptor();
        transactions.setTransactionManager(new DataSourceTransactionManager(jdbc.getDataSource()));
        transactions.setTransactionAttributeSource(new AnnotationTransactionAttributeSource());
        var proxy = new ProxyFactory(new DrawingFeedbackService(jdbc, json));
        proxy.addAdvice(transactions);
        service = (DrawingFeedbackService) proxy.getProxy();
        id = service.create(1, "device", new Create(uuid(), drawing, Category.孔位, "hole-1-of-4", "孔数错误")).id();
        service.change(2, id, new Change(uuid(), 1, Action.CLAIM, "认领"), true);
    }

    @AfterEach
    void close()
    {
        SecurityContextHolder.clearContext();
        if (jdbc != null) jdbc.execute("shutdown");
    }

    private Change submit()
    {
        return new Change(uuid(), 2, Action.SUBMIT, NOTE, child, REGRESSION);
    }

    private static void status(int expected, Executable call)
    {
        var error = assertThrows(ResponseStatusException.class, call);
        assertEquals(expected, error.getStatusCode().value(), error::getMessage);
    }

    @Test
    void exposesAnArrayOfOptionsAndTheSameRepairOnBothDetails() throws Exception
    {
        DrawingRepairOptionsTest.archive(jdbc, drawing, child);
        var login = new LoginUser(2L, 10L, null, Set.of("cad:feedback:manage"));
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(login, null));
        var controller = new DrawingFeedbackController(new DesktopKeys(jdbc, null), service);
        var receipt = controller.repairs(id);
        assertEquals(200, receipt.get("code"));
        var options = json.valueToTree(receipt).path("data");
        assertTrue(options.isArray());
        assertEquals(1, options.size());
        var option = options.get(0);
        assertEquals(child, option.path("jobId").stringValue());
        assertNotNull(option.path("createdAt").stringValue());
        assertTrue(option.path("changes").isArray());
        assertFalse(option.path("changes").isEmpty());
        var request = json.readValue(json.writeValueAsString(submit()), Change.class);
        assertEquals(200, controller.transition(id, request).get("code"));
        var detail = (Detail) controller.detail(id).get("data");
        assertEquals(detail, service.desktopDetail(1, "device", drawing, id));
        assertNull(detail.events().get(0).repair());
        assertEquals(NOTE, detail.events().get(1).note());
        var repair = json.valueToTree(detail).at("/events/1/repair");
        assertEquals(option.path("jobId"), repair.path("jobId"));
        assertEquals(option.path("createdAt"), repair.path("createdAt"));
        assertEquals(option.path("changes"), repair.path("changes"));
        assertEquals(REGRESSION, repair.path("regression").stringValue());
        jdbc.update("delete from cad_drawing_revision where job_id=?", child);
        assertEquals(List.of(), controller.repairs(id).get("data"));
        assertEquals(detail, service.desktopDetail(1, "device", drawing, id));
    }

    @Test
    void keepsEachRevisionAfterReturnResubmissionAndDesktopReopen() throws Exception
    {
        DrawingRepairOptionsTest.archive(jdbc, drawing, child);
        var first = submit();
        service.change(2, id, first, true);
        var original = service.detail(2, id, true).events().get(1);
        var reject = new Change(uuid(), 3, Action.RETURN, "仍需核对标注");
        status(409, () -> service.change(2, id, reject, true));
        assertEquals(State.ACTIVE, service.change(4, id, reject, true).state());
        String second = uuid();
        var sheet = json.readValue(jdbc.queryForObject(
            "select manifest_json from cad_drawing_inspection_archive where job_id=?", String.class, drawing), ObjectNode.class);
        sheet.put("jobId", second).put("parentId", drawing);
        jdbc.update("insert into cad_desktop_drawing_archive values (?,1,'device',current_timestamp(3))", second);
        jdbc.update("insert into cad_drawing_revision(job_id,parent_id) values (?,?)", second, drawing);
        jdbc.update("insert into cad_drawing_inspection_archive(job_id,manifest_json) values (?,?)", second, sheet.toString());
        String regression = "核".repeat(1000);
        service.change(2, id, new Change(uuid(), 4, Action.SUBMIT, "只改标注", second, regression), true);
        service.change(4, id, new Change(uuid(), 5, Action.ACCEPT, "复核通过"), true);
        var reopened = service.desktopChange(1, "device", drawing, id, new Change(uuid(), 6, Action.REOPEN, "还有问题"));
        assertEquals(State.ACTIVE, reopened.state());
        jdbc.execute("drop table cad_drawing_revision");
        jdbc.execute("drop table cad_drawing_inspection_archive");
        assertEquals(reopened, service.change(2, id, first, true));
        var detail = service.desktopDetail(1, "device", drawing, id);
        assertEquals(detail, service.detail(4, id, true));
        assertEquals(drawing, detail.ticket().drawingId());
        var events = detail.events();
        assertEquals(6, events.size());
        assertEquals(original, events.get(1));
        assertEquals(child, original.repair().jobId());
        assertNull(events.get(2).repair());
        assertEquals(second, events.get(3).repair().jobId());
        assertEquals(regression, events.get(3).repair().regression());
        assertEquals(List.of(), events.get(3).repair().changes());
        assertNull(events.get(4).repair());
        assertNull(events.get(5).repair());
    }

    @Test
    void replaysOneConcurrentSubmissionAndChecksAllItsFields() throws Exception
    {
        DrawingRepairOptionsTest.archive(jdbc, drawing, child);
        var input = submit();
        var results = DrawingRuleTestFixture.race(() -> service.change(2, id, input, true),
            () -> service.change(2, id, input, true));
        assertEquals(results.get(0), results.get(1));
        assertEquals(State.REVIEW, results.get(0).state());
        String request = input.requestId();
        for (Change other : List.of(
            new Change(request, 3, Action.SUBMIT, NOTE, child, REGRESSION),
            new Change(request, 2, Action.SUBMIT, "新备注", child, REGRESSION),
            new Change(request, 2, Action.SUBMIT, NOTE, uuid(), REGRESSION),
            new Change(request, 2, Action.SUBMIT, NOTE, child, REGRESSION + "。"),
            new Change(request, 2, Action.SUBMIT, NOTE),
            new Change(request, 2, Action.CLOSE, NOTE)))
            status(409, () -> service.change(2, id, other, true));
        assertEquals(2, service.detail(2, id, true).events().size());
        assertEquals(1, jdbc.queryForObject("select count(*) from cad_feedback_repair", Integer.class));
    }

    @Test
    void requiresManagementAndTicketAccessBeforeConsultingArchives()
    {
        status(403, () -> service.repairs(1, id));
        status(403, () -> service.repairs(5, id));
        status(404, () -> service.repairs(3, id));
        status(404, () -> service.repairs(2, uuid()));
        status(403, () -> service.change(1, id, submit(), true));
        status(404, () -> service.change(3, id, submit(), true));
        status(404, () -> service.change(2, uuid(), submit(), true));
        status(409, () -> service.change(4, id, submit(), true));
        status(400, () -> service.desktopChange(1, "device", drawing, id, submit()));
    }

    @Test
    void rejectsAnUnavailableRepairBeforeChangingState() throws Exception
    {
        DrawingRepairOptionsTest.archive(jdbc, drawing, child);
        assertEquals(1, service.repairs(2, id).size());
        jdbc.update("update cad_desktop_drawing_archive set device_fingerprint='other' where id=?", child);
        status(409, () -> service.change(2, id, submit(), true));
        var detail = service.detail(2, id, true);
        assertEquals(State.ACTIVE, detail.ticket().state());
        assertEquals(1, detail.events().size());
    }

    @Test
    void rejectsPartialBlankMalformedAndNonSubmitRepairFields()
    {
        for (Action action : Action.values()) {
            if (action == Action.SUBMIT) continue;
            var change = new Change(uuid(), 2, action, NOTE, child, REGRESSION);
            status(400, () -> service.change(2, id, change, true));
        }
        for (String invalid : new String[] { null, "", " \n\t", "核".repeat(1001) })
            status(400, () -> service.change(2, id, new Change(uuid(), 2, Action.SUBMIT, NOTE, child, invalid), true));
        for (String invalid : new String[] { null, "", "wrong" })
            status(400, () -> service.change(2, id, new Change(uuid(), 2, Action.SUBMIT, NOTE, invalid, REGRESSION), true));
        assertThrows(JacksonException.class, () -> json.readValue("{\"regression\":123}", Change.class));
        assertThrows(JacksonException.class, () -> json.readValue("{\"repairJobId\":true}", Change.class));
        assertEquals(1, service.detail(2, id, true).events().size());
    }

    @Test
    void legacyNoteSubmissionAndReplayWorkWithoutAnyCandidateTables()
    {
        var input = json.readValue("""
            {"requestId":"%s","revision":2,"action":"SUBMIT","note":"沿用原图"}
            """.formatted(uuid()), Change.class);
        var ticket = service.change(2, id, input, true);
        assertEquals(ticket, service.change(2, id, input, true));
        var other = new Change(input.requestId(), 2, Action.SUBMIT, input.note(), child, REGRESSION);
        status(409, () -> service.change(2, id, other, true));
        var event = service.desktopDetail(1, "device", drawing, id).events().get(1);
        assertEquals(input.note(), event.note());
        assertNull(event.repair());
        assertEquals(0, jdbc.queryForObject("select count(*) from cad_feedback_repair", Integer.class));
    }

    @Test
    void rollsBackTheTicketAndEventIfTheSnapshotCannotBeStored() throws Exception
    {
        DrawingRepairOptionsTest.archive(jdbc, drawing, child);
        var before = service.detail(2, id, true);
        var input = submit();
        jdbc.execute("alter table cad_feedback_repair add constraint reject_repair check (revision<>3)");
        assertThrows(DataIntegrityViolationException.class, () -> service.change(2, id, input, true));
        assertEquals(before, service.detail(2, id, true));
        jdbc.execute("alter table cad_feedback_repair drop constraint reject_repair");
        assertEquals(State.REVIEW, service.change(2, id, input, true).state());
        assertEquals(1, jdbc.queryForObject("select count(*) from cad_feedback_repair", Integer.class));
    }
}
