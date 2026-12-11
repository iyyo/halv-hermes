namespace CadBridge;

/** Validate user-selected exports independently from private draft storage. */
internal static class ExportPath
{
    internal static void Check(string path)
    {
        if (!Path.IsPathFullyQualified(path) || Path.GetFullPath(path) != path ||
            !Path.GetExtension(path).Equals(".dwg", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("invalid_export_path");
        var parent = Path.GetDirectoryName(path)!;
        for (DirectoryInfo? directory = new(parent); directory != null; directory = directory.Parent)
        {
            if (directory.Parent is not null) CheckName(directory.Name);
            if (!directory.Exists || (directory.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new InvalidDataException("invalid_export_directory");
        }
        CheckName(Path.GetFileName(path));
        try
        {
            if ((File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
                throw new InvalidDataException("linked_export_path");
        }
        catch (FileNotFoundException) { /* The selected destination can be new. */ }
    }

    private static void CheckName(string name)
    {
        if (name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || name.EndsWith(' ') || name.EndsWith('.') || Wire.DeviceName(name.Split('.')[0].TrimEnd(' ')))
            throw new InvalidDataException("invalid_export_path");
    }
}
