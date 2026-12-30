package com.ruoyi.web.controller.cad;

import com.ruoyi.web.controller.cad.DrawingFeedbackService.Action;
import java.util.List;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
class DrawingRuleTest extends DrawingRuleTestFixture
{
    @Test
    void acceptsOnlyOneVerifiedOriginAndKeepsTheTicketReference()
    {
        String ticket = openTicket();
        expectStatus(400, () -> rules.create(2, proposal(ticket, 12, 0).putNull("feedbackId")));
        expectStatus(400, () -> rules.create(2, proposal(ticket, 12, 0)));
        transition(2, ticket, 1, Action.CLAIM);
        transition(2, ticket, 2, Action.CLOSE);
        String source = source("REVIEWED");
        expectStatus(400, () -> rules.create(2, proposal(ticket, 12, 0).put("sourceId", source)));
        expectStatus(400, () -> rules.create(3, proposal(ticket, 12, 0)));
        var created = rules.create(2, proposal(ticket, 12, 0));
        var detail = rules.detail(4, id(created));
        assertEquals(ticket, detail.at("/candidate/feedbackId").stringValue());
        assertTrue(detail.at("/candidate/sourceId").isNull());
        assertTrue(detail.path("current").isNull());
        assertTrue(detail.path("affected").isArray());
        assertEquals(1, rules.candidates(2, "PENDING", 1, 50).path("total").asInt(-1));
    }

    @Test
    void sourceMustBeUsableInThisTenantAndSeries()
    {
        String source = source("PRODUCTION");
        var input = proposal(null, 12, 0).put("sourceId", source);
        expectStatus(400, () -> rules.create(3, input));
        expectStatus(400, () -> rules.create(2, input.deepCopy().put("series", "阀杆-B")));
        String voidSource = source("VOID");
        expectStatus(400, () -> rules.create(2, input.deepCopy().put("sourceId", voidSource)));
        var created = rules.create(2, input);
        String candidate = id(created);
        assertEquals(source, created.path("sourceId").stringValue());
        assertTrue(created.path("feedbackId").isNull());
        expectStatus(404, () -> rules.review(3, candidate, review(true)));
        expectStatus(403, () -> rules.review(1, candidate, review(true)));
        rules.review(4, candidate, review(true));
        expectStatus(403, () -> rules.release(1, publication(candidate, 0)));
        expectStatus(404, () -> rules.release(3, publication(candidate, 0)));
        assertEquals(candidate, rules.release(2, publication(candidate, 0)).path("candidateId").stringValue());
    }

    @Test
    void rejectionRequiresAReasonAndLeavesTheScopeWithoutARule()
    {
        var input = proposal(resolvedTicket(), 12, 0);
        var pending = rules.create(2, input);
        String candidate = id(pending);
        assertEquals("PENDING", pending.path("state").stringValue());
        assertEquals("2", pending.path("authorId").stringValue());
        assertEquals(input.path("requestId"), pending.path("requestId"));
        assertFalse(pending.path("createdAt").asString("").isBlank());
        expectStatus(400, () -> rules.review(4, candidate, review(false).put("note", " ")));
        var rejected = rules.review(4, candidate, review(false));
        assertEquals("REJECTED", rejected.path("state").stringValue());
        assertEquals("4", rejected.path("reviewerId").stringValue());
        assertEquals("与原图不一致", rejected.path("reviewNote").stringValue());
        assertFalse(rejected.path("reviewedAt").asString("").isBlank());
        expectStatus(409, () -> rules.review(4, candidate, review(true)));
        expectStatus(409, () -> rules.release(2, publication(candidate, 0)));
        assertTrue(current(2).isNull());
        assertTrue(resolve(1, scope()).isNull());
        var revised = rules.create(2, proposal(input.path("feedbackId").stringValue(), 14, 0).put("supersedes", candidate));
        assertNotEquals(candidate, id(revised));
        assertEquals("PENDING", revised.path("state").stringValue());
    }

