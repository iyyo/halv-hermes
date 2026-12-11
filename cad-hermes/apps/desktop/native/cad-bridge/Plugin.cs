using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Autodesk.AutoCAD.Runtime;
using Microsoft.Win32.SafeHandles;
using CadApplication = Autodesk.AutoCAD.ApplicationServices.Core.Application;

[assembly: ExtensionApplication(typeof(CadBridge.Plugin))]

namespace CadBridge;

public sealed class Plugin : IExtensionApplication
{
    private readonly CancellationTokenSource lifetime = new();
    private readonly Channel<Work> commands = Channel.CreateBounded<Work>(1);
    private DrawingStore? store;
    private Process? host;
    private WriterLifetime? writer;

    private sealed record Work(string Operation, JsonElement Payload, TaskCompletionSource<JsonElement> Completion);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out uint processId);

    public void Initialize()
    {
        var pipeName = Consume("CAD_BRIDGE_PIPE");
        var token = Consume("CAD_BRIDGE_TOKEN");
        var hostPid = Consume("CAD_BRIDGE_HOST_PID");
        var root = Consume("CAD_BRIDGE_ROOT");
        if (pipeName is null || !System.Text.RegularExpressions.Regex.IsMatch(pipeName, @"\A[A-Za-z0-9_-]{16,128}\z") ||
            token is null || token.Length is < 32 or > 256 || !int.TryParse(hostPid, out var expectedPid) || expectedPid <= 0 ||
            root is null || !System.Text.RegularExpressions.Regex.IsMatch(root, @"\A[A-Za-z]:\\[^\\]") ||
            !Path.IsPathFullyQualified(root) || !Directory.Exists(root)) return;

        host = Process.GetProcessById(expectedPid);
        root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(root));
        var registry = new DraftRegistry(root);
        try { writer = new WriterLifetime(registry.AcquireWriter()); }
        catch (System.Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            Trace.WriteLine($"CAD bridge cannot acquire its writer lock: {error.GetType().Name}");
            return;
        }
        store = new DrawingStore(root, registry);
        host.Exited += HostExited;
        host.EnableRaisingEvents = true;
        if (host.HasExited) { Stop(); return; }
        var executable = Environment.ProcessPath ?? throw new InvalidOperationException("cad_executable_missing");
        var metadata = FileVersionInfo.GetVersionInfo(executable);
        var version = metadata.FileVersion ?? throw new InvalidOperationException("cad_version_missing");
        var product = metadata.ProductName ?? throw new InvalidOperationException("cad_product_missing");
        CadApplication.Idle += OnIdle;
        var tokenBytes = Encoding.UTF8.GetBytes(token);
        _ = Task.Run(() => Serve(pipeName, tokenBytes, expectedPid, product, version));
    }

    public void Terminate()
    {
        CadApplication.Idle -= OnIdle;
        Stop();
        if (host is not null)
        {
            host.Exited -= HostExited;
            host.Dispose();
        }
    }

    private void HostExited(object? sender, EventArgs args) => Stop();

    private void Stop()
    {
        lifetime.Cancel();
        commands.Writer.TryComplete();
        writer?.Stop();
    }

    private void OnIdle(object? sender, EventArgs args)
    {
        if (lifetime.IsCancellationRequested || !commands.Reader.TryRead(out var work)) return;
        try { work.Completion.SetResult(writer!.Run(() => JsonSerializer.SerializeToElement(store!.Run(work.Operation, work.Payload)))); }
        catch (System.Exception error) { work.Completion.SetException(error); }
    }

    private async Task Serve(string pipeName, byte[] token, int expectedPid, string product, string version)
    {
        var stop = lifetime.Token;
        var connectionId = Guid.NewGuid().ToString("N");
        try
        {
            await using var pipe = new NamedPipeServerStream(pipeName, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
                PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly | PipeOptions.FirstPipeInstance);
            using var handshake = CancellationTokenSource.CreateLinkedTokenSource(stop);
            handshake.CancelAfter(TimeSpan.FromSeconds(30));
            await pipe.WaitForConnectionAsync(handshake.Token);
            if (!GetNamedPipeClientProcessId(pipe.SafePipeHandle, out var clientPid) || clientPid != (uint)expectedPid) return;
            using var input = new BufferedStream(pipe, 4096);
            using var hello = await Wire.Read(input, handshake.Token);
            if (hello is null) return;
            var (id, operation, payload) = Wire.Request(hello.RootElement);
            Wire.Fields(payload, "token", "challenge");
            var supplied = Encoding.UTF8.GetBytes(payload.GetProperty("token").GetString() ?? "");
            var authorized = CryptographicOperations.FixedTimeEquals(token, supplied);
            CryptographicOperations.ZeroMemory(supplied);
            CryptographicOperations.ZeroMemory(token);
            if (operation != "hello" || !authorized) return;
            var challenge = Wire.Id(payload, "challenge");
            await Send(pipe, new { id, result = new { challenge, protocolVersion = 1, product, version,
                pid = Environment.ProcessId, pluginBuild = typeof(Plugin).Assembly.GetName().Version!.ToString(), connectionId } }, handshake.Token);

            var probed = false;
            while (await Wire.Read(input, stop) is { } document)
            {
                using (document)
                {
                    var (requestId, method, parameters) = Wire.Request(document.RootElement);
                    try
                    {
                        if (method == "probe" && Wire.Id(parameters, "challenge") != challenge)
                            throw new InvalidDataException("probe_challenge_mismatch");
                        if (!probed && method != "probe") throw new InvalidDataException("probe_required");
                        var completion = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
                        await commands.Writer.WriteAsync(new Work(method, parameters.Clone(), completion), stop);
                        var data = await completion.Task.WaitAsync(stop);
                        if (method == "probe") probed = true;
                        var result = data.EnumerateObject().ToDictionary(p => p.Name, p => (object)p.Value);
                        result.Add("connectionId", connectionId);
                        result.Add("pid", Environment.ProcessId);
                        await Send(pipe, new { id = requestId, result }, stop);
                    }
                    catch (System.Exception error) when (!stop.IsCancellationRequested)
                    {
                        var code = error is InvalidDataException ? error.Message : "cad_operation_unconfirmed";
                        await Send(pipe, new { id = requestId, error = code }, stop);
                    }
                }
            }
        }
        catch (System.Exception error) when (error is IOException or OperationCanceledException or JsonException or InvalidOperationException or KeyNotFoundException or UnauthorizedAccessException)
        {
            Trace.WriteLine($"CAD bridge closed: {error.GetType().Name}");
        }
        finally
        {
            CryptographicOperations.ZeroMemory(token);
            Stop();
        }
    }

    private static async Task Send(Stream stream, object message, CancellationToken stop)
    {
        await stream.WriteAsync(JsonSerializer.SerializeToUtf8Bytes(message), stop);
        await stream.WriteAsync("\n"u8.ToArray(), stop);
        await stream.FlushAsync(stop);
    }

    private static string? Consume(string name)
    {
        var value = Environment.GetEnvironmentVariable(name);
        Environment.SetEnvironmentVariable(name, null);
        return value;
    }
}
