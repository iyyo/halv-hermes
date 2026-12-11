package com.ruoyi.web.controller.cad;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

/** Persists claims before contacting a connector and never reclaims an uncertain execution. */
@Component
public class DrawingToolInvocations
{
    private final JdbcTemplate jdbc;
    private final TransactionTemplate tx;
    private final DesktopKeys keys;
    private final DrawingTools tools;
    private final JsonMapper json;

    public DrawingToolInvocations(JdbcTemplate jdbc, TransactionTemplate tx, DesktopKeys keys, DrawingTools tools, JsonMapper json)
    {
        this.jdbc = jdbc;
        this.tx = tx;
        this.keys = keys;
        this.tools = tools;
        this.json = json;
    }

    Result invoke(String key, String device, String job, long tool, String invocation, JsonNode arguments)
    {
        if (!keys.accepts(key, device)) return new Result(401, "cad_tool_unauthorized", null);
        final String body;
        try { body = tools.arguments(arguments); }
        catch (IllegalArgumentException invalid) { return new Result(400, "cad_tool_invalid_arguments", null); }
        String hash = hash(body);
        Claim claim = tx.execute(status -> claim(key, device, job, tool, invocation, hash));
        if (claim.result() != null) return claim.result();
        if (!keys.accepts(key, device) || !enabled(tool))
        {
            finish(job, invocation, "denied", null);
            return new Result(403, "cad_tool_revoked", null);
        }
        JsonNode result;
        try { result = tools.execute(claim.connector(), claim.dispatchId(), body); }
        catch (Exception failure)
        {
            if (failure instanceof InterruptedException) Thread.currentThread().interrupt();
            finish(job, invocation, "unknown", null);
            return new Result(409, "cad_tool_result_unknown", null);
        }
        if (!finish(job, invocation, "completed", result.toString())) return new Result(409, "cad_tool_result_changed", null);
        if (!keys.accepts(key, device) || !enabled(tool)) return new Result(403, "cad_tool_revoked", null);
        return new Result(200, "completed", result);
    }

    private Claim claim(String key, String device, String job, long tool, String invocation, String hash)
    {
        var jobs = jdbc.queryForList("select profile_revision from cad_drawing_job where job_id = ? and device_fingerprint = ? for update", Integer.class, job, device);
        if (jobs.isEmpty()) return rejected(404, "cad_tool_job_missing");
        if (!keys.accepts(key, device) || !enabled(tool)) return rejected(403, "cad_tool_not_allowed");
        var versions = jdbc.queryForList("""
            select tool_version from cad_drawing_profile_tool where profile_id = 'default' and profile_revision = ? and tool_id = ?
            """, Integer.class, jobs.get(0), tool);
        if (versions.isEmpty()) return rejected(403, "cad_tool_not_allowed");
        int version = versions.get(0);
        var previous = jdbc.query("""
            select tool_id, tool_version, argument_hash, state, result_json from cad_drawing_tool_invocation
            where job_id = ? and invocation_id = ?
            """, (row, index) -> new Prior(row.getLong(1), row.getInt(2), row.getString(3), row.getString(4), row.getString(5)), job, invocation);
        if (!previous.isEmpty())
        {
            var row = previous.get(0);
            if (row.tool() != tool || row.version() != version || !row.hash().equals(hash))
                return rejected(409, "cad_tool_invocation_conflict");
            if (row.state().equals("completed"))
            {
                try {
                    var result = json.readTree(row.result());
                    if (result.isObject() && result.size() == 1 && result.path("approved").isBoolean())
                        return new Claim(new Result(200, "completed", result), null, null);
                    return rejected(409, "cad_tool_result_unknown");
                }
                catch (Exception corrupt) { return rejected(409, "cad_tool_result_unknown"); }
            }
            if (row.state().equals("denied")) return rejected(403, "cad_tool_revoked");
            return rejected(409, "cad_tool_result_unknown");
        }
        var outstanding = jdbc.queryForList("select invocation_id from cad_drawing_tool_invocation where job_id = ? and state in ('running', 'unknown') limit 1", String.class, job);
        if (!outstanding.isEmpty()) return rejected(409, "cad_tool_result_unknown");
        var connector = connector(tool, version);
        if (connector == null) return rejected(409, "cad_tool_version_unavailable");
        jdbc.update("""
            insert into cad_drawing_tool_invocation (job_id, invocation_id, tool_id, tool_version, argument_hash, state)
            values (?, ?, ?, ?, ?, 'running')
            """, job, invocation, tool, version, hash);
        String dispatchId = UUID.randomUUID().toString();
        jdbc.update("insert into cad_drawing_tool_reconciliation (job_id, invocation_id, dispatch_id) values (?, ?, ?)",
            job, invocation, dispatchId);
        return new Claim(null, connector, dispatchId);
    }