    @Test
    void editingAnApprovalInvalidatesItAndRequiresFreshReview()
    {
        String ticket = resolvedTicket();
        String original = approved(proposal(ticket, 12, 0));
        var edit = rules.create(2, proposal(ticket, 14, 0).put("supersedes", original));
        assertEquals(original, edit.path("supersedes").stringValue());
        assertEquals("PENDING", edit.path("state").stringValue());
        assertTrue(edit.path("reviewerId").isNull());
        var prior = rules.detail(2, original).path("candidate");
        assertEquals("REPLACED", prior.path("state").stringValue());
        assertEquals(12, prior.path("side").asDouble());
        expectStatus(409, () -> rules.release(2, publication(original, 0)));
        expectStatus(409, () -> rules.release(2, publication(id(edit), 0)));
        rules.review(4, id(edit), review(true));
        assertEquals(14, rules.release(2, publication(id(edit), 0)).path("side").asDouble());
    }

    @Test
    void conflictingDimensionsRequireAnExplicitDecision()
    {
        String first = id(rules.create(2, proposal(resolvedTicket(), 12, 0)));
        String second = id(rules.create(2, proposal(resolvedTicket(), 14, 0)));
        var conflicts = rules.detail(4, first).path("conflicts");
        assertEquals(1, conflicts.size());
        assertEquals(second, id(conflicts.get(0)));
        assertEquals(14, conflicts.get(0).path("side").asDouble());
        expectStatus(409, () -> rules.review(4, first, review(true)));
        assertTrue(resolve(1, scope()).isNull());
        rules.review(4, second, review(false));
        assertTrue(rules.detail(4, first).path("conflicts").isEmpty());
        rules.review(4, first, review(true));
        String late = id(rules.create(2, proposal(resolvedTicket(), 16, 0)));
        expectStatus(409, () -> rules.release(2, publication(first, 0)));
        assertTrue(current(2).isNull());
        rules.review(4, late, review(false));
        assertEquals(12, rules.release(2, publication(first, 0)).path("side").asDouble());
    }

    @Test
    void failedRegressionCannotSupplantAPublishedRule()
    {
        var prior = publish(12, 0);
        var input = proposal(resolvedTicket(), 14, 1).put("passed", false).put("regression", "S02 实测不一致");
        String candidate = id(rules.create(2, input));
        var detail = rules.detail(4, candidate);
        assertEquals(id(prior), id(detail.path("current")));
        assertEquals(input.path("passed"), detail.at("/candidate/passed"));
        assertEquals(input.path("regression"), detail.at("/candidate/regression"));
        expectStatus(409, () -> rules.review(4, candidate, review(true)));
        expectStatus(409, () -> rules.release(2, publication(candidate, 1)));
        assertEquals(id(prior), id(current(2)));
        assertEquals(id(prior), resolve(1, scope()).path("releaseId").stringValue());
    }

    @Test
    void resolvesOnlyThePublishedTenantSeriesOperationAndEnd()
    {
        String candidate = approved(proposal(resolvedTicket(), 12.345, 0));
        assertTrue(resolve(1, scope()).isNull());
        var release = rules.release(2, publication(candidate, 0));
        assertEquals(candidate, release.path("candidateId").stringValue());
        assertEquals("2", release.path("authorId").stringValue());
        assertEquals(1, release.path("version").asInt());
        assertTrue(release.path("active").asBoolean());
        assertEquals("PUBLISHED", rules.detail(2, candidate).at("/candidate/state").stringValue());
        var hit = resolve(1, scope());
        assertEquals(SERIES, hit.path("series").stringValue());
        assertEquals(OPERATION, hit.path("operation").stringValue());
        assertEquals("left", hit.path("end").stringValue());
        assertEquals(id(release), hit.path("releaseId").stringValue());
        assertEquals(1, hit.path("version").asInt());
        assertTrue(hit.path("side").isNumber());
        assertEquals(12.345, hit.path("side").asDouble());
        assertEquals(LOCATION, hit.path("location").stringValue());
        assertEquals("2020-01-01", hit.path("validFrom").stringValue());
        assertTrue(hit.path("validUntil").isNull());
        assertTrue(resolve(1, scope().put("series", "阀杆-B")).isNull());
        assertTrue(resolve(1, scope().put("operation", "粗铣")).isNull());
        assertTrue(resolve(1, scope().put("end", "right")).isNull());
        assertTrue(resolve(3, scope()).isNull());
        assertTrue(current(3).isNull());
        assertEquals(0, rules.releases(3, null, null, null, 1, 20).path("total").asInt(-1));
        assertEquals(0, rules.candidates(3, null, 1, 20).path("total").asInt(-1));
        expectStatus(404, () -> rules.detail(3, candidate));
        expectStatus(404, () -> rules.release(3, rollback(release, 0)));
        expectStatus(403, () -> rules.candidates(1, null, 1, 20));
        expectStatus(403, () -> rules.detail(1, candidate));
        expectStatus(403, () -> resolve(5, scope()));
        assertEquals(id(release), id(current(2)));
    }

