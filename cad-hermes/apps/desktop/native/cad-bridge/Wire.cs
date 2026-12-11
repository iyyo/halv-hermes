using System.Text.Json;
using System.Text.RegularExpressions;

namespace CadBridge;

internal static partial class Wire
{
    private const int MaxFrameBytes = 1024 * 1024;

    [GeneratedRegex(@"\A[A-Za-z0-9_-]{1,128}\z", RegexOptions.CultureInvariant)]
    private static partial Regex Identifier();

    [GeneratedRegex(@"\A(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex ReservedDevice();

    internal static bool DeviceName(string name) => ReservedDevice().IsMatch(name);

    internal static (string Id, string Operation, JsonElement Payload) Request(JsonElement request)
    {
        Fields(request, "id", "operation", "payload");
        return (Id(request, "id"), Id(request, "operation"), request.GetProperty("payload"));
    }

    internal static async Task<JsonDocument?> Read(Stream stream, CancellationToken stop)
    {
        using var frame = new MemoryStream();
        var next = new byte[1];
        while (await stream.ReadAsync(next, stop) != 0)
        {
            if (next[0] == '\n') return JsonDocument.Parse(frame.ToArray(), new JsonDocumentOptions { MaxDepth = 16 });
            if (frame.Length == MaxFrameBytes) throw new InvalidDataException("frame_too_large");
            frame.WriteByte(next[0]);
        }
        if (frame.Length != 0) throw new InvalidDataException("incomplete_frame");
        return null;
    }

    internal static string Id(JsonElement value, string key)
    {
        var id = value.GetProperty(key).GetString();
        if (id is null || !Identifier().IsMatch(id)) throw new InvalidDataException("invalid_identifier");
        return id;
    }

    internal static void Fields(JsonElement value, params string[] keys)
    {
        var remaining = keys.ToHashSet(StringComparer.Ordinal);
        foreach (var field in value.EnumerateObject())
            if (!remaining.Remove(field.Name)) throw new InvalidDataException("unexpected_field");
        if (remaining.Count != 0) throw new InvalidDataException("missing_field");
    }
}