    Result reconcile(String job, long tool, String invocation, long operator)
    {
        var target = reconciliation(job, tool, invocation);
        var blocked = reconciliationGate(target, tool);
        if (blocked != null) return blocked;
        var connector = connector(tool, target.version());
        if (connector == null) return new Result(409, "cad_tool_version_unavailable", null);
        DrawingTools.TerminalReceipt proof;
        try { proof = tools.terminalReceipt(connector, target.dispatchId()); }
        catch (Exception failure)
        {
            if (failure instanceof InterruptedException) Thread.currentThread().interrupt();
            return new Result(409, "cad_tool_result_unknown", null);
        }
        if (proof == null) return new Result(409, "cad_tool_result_unknown", null);
        return tx.execute(status -> {
            jdbc.queryForList("select job_id from cad_drawing_job where job_id = ? for update", String.class, job);
            var current = reconciliation(job, tool, invocation);
            var refusal = reconciliationGate(current, tool);
            if (refusal != null) return refusal;
            if (current.version() != target.version() || !current.dispatchId().equals(target.dispatchId()) || connector(tool, current.version()) == null)
                return new Result(409, "cad_tool_version_unavailable", null);
            int updated = jdbc.update("""
                update cad_drawing_tool_invocation set state = 'completed', result_json = ?
                where job_id = ? and invocation_id = ? and state in ('running', 'unknown')
                """, proof.result().toString(), job, invocation);
            if (updated != 1) return new Result(409, "cad_tool_result_changed", null);
            if (jdbc.update("""
                update cad_drawing_tool_reconciliation set operator_id = ?, evidence = ?, conclusion = 'completed', reconciled_at = current_timestamp
                where job_id = ? and invocation_id = ? and operator_id is null
                """, operator, proof.evidence(), job, invocation) != 1) throw new IllegalStateException("Missing reconciliation record");
            return new Result(200, "cad_tool_reconciled", null);
        });
    }

    private Reconciliation reconciliation(String job, long tool, String invocation)
    {
        return jdbc.query("""
            select i.tool_version, i.state, r.dispatch_id, r.conclusion
            from cad_drawing_tool_invocation i
            join cad_drawing_job j on j.job_id = i.job_id
            join cad_drawing_profile_tool p on p.profile_id = 'default' and p.profile_revision = j.profile_revision
                and p.tool_id = i.tool_id and p.tool_version = i.tool_version
            left join cad_drawing_tool_reconciliation r on r.job_id = i.job_id and r.invocation_id = i.invocation_id
            where i.job_id = ? and i.invocation_id = ? and i.tool_id = ?
            """, (row, index) -> new Reconciliation(row.getInt(1), row.getString(2), row.getString(3), row.getString(4)),
            job, invocation, tool).stream().findFirst().orElse(null);
    }

    private Result reconciliationGate(Reconciliation target, long tool)
    {
        if (target == null) return new Result(404, "cad_tool_invocation_missing", null);
        if (!enabled(tool)) return new Result(403, "cad_tool_revoked", null);
        if (connector(tool, target.version()) == null) return new Result(409, "cad_tool_version_unavailable", null);
        if ("completed".equals(target.conclusion())) return new Result(200, "cad_tool_reconciled", null);
        if (target.dispatchId() == null || !("running".equals(target.state()) || "unknown".equals(target.state())))
            return new Result(409, "cad_tool_not_reconcilable", null);
        return null;
    }

    boolean enabled(long tool)
    {
        return tool == DrawingTools.FLANGE_REVIEW && jdbc.queryForList("select tool_id from cad_drawing_tool_revocation where tool_id = ?", Long.class, tool).isEmpty();
    }

    DrawingTools.Connector connector(long tool, int version)
    {
        if (version <= 1) return null;
        var rows = jdbc.query("select endpoint, credential_ref from cad_drawing_tool_version where tool_id = ? and tool_version = ?",
            (row, index) -> new ConnectorConfig(row.getString(1), row.getString(2)), tool, version);
        if (rows.isEmpty()) return null;
        var config = rows.get(0);
        try { return tools.connector(version, config.endpoint(), config.credentialRef()); }
        catch (IllegalArgumentException invalid) { return null; }
    }

    Map<Long, Integer> toolVersions(String profile, int revision)
    {
        return jdbc.query("""
            select tool_id, tool_version from cad_drawing_profile_tool where profile_id = ? and profile_revision = ? order by tool_id
            """, rows -> {
                var versions = new LinkedHashMap<Long, Integer>();
                while (rows.next()) versions.put(rows.getLong(1), rows.getInt(2));
                return versions;
            }, profile, revision);
    }

    private boolean finish(String job, String invocation, String state, String result)
    {
        return jdbc.update("update cad_drawing_tool_invocation set state = ?, result_json = ? where job_id = ? and invocation_id = ? and state = 'running'",
            state, result, job, invocation) == 1;
    }

    private static String hash(String value)
    {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8))); }
        catch (NoSuchAlgorithmException impossible) { throw new IllegalStateException(impossible); }
    }

    record Result(int status, String code, JsonNode value) {}
    private static Claim rejected(int status, String code) { return new Claim(new Result(status, code, null), null, null); }
    private record Claim(Result result, DrawingTools.Connector connector, String dispatchId) {}
    private record Reconciliation(int version, String state, String dispatchId, String conclusion) {}
    private record ConnectorConfig(String endpoint, String credentialRef) {}
    private record Prior(long tool, int version, String hash, String state, String result) {}
}
