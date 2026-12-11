using System.IO.Pipes;
using System.Text;
using CadBridge;

if (args is ["--writer-lease", var root])
{
    try { using var lease = new DraftRegistry(root).AcquireWriter(); return 0; }
    catch (IOException) { return 11; }
}

using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
var stop = timeout.Token;
var name = $"cad-wire-{Guid.NewGuid():N}";
await using var server = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
    PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly | PipeOptions.FirstPipeInstance);
await using var client = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
await Task.WhenAll(server.WaitForConnectionAsync(stop), client.ConnectAsync(stop));
using var input = new BufferedStream(server);
const string hello = "{\"id\":\"request-1\",\"operation\":\"hello\",\"payload\":{\"challenge\":\"test\"}}\n";
var writing = client.WriteAsync(Encoding.UTF8.GetBytes(hello + hello), stop);
for (var i = 0; i < 2; i++)
{
    using var doc = await Wire.Read(input, stop) ?? throw new Exception("missing_frame");
    var request = Wire.Request(doc.RootElement);
    Wire.Fields(request.Payload, "challenge");
    if (request.Id != "request-1" || request.Operation != "hello" || Wire.Id(request.Payload, "challenge") != "test")
        throw new Exception("invalid_frame");
}
await writing;

await Reject("{\"id\":\"a\",\"id\":\"b\",\"operation\":\"hello\",\"payload\":{}}\n", "unexpected_field");
await Reject("{\"id\":\"a\",\"operation\":\"hello\"}\n", "missing_field");
await Reject("{\"id\":\"a\",\"operation\":\"../hello\",\"payload\":{}}\n", "invalid_identifier");
await Reject("{}", "incomplete_frame");
await Reject(new string(' ', 1024 * 1024 + 1), "frame_too_large");
if (!Wire.DeviceName("nUl") || !Wire.DeviceName("Lpt²") || Wire.DeviceName("图纸") || Wire.DeviceName("COM0"))
    throw new Exception("invalid_device_name_filter");
Console.WriteLine("CAD wire smoke passed");
RegistrySmoke.Run();
ExportPathSmoke.Run();
WriterLifetimeSmoke.Run();
return 0;

async Task Reject(string frame, string code)
{
    using var stream = new MemoryStream(Encoding.UTF8.GetBytes(frame));
    try
    {
        using var doc = await Wire.Read(stream, stop) ?? throw new Exception("missing_frame");
        Wire.Request(doc.RootElement);
    }
    catch (InvalidDataException error) when (error.Message == code) { return; }
    throw new Exception($"expected_{code}");
}