    @Test
    void rollbackAppendsVersionsAndCanRestoreHistoryAfterCancellation()
    {
        var first = publish(12, 0);
        recordUsage(first);
        var second = publish(14, 1);
        var affected = rules.detail(4, second.path("candidateId").stringValue()).path("affected");
        assertEquals(1, affected.size());
        assertEquals(drawing, affected.get(0).stringValue());
        assertEquals(14, resolve(1, scope()).path("side").asDouble());
        expectStatus(409, () -> rules.release(2, rollback(first, 0)));
        expectStatus(409, () -> rules.release(2, rollback(second, 9)));
        assertEquals(id(second), id(current(2)));
        var disabled = rules.release(2, rollback(second, 0));
        assertEquals(3, disabled.path("version").asInt());
        assertEquals(0, disabled.path("rollbackTo").asInt(-1));
        assertTrue(disabled.path("side").isNull());
        assertFalse(disabled.path("active").asBoolean(true));
        assertEquals(id(disabled), id(current(2)));
        assertTrue(resolve(1, scope()).isNull());
        expectStatus(409, () -> rules.release(2, publication(second.path("candidateId").stringValue(), 3)));
        var restored = rules.release(2, rollback(disabled, 1));
        assertEquals(4, restored.path("version").asInt());
        assertEquals(1, restored.path("rollbackTo").asInt());
        assertEquals(first.path("candidateId"), restored.path("candidateId"));
        assertEquals(12, restored.path("side").asDouble());
        assertEquals(id(restored), resolve(1, scope()).path("releaseId").stringValue());
        expectStatus(409, () -> rules.release(2, rollback(restored, 3)));
        assertEquals(id(first), jdbc.queryForObject("""
            select release_id from cad_rule_usage where job_id=? and tenant_id=10 and version=1 and side=12
            """, String.class, drawing));
        var history = rules.releases(2, SERIES, OPERATION, "left", 2, 2);
        assertEquals(4, history.path("total").asInt(-1));
        assertEquals(2, history.path("rows").size());
        assertEquals(id(second), id(history.at("/rows/0")));
        assertEquals(id(first), id(history.at("/rows/1")));
        assertEquals(14, history.at("/rows/0/side").asDouble());
        assertEquals(12, history.at("/rows/1/side").asDouble());
        assertEquals(0, rules.releases(2, SERIES, OPERATION, "right", 1, 20).path("total").asInt(-1));
    }

    @Test
    void expiredLatestVersionBlocksFallbackAndCannotBeRestored()
    {
        publish(12, 0);
        var second = publish(14, 1);
        // 模拟时间已经越过第二版的有效期，同时保留第一版的长期有效期。
        assertEquals(1, jdbc.update("update cad_rule_candidate set valid_until='2021-01-01' where id=?",
            second.path("candidateId").stringValue()));
        assertEquals(1, jdbc.update("update cad_rule_release set valid_until='2021-01-01' where id=?", id(second)));
        var expired = current(2);
        assertEquals(id(second), id(expired));
        assertFalse(expired.path("active").asBoolean(true));
        assertTrue(resolve(1, scope()).isNull());
        var third = rules.release(2, rollback(expired, 1));
        expectStatus(409, () -> rules.release(2, rollback(third, 2)));
        assertEquals(id(third), id(current(2)));
        assertEquals(12, resolve(1, scope()).path("side").asDouble());
    }

