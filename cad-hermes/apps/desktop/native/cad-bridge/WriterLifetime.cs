namespace CadBridge;

/** Serialize shutdown with native writes before releasing the private root lease. */
internal sealed class WriterLifetime(IDisposable lease)
{
    private readonly object gate = new();
    private int stopped;
    private IDisposable? ownedLease = lease;

    internal T Run<T>(Func<T> operation)
    {
        lock (gate)
        {
            if (Volatile.Read(ref stopped) != 0) throw new OperationCanceledException("cad_writer_stopped");
            return operation();
        }
    }

    internal void Stop()
    {
        Interlocked.Exchange(ref stopped, 1);
        lock (gate)
        {
            ownedLease?.Dispose();
            ownedLease = null;
        }
    }
}
