package com.ruoyi.web.controller.cad;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
class DrawingRulePublicationTest extends DrawingRuleTestFixture
{
    @Test
    void includesBothBoundaryDatesAndDoesNotFallBackBeforeANewReleaseStarts()
    {
        var today = DrawingRuleQueries.today();
        var singleDay = proposal(resolvedTicket(), 0.001, 0)
            .put("validFrom", today.toString()).put("validUntil", today.toString());
        var first = rules.release(2, publication(approved(singleDay), 0));
        assertTrue(first.get("active").booleanValue());
        assertEquals(0.001, resolve(1, scope()).get("side").asDouble());
        var future = proposal(resolvedTicket(), 10000, 1).put("validFrom", today.plusDays(1).toString());
        var next = rules.release(2, publication(approved(future), 1));
        assertFalse(next.get("active").booleanValue());
        assertTrue(resolve(1, scope()).isNull());
        assertEquals(id(next), id(current(2)));
        assertFalse(rules.releases(2, SERIES, OPERATION, "left", 1, 10).at("/rows/1/active").booleanValue());
        var restored = rules.release(2, rollback(next, 1));
        assertTrue(restored.get("active").booleanValue());
        assertEquals(id(restored), resolve(1, scope()).get("releaseId").stringValue());
    }

    @Test
    void rollbackToAFutureRuleCannotDisplaceTheActiveRelease()
    {
        var future = proposal(resolvedTicket(), 14, 0).put("validFrom", DrawingRuleQueries.today().plusDays(1).toString());
        rules.release(2, publication(approved(future), 0));
        var active = publish(12, 1);
        expectStatus(409, () -> rules.release(2, rollback(active, 1)));
        assertEquals(id(active), id(current(2)));
        assertEquals(id(active), resolve(1, scope()).get("releaseId").stringValue());
        assertEquals(2, rules.releases(2, SERIES, OPERATION, "left", 1, 10).path("total").asInt());
    }

    @Test
    void requiresAVisibleReviewReasonAndAPublishableScope()
    {
        String ticket = resolvedTicket();
        String candidate = id(rules.create(2, proposal(ticket, 12, 0)));
        var decision = review(true).put("note", "\u00a0\ufeff");
        expectStatus(400, () -> rules.review(4, candidate, decision));
        expectStatus(400, () -> rules.review(4, candidate, review(false).put("note", "\u001c")));
        assertEquals("PENDING", rules.detail(2, candidate).at("/candidate/state").stringValue());
        expectStatus(409, () -> rules.release(2, publication(candidate, 0)));
        rules.review(4, candidate, decision.put("note", "核对通过"));
        expectStatus(400, () -> rules.release(2, publication(candidate, 0).put("note", "\u202f")));
        assertTrue(current(2).isNull());
        expectStatus(400, () -> rules.create(2, proposal(ticket, 12, 0).put("operation", "精\n铣")));
    }

    @Test
    void rechecksExpiryAfterReviewAndKeepsThePreviousVersion()
    {
        var first = publish(12, 0);
        String candidate = approved(proposal(resolvedTicket(), 14, 1));
        assertEquals(1, jdbc.update("update cad_rule_candidate set valid_until=? where id=?",
            DrawingRuleQueries.today().minusDays(1), candidate));
        expectStatus(409, () -> rules.release(2, publication(candidate, 1)));
        assertEquals(id(first), resolve(1, scope()).get("releaseId").stringValue());
        assertEquals("APPROVED", rules.detail(2, candidate).at("/candidate/state").stringValue());
    }

    private int publishStatus(long manager, ObjectNode request)
    {
        try
        {
            rules.release(manager, request);
            return 200;
        }
        catch (ResponseStatusException error)
        {
            return error.getStatusCode().value();
        }
    }