    @Test
    void rejectsInvalidDimensionsScopesAndPagination()
    {
        String ticket = resolvedTicket();
        for (double side : List.of(0.0, -1.0, 12.3456, 10000.001)) {
            expectStatus(400, () -> rules.create(2, proposal(ticket, side, 0)));
        }
        expectStatus(400, () -> rules.create(2, proposal(ticket, 12, 0).put("operation", " ")));
        expectStatus(400, () -> rules.create(2, proposal(ticket, 12, 0).put("series", "A".repeat(65))));
        expectStatus(400, () -> rules.create(2, proposal(ticket, 12, 0).put("end", "both")));
        expectStatus(400, () -> rules.create(2, proposal(ticket, 12, 0).put("requestId", "invalid")));
        expectStatus(400, () -> rules.create(2, proposal(ticket, 12, 0).put("tenantId", "11")));
        expectStatus(409, () -> rules.create(2, proposal(ticket, 12, 1)));
        expectStatus(400, () -> rules.create(2, proposal(ticket, 12, 0).put("validUntil", "2019-01-01")));
        expectStatus(400, () -> rules.candidates(2, null, 0, 20));
        expectStatus(400, () -> rules.releases(2, null, null, null, 1, 51));
        assertEquals(0, rules.candidates(2, null, 1, 50).path("total").asInt(-1));
    }

    @Test
    void competingRollbacksHaveOneWinnerAndOneVersionConflict() throws Exception
    {
        publish(12, 0);
        var second = publish(14, 1);
        var statuses = race(() -> rollbackStatus(second, 0), () -> rollbackStatus(second, 1));
        assertEquals(List.of(200, 409), statuses.stream().sorted().toList());
        var latest = current(2);
        assertEquals(3, latest.path("version").asInt());
        assertEquals(3, rules.releases(2, SERIES, OPERATION, "left", 1, 20).path("total").asInt(-1));
        if (latest.path("rollbackTo").asInt(-1) == 0) {
            assertTrue(resolve(1, scope()).isNull());
        } else {
            assertEquals(1, latest.path("rollbackTo").asInt());
            assertEquals(12, resolve(1, scope()).path("side").asDouble());
        }
    }

    @Test
    void concurrentRetriesCreateReviewAndPublishOnlyOnce() throws Exception
    {
        var input = proposal(resolvedTicket(), 12, 0);
        var created = race(() -> rules.create(2, input), () -> rules.create(2, input.deepCopy()));
        String candidate = id(created.get(0));
        assertEquals(candidate, id(created.get(1)));
        assertEquals(1, rules.candidates(2, null, 1, 20).path("total").asInt(-1));
        expectStatus(409, () -> rules.create(2, input.deepCopy().put("side", 14)));
        var decision = review(true);
        var reviewed = race(() -> rules.review(4, candidate, decision), () -> rules.review(4, candidate, decision.deepCopy()));
        assertEquals("APPROVED", reviewed.get(0).path("state").stringValue());
        assertEquals(reviewed.get(0), reviewed.get(1));
        expectStatus(409, () -> rules.review(4, candidate, decision.deepCopy().put("approve", false)));
        var publish = publication(candidate, 0);
        var releases = race(() -> rules.release(2, publish), () -> rules.release(2, publish.deepCopy()));
        assertEquals(id(releases.get(0)), id(releases.get(1)));
        expectStatus(409, () -> rules.release(2, publish.deepCopy().put("note", "变更发布说明")));
        assertEquals(created.get(0), rules.create(2, input));
        assertEquals(reviewed.get(0), rules.review(4, candidate, decision));
        assertEquals(id(releases.get(0)), id(rules.release(2, publish)));
        assertEquals("PUBLISHED", rules.detail(4, candidate).at("/candidate/state").stringValue());
        assertEquals(1, rules.releases(2, null, null, null, 1, 20).path("total").asInt(-1));
        assertEquals(1, current(2).path("version").asInt());
    }
}
