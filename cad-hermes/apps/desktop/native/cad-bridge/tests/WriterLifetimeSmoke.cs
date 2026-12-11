using CadBridge;

internal static class WriterLifetimeSmoke
{
    internal static void Run()
    {
        var root = Directory.CreateTempSubdirectory("cad-writer-lifetime-");
        try
        {
            var writer = new WriterLifetime(new DraftRegistry(root.FullName).AcquireWriter());
            using var entered = new ManualResetEventSlim();
            using var release = new ManualResetEventSlim();
            using var stopping = new ManualResetEventSlim();
            var work = Task.Run(() => writer.Run(() =>
            {
                entered.Set();
                if (!release.Wait(10000)) throw new Exception("writer_test_timeout");
                return 1;
            }));
            if (!entered.Wait(10000)) throw new Exception("writer_not_started");
            var stop = Task.Run(() => { stopping.Set(); writer.Stop(); });
            stopping.Wait();
            RegistrySmoke.VerifyOtherProcess(root.FullName, 11);
            if (stop.IsCompleted) throw new Exception("lease_released_during_write");
            release.Set();
            Task.WaitAll(work, stop);
            writer.Stop();
            RegistrySmoke.VerifyOtherProcess(root.FullName, 0);
            try { writer.Run(() => 2); throw new Exception("write_after_stop"); }
            catch (OperationCanceledException) { }
        }
        finally
        {
            foreach (var file in root.EnumerateFiles()) file.Delete();
            root.Delete();
        }
        Console.WriteLine("CAD writer lifetime smoke passed");
    }
}