    @Test
    void competingApprovalsHaveOneWinnerAndStaleLoserCannotBlockRollback() throws Exception
    {
        var first = publish(12, 0);
        var a = publication(approved(proposal(resolvedTicket(), 14, 1)), 1);
        var b = publication(approved(proposal(resolvedTicket(), 14, 1)), 1);
        var results = race(() -> publishStatus(2, a), () -> publishStatus(4, b));
        assertEquals(List.of(200, 409), results.stream().sorted().toList());
        var second = current(2);
        assertEquals(2, second.get("version").asInt());
        assertEquals(14, resolve(1, scope()).get("side").asDouble());
        boolean firstWon = results.get(0) == 200;
        assertEquals(id(second), id(rules.release(firstWon ? 2 : 4, firstWon ? a : b)));
        expectStatus(409, () -> rules.release(firstWon ? 4 : 2, firstWon ? b : a));
        var restored = rules.release(2, rollback(second, 1));
        assertEquals(3, restored.get("version").asInt());
        assertEquals(first.get("candidateId"), restored.get("candidateId"));
        assertEquals(12, resolve(1, scope()).get("side").asDouble());
        String next = approved(proposal(resolvedTicket(), 16, 3));
        assertTrue(rules.detail(4, next).get("conflicts").isEmpty());
        assertEquals(4, rules.release(2, publication(next, 3)).get("version").asInt());
    }

    @Test
    void rollbackStillChecksOverlappingProposalsOnTheCurrentBase()
    {
        var first = publish(12, 0);
        var second = publish(14, 1);
        String pending = id(rules.create(2, proposal(resolvedTicket(), 16, 2)));
        assertEquals(pending, rules.detail(2, first.get("candidateId").stringValue()).at("/conflicts/0/id").stringValue());
        expectStatus(409, () -> rules.release(2, rollback(second, 1)));
        assertEquals(id(second), id(current(2)));
        rules.review(4, pending, review(false));
        assertTrue(rules.release(2, rollback(second, 1)).get("active").booleanValue());
    }

    private JsonNode publishOtherTenant(String sourceId, int side, int base)
    {
        var draft = proposal(null, side, base).put("sourceId", sourceId);
        String candidate = id(rules.create(3, draft));
        rules.review(6, candidate, review(true));
        return rules.release(3, publication(candidate, base));
    }

    @Test
    void identicalScopesAndVersionsInTwoTenantsResolveAndRollBackIndependently()
    {
        jdbc.update("insert into sys_user values (6,'0','0')");
        jdbc.update("insert into cad_feedback_member(user_id,tenant_id,can_manage) values (6,11,true)");
        String source = source("REVIEWED");
        jdbc.update("update cad_rule_source set tenant_id=11,author_id=3 where id=?", source);
        var first = publish(12, 0);
        var foreign = publishOtherTenant(source, 18, 0);
        recordUsage(first);
        var latest = publish(14, 1);
        var otherLatest = publishOtherTenant(source, 20, 1);
        assertEquals(id(latest), resolve(1, scope()).get("releaseId").stringValue());
        assertEquals(id(otherLatest), resolve(3, scope()).get("releaseId").stringValue());
        assertEquals(0, rules.usage(3, id(first), 1, 10).get("total").asInt());
        expectStatus(404, () -> rules.release(3, rollback(latest, 1)));
        var restored = rules.release(3, rollback(otherLatest, 1));
        assertEquals(foreign.get("candidateId"), restored.get("candidateId"));
        assertEquals(18, resolve(3, scope()).get("side").asDouble());
        var cancelled = rules.release(2, rollback(latest, 0));
        assertTrue(resolve(1, scope()).isNull());
        assertEquals(id(restored), resolve(3, scope()).get("releaseId").stringValue());
        assertEquals(first.get("candidateId"), rules.release(2, rollback(cancelled, 1)).get("candidateId"));
        assertEquals(drawing, rules.usage(4, id(first), 1, 10).at("/rows/0/jobId").stringValue());
        assertEquals(3, rules.releases(3, SERIES, OPERATION, "left", 1, 10).path("total").asInt());
    }
}
