/** Windows PowerShell helper for the handle-bound CAD connection. */

export const cadWindowsPipeScript = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;
public static class CadPipePeer {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, IntPtr data, uint size);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [StructLayout(LayoutKind.Sequential)] struct BasicLimits { public long PerProcess, PerJob; public uint Flags; public UIntPtr Min, Max; public uint Active; public UIntPtr Affinity; public uint Priority, Scheduling; }
  [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong A, B, C, D, E, F; }
  [StructLayout(LayoutKind.Sequential)] struct Limits { public BasicLimits Basic; public IoCounters Io; public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob; }
  static IntPtr ownerJob;
  public static System.Diagnostics.Process StartOwned(System.Diagnostics.ProcessStartInfo start, int hostPid) {
    var host = System.Diagnostics.Process.GetProcessById(hostPid);
    var hostHandle = host.Handle;
    if (host.HasExited) { host.Dispose(); throw new InvalidOperationException("cad_host_exited"); }
    var editor = System.Diagnostics.Process.Start(start);
    var handle = editor.Handle;
    ownerJob = CreateJobObject(IntPtr.Zero, null);
    var limits = new Limits(); limits.Basic.Flags = 0x2000;
    var size = Marshal.SizeOf(limits);
    var memory = Marshal.AllocHGlobal(size);
    try {
      Marshal.StructureToPtr(limits, memory, false);
      if (ownerJob == IntPtr.Zero || !SetInformationJobObject(ownerJob, 9, memory, (uint)size) || !AssignProcessToJobObject(ownerJob, handle)) {
        editor.Kill(); editor.WaitForExit(); throw new InvalidOperationException("cad_editor_ownership_failed");
      }
    } finally { Marshal.FreeHGlobal(memory); }
    var watcher = new System.Threading.Thread(() => {
      try {
        host.WaitForExit();
        if (!editor.HasExited) { editor.Kill(); editor.WaitForExit(); }
        Environment.Exit(1);
      } catch (InvalidOperationException) { }
      finally { host.Dispose(); }
    });
    watcher.IsBackground = true;
    watcher.Start();
    return editor;
  }
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out uint pid);
  public static void Relay(Stream input, Stream output, Stream pipe) {
    var write = Task.Run(() => input.CopyTo(pipe));
    var read = Task.Run(() => pipe.CopyTo(output));
    Task.WhenAny(write, read).GetAwaiter().GetResult().GetAwaiter().GetResult();
  }
}
'@
$inputStream = [Console]::OpenStandardInput()
$outputStream = [Console]::OpenStandardOutput()
function Read-Config {
  $line = New-Object IO.MemoryStream
  while (($byte = $inputStream.ReadByte()) -ne 10) {
    if ($byte -lt 0 -or $line.Length -ge 65536) { throw 'cad_helper_config_invalid' }
    $line.WriteByte([byte]$byte)
  }
  ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($line.ToArray()))
}
function Send-Status($status) {
  [Console]::Error.WriteLine((ConvertTo-Json -Compress -InputObject $status))
}
function Get-SignerPin($path) {
  $signature = Get-AuthenticodeSignature -LiteralPath $path
  if ($signature.Status -ne 'Valid' -or !$signature.SignerCertificate) { throw 'cad_publisher_signature_rejected' }
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $hash = [BitConverter]::ToString($sha.ComputeHash($signature.SignerCertificate.RawData)).Replace('-', '') }
  finally { $sha.Dispose() }
  return $hash
}
function Protect-NewRoot($path, $sid) {
  if (!$config.initializeRoot) { return }
  $security = New-Object Security.AccessControl.DirectorySecurity
  $security.SetAccessRuleProtection($true, $false)
  $security.SetOwner($sid)
  $rule = New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
  $null = $security.AddAccessRule($rule)
  [IO.Directory]::SetAccessControl($path, $security)
}
try {
  $config = Read-Config
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  Protect-NewRoot $config.root $sid
  $acl = Get-Acl -LiteralPath $config.root
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid -or !$acl.AreAccessRulesProtected) { throw 'cad_root_acl_rejected' }
  foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference -ne $sid) { throw 'cad_root_acl_rejected' }
  }
  $publisherPin = Get-SignerPin $config.publisherExecutable
  $plugin = [IO.File]::Open($config.plugin, 'Open', 'Read', 'Read')
  if ((Get-SignerPin $config.plugin) -ne $publisherPin) { throw 'cad_plugin_signer_rejected' }
  $build = [Reflection.AssemblyName]::GetAssemblyName($config.plugin).Version.ToString()
  $metadata = [Diagnostics.FileVersionInfo]::GetVersionInfo($config.exe)
  if (!$metadata.ProductName -or !$metadata.FileVersion) { throw 'cad_executable_metadata_missing' }
  if ($metadata.ProductName -notmatch '^AutoCAD' -or $metadata.FileVersion -notmatch '^R25\.1(?:\.|$)') {
    throw 'cad_editor_version_rejected'
  }
  $editorFile = [IO.File]::OpenRead($config.exe)
  try {
    $reader = New-Object IO.BinaryReader($editorFile)
    $editorFile.Position = 60
    $peOffset = $reader.ReadInt32()
    $editorFile.Position = $peOffset
    if ($reader.ReadUInt32() -ne 17744 -or $reader.ReadUInt16() -ne 34404) { throw 'cad_editor_architecture_rejected' }
  } finally { $editorFile.Dispose() }
  Send-Status @{ product = $metadata.ProductName; version = $metadata.FileVersion; pluginBuild = $build }
  $launch = Read-Config
  $start = New-Object Diagnostics.ProcessStartInfo
  $start.FileName = $config.exe
  $start.Arguments = '/nologo /b "' + $launch.scriptPath + '"'
  $start.WorkingDirectory = $config.root
  $start.UseShellExecute = $false
  $start.EnvironmentVariables['CAD_BRIDGE_PIPE'] = $config.pipe
  $start.EnvironmentVariables['CAD_BRIDGE_TOKEN'] = $launch.token
  $start.EnvironmentVariables['CAD_BRIDGE_HOST_PID'] = [string]$PID
  $start.EnvironmentVariables['CAD_BRIDGE_ROOT'] = $config.root
  $editor = [CadPipePeer]::StartOwned($start, $config.hostPid)
  $null = $editor.Handle
  if ($editor.MainModule.FileName -ne $config.exe) { throw 'cad_pipe_peer_rejected' }
  Send-Status @{ pid = $editor.Id }
  $target = Read-Config
  $rights = [IO.Pipes.PipeAccessRights]::ReadWrite -bor [IO.Pipes.PipeAccessRights]::ReadPermissions
  $pipe = New-Object IO.Pipes.NamedPipeClientStream('.', $config.pipe, $rights, [IO.Pipes.PipeOptions]::Asynchronous, [Security.Principal.TokenImpersonationLevel]::Identification, [IO.HandleInheritability]::None)
  $pipe.Connect(30000)
  [uint32]$actual = 0
  if (![CadPipePeer]::GetNamedPipeServerProcessId($pipe.SafePipeHandle, [ref]$actual) -or $actual -ne $editor.Id) { throw 'cad_pipe_peer_rejected' }
  $acl = $pipe.GetAccessControl()
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid) { throw 'cad_pipe_acl_rejected' }
  $currentUserAllowed = $false
  foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -ne 'Allow') { continue }
    if ($rule.IdentityReference -ne $sid) { throw 'cad_pipe_acl_rejected' }
    $currentUserAllowed = $true
  }
  if (!$currentUserAllowed) { throw 'cad_pipe_acl_rejected' }
  if ($editor.MainModule.FileName -ne $config.exe) { throw 'cad_pipe_peer_rejected' }
  $loaded = @($editor.Modules | Where-Object { $_.FileName -eq $config.plugin })
  if ($loaded.Count -ne 1) { throw 'cad_plugin_not_loaded' }
  Send-Status @{ pid = $actual }
  [CadPipePeer]::Relay($inputStream, $outputStream, $pipe)
} catch {
  $code = $_.Exception.Message
  if ($code -notmatch '^cad_[a-z_]+$') { $code = 'cad_windows_helper_failed' }
  Send-Status @{ error = $code }
  exit 1
} finally {
  if ($pipe) { $pipe.Dispose() }
  if ($plugin) { $plugin.Dispose() }
  if ($editor) {
    try { if (!$editor.HasExited) { $editor.Kill(); $editor.WaitForExit() } }
    finally { $editor.Dispose() }
  }
}
`
