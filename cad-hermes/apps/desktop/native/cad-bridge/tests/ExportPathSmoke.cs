using CadBridge;

internal static class ExportPathSmoke
{
    internal static void Run()
    {
        var root = Directory.CreateTempSubdirectory("cad-export-smoke-");
        try
        {
            var draft = Directory.CreateDirectory(Path.Combine(root.FullName, "private"));
            var output = Directory.CreateDirectory(Path.Combine(root.FullName, "中文导出"));
            ExportPath.Check(Path.Combine(output.FullName, "成品.dwg"));
            ExportPath.Check(Path.Combine(draft.FullName, "用户成品.dwg"));
            Reject(Path.Combine(output.FullName, "CON.dwg"));
            Reject(Path.Combine(output.FullName, "bad.dwg "));
            Reject(Path.Combine(root.FullName, "missing", "result.dwg"));
            Console.WriteLine("CAD export path smoke passed");
            void Reject(string path)
            {
                try { ExportPath.Check(path); }
                catch (InvalidDataException) { return; }
                throw new Exception("expected_export_rejection");
            }
        }
        finally { root.Delete(true); }
    }
}
