using System.Diagnostics;
using CadBridge;

internal static class RegistrySmoke
{
    internal static void Run()
    {
        var root = Directory.CreateTempSubdirectory("cad-registry-smoke-");
        try
        {
            var initial = new DraftRegistry(root.FullName);
            var restart = new DraftRegistry(root.FullName);
            var registration = new DraftRegistry.Registration(1, "job-1", Guid.NewGuid().ToString("N"), false);
            using (initial.AcquireWriter())
            {
                RejectIo(() => restart.AcquireWriter().Dispose());
                VerifyOtherProcess(root.FullName, 11);
                if (initial.Read("job-1") is not null || initial.SaveIntent("attempt-1") is not null)
                    throw new Exception("unregistered_state");
                initial.Write(registration, false);
                RejectIo(() => initial.Write(registration with { DocumentId = Guid.NewGuid().ToString("N") }, false));
                initial.Write(registration with { Cancelled = true }, true);
                initial.RecordSaveIntent("attempt-1", "immutable save identity");
                RejectIo(() => initial.RecordSaveIntent("attempt-1", "another save"));
            }
            VerifyOtherProcess(root.FullName, 0);
            using (restart.AcquireWriter())
            {
                if (restart.Read("job-1") != registration with { Cancelled = true } || restart.Read("JOB-1") is not null ||
                    restart.SaveIntent("attempt-1") != "immutable save identity")
                    throw new Exception("registry_restart_mismatch");
                var manifest = root.EnumerateFiles(".cad-job-*.json").Single();
                File.WriteAllText(manifest.FullName, "{\"Version\":999,\"JobId\":\"job-1\",\"DocumentId\":\"" + registration.DocumentId + "\",\"Cancelled\":false}");
                RejectIo(() => restart.Read("job-1"));
            }
        }
        finally
        {
            foreach (var file in root.EnumerateFiles()) file.Delete();
            root.Delete();
        }
        Console.WriteLine("CAD draft registry smoke passed");
    }

    internal static void VerifyOtherProcess(string root, int expectedExitCode)
    {
        var executable = Environment.ProcessPath ?? throw new Exception("missing_test_executable");
        var start = new ProcessStartInfo(executable) { UseShellExecute = false };
        if (Path.GetFileNameWithoutExtension(executable).Equals("dotnet", StringComparison.OrdinalIgnoreCase))
            start.ArgumentList.Add(typeof(RegistrySmoke).Assembly.Location);
        start.ArgumentList.Add("--writer-lease");
        start.ArgumentList.Add(root);
        using var process = Process.Start(start) ?? throw new Exception("missing_test_child");
        if (!process.WaitForExit(10000))
        {
            process.Kill();
            process.WaitForExit();
            throw new Exception("registry_writer_timeout");
        }
        if (process.ExitCode != expectedExitCode) throw new Exception("unexpected_registry_writer_exit");
    }

    private static void RejectIo(Action action)
    {
        try { action(); }
        catch (Exception error) when (error is IOException or InvalidDataException) { return; }
        throw new Exception("expected_registry_rejection");
    }
}
