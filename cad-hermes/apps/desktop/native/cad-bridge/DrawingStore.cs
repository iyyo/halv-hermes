using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;

namespace CadBridge;

internal sealed class DrawingStore(string root, DraftRegistry registry)
{
    private sealed record Draft(string JobId, string Id, string Path)
    {
        internal List<Receipt> Receipts { get; } = [];
        internal bool Cancelled { get; init; }
    }

    private sealed record Receipt(string jobId, string documentId, string batchId, int sequence, string payloadHash, bool checkpointSaved, int entityCount);
    private sealed record SaveReceipt(string attemptId, string jobId, string documentId, string path, string result, bool writerStopped, bool reopened, bool verified);

    private readonly Dictionary<string, SaveReceipt> saves = new(StringComparer.Ordinal);

    internal object Run(string operation, JsonElement payload) => operation switch
    {
        "probe" => Probe(payload),
        "createDraft" => Create(payload),
        "inspectDraft" => InspectDraft(payload),
        "applyBatch" => Apply(payload),
        "inspectBatch" => InspectBatch(payload),
        "save" => Save(payload, false),
        "inspect" => Save(payload, true),
        "cancel" => Cancel(payload),
        _ => throw new InvalidDataException("unsupported_operation"),
    };

    private object Probe(JsonElement payload)
    {
        Wire.Fields(payload, "challenge");
        var challenge = Wire.Id(payload, "challenge");
        var path = Scratch();
        try
        {
            using (var db = new Database(true, true))
            {
                using var tx = db.TransactionManager.StartTransaction();
                var blocks = (BlockTable)tx.GetObject(db.BlockTableId, OpenMode.ForRead);
                var model = (BlockTableRecord)tx.GetObject(blocks[BlockTableRecord.ModelSpace], OpenMode.ForWrite);
                using var circle = new Circle(Point3d.Origin, Vector3d.ZAxis, 5);
                model.AppendEntity(circle);
                tx.AddNewlyCreatedDBObject(circle, true);
                tx.Commit();
                db.SaveAs(path, DwgVersion.Current);
            }
            using var reopened = Open(path);
            using var read = reopened.TransactionManager.StartTransaction();
            var table = (BlockTable)read.GetObject(reopened.BlockTableId, OpenMode.ForRead);
            var space = (BlockTableRecord)read.GetObject(table[BlockTableRecord.ModelSpace], OpenMode.ForRead);
            if (space.Cast<ObjectId>().Count(id => read.GetObject(id, OpenMode.ForRead) is Circle c && c.Radius == 5 && c.Center == Point3d.Origin) != 1)
                throw new InvalidDataException("probe_readback_failed");
            return new { challenge, saved = true, reopened = true, verified = true, disposable = true };
        }
        finally { File.Delete(path); }
    }

    private object Create(JsonElement payload)
    {
        Wire.Fields(payload, "jobId");
        var jobId = Wire.Id(payload, "jobId");
        var draft = Restore(jobId);
        if (draft is null)
        {
            var documentId = DraftId(jobId);
            if (File.Exists(DraftPath(documentId))) throw new InvalidDataException("draft_outcome_unknown");
            draft = new Draft(jobId, documentId, DraftPath(documentId));
            var staging = Scratch();
            try
            {
                using (var db = new Database(true, true) { Insunits = UnitsValue.Millimeters })
                {
                    using var tx = db.TransactionManager.StartTransaction();
                    WriteMarker(db, tx, "CAD_BRIDGE_DOCUMENT", DraftIdentity(draft));
                    tx.Commit();
                    db.SaveAs(staging, DwgVersion.Current);
                }
                FlushDwg(staging);
                File.Move(staging, draft.Path, false);
                registry.Write(new(1, jobId, documentId, false), false);
            }
            finally { File.Delete(staging); }
        }
        return new { jobId, documentId = draft.Id };
    }

