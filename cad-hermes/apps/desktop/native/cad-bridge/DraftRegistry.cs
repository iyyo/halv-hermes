using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace CadBridge;

internal sealed class DraftRegistry(string root)
{
    internal sealed record Registration(int Version, string JobId, string DocumentId, bool Cancelled);

    // The handle stays open for the entire CAD writer lifetime, including any in-flight work.
    internal FileStream AcquireWriter()
    {
        var path = Path.Combine(root, ".cad-bridge-writer.lock");
        CheckFile(path);
        return new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
    }

    internal Registration? Read(string jobId)
    {
        var path = RegistrationPath(jobId);
        CheckFile(path);
        if (!File.Exists(path)) return null;
        using var input = File.OpenRead(path);
        if (input.Length > 1024) throw new InvalidDataException("invalid_draft_registration");
        using var json = JsonDocument.Parse(input);
        var data = json.RootElement;
        Wire.Fields(data, "Version", "JobId", "DocumentId", "Cancelled");
        var id = Wire.Id(data, "DocumentId");
        if (data.GetProperty("Version").GetInt32() != 1 || Wire.Id(data, "JobId") != jobId ||
            !Guid.TryParseExact(id, "N", out var guid) || id != guid.ToString("N"))
            throw new InvalidDataException("invalid_draft_registration");
        return new Registration(1, jobId, id, data.GetProperty("Cancelled").GetBoolean());
    }

    internal void Write(Registration registration, bool replace)
        => WriteFile(RegistrationPath(registration.JobId), registration, replace);

    internal string? SaveIntent(string attemptId)
    {
        var path = KeyPath("save", attemptId);
        CheckFile(path);
        if (!File.Exists(path)) return null;
        using var input = File.OpenRead(path);
        if (input.Length > 32768) throw new InvalidDataException("invalid_save_intent");
        return JsonSerializer.Deserialize<string>(input) ?? throw new InvalidDataException("invalid_save_intent");
    }

    internal void RecordSaveIntent(string attemptId, string stamp) => WriteFile(KeyPath("save", attemptId), stamp, false);

    private void WriteFile<T>(string path, T data, bool replace)
    {
        CheckFile(path);
        var staging = Path.Combine(root, $".cad-registration-{Guid.NewGuid():N}.tmp");
        var output = new FileStream(staging, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        try
        {
            using (output)
            {
                JsonSerializer.Serialize(output, data);
                output.Flush(flushToDisk: true);
            }
            File.Move(staging, path, replace);
        }
        finally { File.Delete(staging); }
    }

    private string RegistrationPath(string jobId) => KeyPath("job", jobId);

    private string KeyPath(string kind, string id) => Path.Combine(root,
        $".cad-{kind}-{Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(id)))}.json");

    private void CheckFile(string path)
    {
        for (DirectoryInfo? directory = new(root); directory != null; directory = directory.Parent)
            if (!directory.Exists || (directory.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new InvalidDataException("invalid_isolated_root");
        try
        {
            if ((File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
                throw new InvalidDataException("linked_registration_path");
        }
        catch (FileNotFoundException) { /* The lock or registration can be new. */ }
    }
}