    private static string DraftId(string jobId) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(jobId)))[..32].ToLowerInvariant();

    private object InspectDraft(JsonElement payload)
    {
        Wire.Fields(payload, "jobId");
        var jobId = Wire.Id(payload, "jobId");
        var draft = Restore(jobId);
        if (draft is not null) return new { jobId, writerStopped = true, result = "found", documentId = draft.Id };
        if (File.Exists(DraftPath(DraftId(jobId)))) return new { jobId, result = "unknown" };
        return new { jobId, writerStopped = true, result = "absent" };
    }

    private object Apply(JsonElement payload)
    {
        Wire.Fields(payload, "jobId", "documentId", "batchId", "sequence", "payloadHash", "operations");
        var draft = Bound(payload);
        var batchId = Wire.Id(payload, "batchId");
        var sequence = payload.GetProperty("sequence").GetInt32();
        var operations = payload.GetProperty("operations");
        var count = operations.GetArrayLength();
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(operations.GetRawText()))).ToLowerInvariant();
        if (hash != Wire.Id(payload, "payloadHash") || count is < 1 or > 4096 || sequence is < 1 or > 3 ||
            batchId != BatchId(sequence))
            throw new InvalidDataException("invalid_batch");

        var receipt = new Receipt(draft.JobId, draft.Id, batchId, sequence, hash, true, count);
        if (sequence <= draft.Receipts.Count)
        {
            if (receipt != draft.Receipts[sequence - 1]) throw new InvalidDataException("batch_conflict");
            using var db = Open(draft.Path);
            using var tx = db.TransactionManager.StartTransaction();
            VerifyDraft(db, tx, draft);
            return receipt;
        }
        if (draft.Cancelled || sequence != draft.Receipts.Count + 1) throw new InvalidDataException("batch_not_allowed");

        var staging = Scratch();
        try
        {
            using (var db = Open(draft.Path))
            {
                using var tx = db.TransactionManager.StartTransaction();
                VerifyDraft(db, tx, draft);
                Geometry.Append(db, tx, operations);
                WriteMarker(db, tx, $"CAD_BRIDGE_BATCH_{sequence}", JsonSerializer.Serialize(receipt));
                tx.Commit();
                db.SaveAs(staging, DwgVersion.Current);
            }
            FlushDwg(staging);
            CheckPath(draft.Path);
            File.Move(staging, draft.Path, true);
            draft.Receipts.Add(receipt);
            return receipt;
        }
        finally { File.Delete(staging); }
    }

    private object Save(JsonElement payload, bool inspect)
    {
        Wire.Fields(payload, "attemptId", "jobId", "documentId", "path");
        var attemptId = Wire.Id(payload, "attemptId");
        var jobId = Wire.Id(payload, "jobId");
        var documentId = Wire.Id(payload, "documentId");
        var path = payload.GetProperty("path").GetString() ?? throw new InvalidDataException("invalid_path");
        if (saves.TryGetValue(attemptId, out var prior))
        {
            if (prior.jobId != jobId || prior.documentId != documentId || prior.path != path)
                throw new InvalidDataException("attempt_conflict");
            if (prior.result == "saved") VerifyFinal(path, Bound(payload), SaveIdentity(prior));
            return prior;
        }
        SaveReceipt Outcome(string result) => new(attemptId, jobId, documentId, path, result, result != "unknown", result == "saved", result == "saved");
        var stamp = SaveIdentity(Outcome("saved"));
        var previous = registry.SaveIntent(attemptId);
        if (previous is not null && previous != stamp) throw new InvalidDataException("attempt_conflict");
        try { ExportPath.Check(path); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException)
        {
            if (inspect || previous is not null) return new { result = "unknown" };
            return saves[attemptId] = Outcome("failed");
        }
        if (inspect || previous is not null)
        {
            if (previous is null || !File.Exists(path)) return new { result = "unknown" };
            var restored = Restore(jobId);
            if (restored is null || restored.Id != documentId || restored.Receipts.Count != 3) return new { result = "unknown" };
            VerifyFinal(path, restored, stamp);
            return Outcome("saved");
        }
        var draft = Bound(payload);
        if (draft.Cancelled || draft.Receipts.Count != 3) throw new InvalidDataException("save_not_allowed");
        registry.RecordSaveIntent(attemptId, stamp);
        if (File.Exists(path)) return saves[attemptId] = Outcome("failed");
        var staging = Path.Combine(Path.GetDirectoryName(path)!, $".cad-export-{Guid.NewGuid():N}.dwg");
        saves[attemptId] = Outcome("unknown");
        var published = false;
        try
        {
            using (var db = Open(draft.Path))
            {
                using var tx = db.TransactionManager.StartTransaction();
                VerifyDraft(db, tx, draft);
                WriteMarker(db, tx, "CAD_BRIDGE_FINAL_SAVE", stamp);
                tx.Commit();
                db.SaveAs(staging, DwgVersion.Current);
            }
            FlushDwg(staging);
            ExportPath.Check(path);
            File.Move(staging, path, false);
            published = true;
            VerifyFinal(path, draft, stamp);
            return saves[attemptId] = Outcome("saved");
        }
        catch (Exception error) when (!published && error is IOException or UnauthorizedAccessException or Autodesk.AutoCAD.Runtime.Exception)
        { return saves[attemptId] = Outcome("failed"); }
        finally { File.Delete(staging); }
    }

    private object InspectBatch(JsonElement payload)
    {
        Wire.Fields(payload, "jobId", "documentId", "batchId", "sequence", "payloadHash");
        var jobId = Wire.Id(payload, "jobId");
        var documentId = Wire.Id(payload, "documentId");
        var batchId = Wire.Id(payload, "batchId");
        var hash = Wire.Id(payload, "payloadHash");
        var sequence = payload.GetProperty("sequence").GetInt32();
        var draft = Restore(jobId);
        if (draft is null || draft.Id != documentId || sequence < 1 || sequence > draft.Receipts.Count)
            return new { result = "unknown" };
        var receipt = draft.Receipts[sequence - 1];
        if (receipt.batchId != batchId || receipt.payloadHash != hash) throw new InvalidDataException("batch_conflict");
        return new { writerStopped = true, receipt };
    }

    private object Cancel(JsonElement payload)
    {
        Wire.Fields(payload, "jobId", "documentId");
        var draft = Bound(payload);
        if (!draft.Cancelled) registry.Write(new(1, draft.JobId, draft.Id, true), true);
        return new { jobId = draft.JobId, documentId = draft.Id };
    }

    private Draft Bound(JsonElement payload)
    {
        var draft = Restore(Wire.Id(payload, "jobId"));
        if (draft is null || draft.Id != Wire.Id(payload, "documentId"))
            throw new InvalidDataException("document_mismatch");
        return draft;
    }

    private string DraftPath(string documentId) => Path.Combine(root, $"cad-{documentId}.dwg");

    private static void FlushDwg(string path)
    {
        using var file = new FileStream(path, FileMode.Open, FileAccess.Write, FileShare.None);
        file.Flush(flushToDisk: true);
    }

    private Draft? Restore(string jobId)
    {
        var registered = registry.Read(jobId);
        if (registered is null) return null;
        var draft = new Draft(jobId, registered.DocumentId, DraftPath(registered.DocumentId)) { Cancelled = registered.Cancelled };
        using var db = Open(draft.Path);
        using var tx = db.TransactionManager.StartTransaction();
        var dictionary = (DBDictionary)tx.GetObject(db.NamedObjectsDictionaryId, OpenMode.ForRead);
        VerifyMarker(tx, dictionary, "CAD_BRIDGE_DOCUMENT", DraftIdentity(draft));
        for (var sequence = 1; sequence <= 3; sequence++)
        {
            var key = $"CAD_BRIDGE_BATCH_{sequence}";
            if (!dictionary.Contains(key)) continue;
            var text = ReadMarker(tx, dictionary, key);
            var receipt = JsonSerializer.Deserialize<Receipt>(text);
            if (receipt is null || text != JsonSerializer.Serialize(receipt) || receipt.jobId != jobId ||
                receipt.documentId != draft.Id || sequence != draft.Receipts.Count + 1 || receipt.sequence != sequence ||
                receipt.batchId != BatchId(sequence) || !receipt.checkpointSaved || receipt.entityCount is < 1 or > 4096 ||
                receipt.payloadHash is null || receipt.payloadHash.Length != 64 || receipt.payloadHash.Any(c => c is not (>= '0' and <= '9' or >= 'a' and <= 'f')))
                throw new InvalidDataException("invalid_dwg_checkpoint");
            draft.Receipts.Add(receipt);
        }
        return draft;
    }

    private static string BatchId(int sequence) => sequence == 1 ? "outline" : sequence == 2 ? "holes" : "dimensions";

    private string Scratch()
    {
        var path = Path.Combine(root, $"cad-{Guid.NewGuid():N}.dwg");
        CheckPath(path);
        return path;
    }

    private void CheckPath(string path)
    {
        if (!Path.IsPathFullyQualified(path) || Path.GetFullPath(path) != path || !Path.GetExtension(path).Equals(".dwg", StringComparison.OrdinalIgnoreCase) ||
            !string.Equals(Path.GetDirectoryName(path), root, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("path_outside_isolated_root");
        var name = Path.GetFileName(path);
        if (name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || Wire.DeviceName(name.Split('.')[0].TrimEnd(' ')))
            throw new InvalidDataException("invalid_path");
        for (DirectoryInfo? directory = new(root); directory != null; directory = directory.Parent)
            if ((directory.Attributes & FileAttributes.ReparsePoint) != 0 || !directory.Exists)
                throw new InvalidDataException("invalid_isolated_root");
        try
        {
            var attributes = File.GetAttributes(path);
            if ((attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
                throw new InvalidDataException("linked_path");
        }
        catch (FileNotFoundException) { /* A new output DWG has no attributes yet. */ }
    }

    private Database Open(string path, bool export = false)
    {
        if (export) ExportPath.Check(path);
        else CheckPath(path);
        var db = new Database(false, true);
        try
        {
            db.ReadDwgFile(path, FileOpenMode.OpenForReadAndReadShare, false, null);
            db.CloseInput(true);
            return db;
        }
        catch { db.Dispose(); throw; }
    }

    private static void WriteMarker(Database db, Transaction tx, string key, string value)
    {
        var dictionary = (DBDictionary)tx.GetObject(db.NamedObjectsDictionaryId, OpenMode.ForWrite);
        using var data = new ResultBuffer(value.Chunk(64).Select(chunk => new TypedValue((int)DxfCode.Text, new string(chunk))).ToArray());
        using var marker = new Xrecord { Data = data };
        dictionary.SetAt(key, marker);
        tx.AddNewlyCreatedDBObject(marker, true);
    }

    private static string ReadMarker(Transaction tx, DBDictionary dictionary, string key)
    {
        var marker = (Xrecord)tx.GetObject(dictionary.GetAt(key), OpenMode.ForRead);
        using var data = marker.Data;
        return string.Concat(data.AsArray().Select(item => (string)item.Value));
    }

    private static void VerifyMarker(Transaction tx, DBDictionary dictionary, string key, string value)
    {
        if (ReadMarker(tx, dictionary, key) != value)
            throw new InvalidDataException("dwg_readback_mismatch");
    }

    private static string DraftIdentity(Draft draft) => JsonSerializer.Serialize(new { draft.JobId, draft.Id });

    private static string SaveIdentity(SaveReceipt save) => JsonSerializer.Serialize(new { save.attemptId, save.jobId, save.documentId, save.path });

    private void VerifyFinal(string path, Draft draft, string stamp)
    {
        using var db = Open(path, true);
        using var tx = db.TransactionManager.StartTransaction();
        var dictionary = (DBDictionary)tx.GetObject(db.NamedObjectsDictionaryId, OpenMode.ForRead);
        VerifyMarker(tx, dictionary, "CAD_BRIDGE_FINAL_SAVE", stamp);
        VerifyDraft(db, tx, draft);
    }

    private static void VerifyDraft(Database db, Transaction tx, Draft draft)
    {
        var dictionary = (DBDictionary)tx.GetObject(db.NamedObjectsDictionaryId, OpenMode.ForRead);
        VerifyMarker(tx, dictionary, "CAD_BRIDGE_DOCUMENT", DraftIdentity(draft));
        foreach (var receipt in draft.Receipts)
            VerifyMarker(tx, dictionary, $"CAD_BRIDGE_BATCH_{receipt.sequence}", JsonSerializer.Serialize(receipt));
    }
}
