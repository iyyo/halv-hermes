[CmdletBinding()]
param(
    [switch] $Build,
    [switch] $Check,
    [string] $GarnetHome = $env:CAD_LOCAL_GARNET_HOME,
    [switch] $ConfigureMySql,
    [string] $Database = 'ry-vue'
)

$ErrorActionPreference = 'Stop'
$frontend = Join-Path $PSScriptRoot 'ruoyi-ui'
$jar = Join-Path $PSScriptRoot 'ruoyi-admin/target/ruoyi-admin.jar'
$nodeDirectory = if ($env:NVM_HOME) { Join-Path $env:NVM_HOME 'v24.22.3' }
$node = if ($nodeDirectory) { Join-Path $nodeDirectory 'node.exe' }
if (!$node -or !(Test-Path -LiteralPath $node -PathType Leaf)) {
    throw 'Node.js 24.22.3 is required. Run: nvm install 24.22.3'
}
$env:Path = "$nodeDirectory;$env:Path"
$java = (Get-Command java.exe).Source
$vite = Join-Path $frontend 'node_modules/vite/bin/vite.js'
$needsBuild = $Build -or !(Test-Path -LiteralPath $jar -PathType Leaf)
if ($needsBuild) { $maven = (Get-Command mvn.cmd).Source }
$databasePort = 3306
$databaseCredential = Join-Path $env:LOCALAPPDATA 'HALV-CAD/admin-mysql-3306.credential.xml'
if ($Database -notmatch '^[A-Za-z0-9_-]+$') { throw 'Invalid MySQL database name.' }
if ($ConfigureMySql -or (!$Check -and !(Test-Path -LiteralPath $databaseCredential -PathType Leaf))) {
    $servicePath = (Get-CimInstance Win32_Service -Filter "Name='MySQL90'").PathName
    if ($servicePath -notmatch '^"([^"]+)"') { throw 'Could not locate the MySQL90 client.' }
    $mysqlClient = Join-Path (Split-Path -Parent $Matches[1]) 'mysql.exe'
    $credential = Get-Credential -UserName 'root' -Message "MySQL 127.0.0.1:3306 / $Database"
    if (!$credential) { throw 'MySQL credentials are required.' }
    $previousPassword = $env:MYSQL_PWD
    try {
        $env:MYSQL_PWD = $credential.GetNetworkCredential().Password
        & $mysqlClient --no-defaults --host=127.0.0.1 --port=3306 "--user=$($credential.UserName)" "--database=$Database" --execute 'SELECT 1 FROM sys_user LIMIT 1'
        if ($LASTEXITCODE) { throw 'MySQL credentials or database could not be verified.' }
    } finally {
        $env:MYSQL_PWD = $previousPassword
    }
    New-Item -ItemType Directory -Path (Split-Path -Parent $databaseCredential) -Force | Out-Null
    [pscustomobject]@{ Database = $Database; Credential = $credential } | Export-Clixml -LiteralPath $databaseCredential
    if ($ConfigureMySql) { exit 0 }
}
if (Test-Path -LiteralPath $databaseCredential -PathType Leaf) {
    $config = Import-Clixml -LiteralPath $databaseCredential
    $credential = $config.Credential
    $env:SPRING_DATASOURCE_DRUID_MASTER_URL = "jdbc:mysql://127.0.0.1:3306/$($config.Database)?serverTimezone=Asia/Shanghai"
    $env:SPRING_DATASOURCE_DRUID_MASTER_USERNAME = $credential.UserName
    $env:SPRING_DATASOURCE_DRUID_MASTER_PASSWORD = $credential.GetNetworkCredential().Password
}
$redisPort = if ($env:SPRING_DATA_REDIS_PORT) { [int]$env:SPRING_DATA_REDIS_PORT } else { 6379 }
$qiniuCredential = Join-Path $env:LOCALAPPDATA 'HALV-CAD/qiniu-attachments.dpapi'
if (Test-Path -LiteralPath $qiniuCredential -PathType Leaf) {
    Add-Type -AssemblyName System.Security
    $qiniuBytes = [Security.Cryptography.ProtectedData]::Unprotect(
        [IO.File]::ReadAllBytes($qiniuCredential), $null,
        [Security.Cryptography.DataProtectionScope]::CurrentUser)
    try {
        $qiniu = [Text.Encoding]::UTF8.GetString($qiniuBytes) | ConvertFrom-Json
        if (!$qiniu.bucket -or !$qiniu.accessKey -or !$qiniu.secretKey) {
            throw 'The encrypted Qiniu attachment configuration is incomplete.'
        }
        $env:CAD_DESKTOP_ATTACHMENTS_QINIU_BUCKET = $qiniu.bucket
        $env:CAD_DESKTOP_ATTACHMENTS_QINIU_ACCESSKEY = $qiniu.accessKey
        $env:CAD_DESKTOP_ATTACHMENTS_QINIU_SECRETKEY = $qiniu.secretKey
    } finally {
        [Array]::Clear($qiniuBytes, 0, $qiniuBytes.Length)
        $qiniu = $null
    }
}
function Test-LocalPort([int] $Port) {
    $client = [Net.Sockets.TcpClient]::new()
    try {
        $task = $client.ConnectAsync('127.0.0.1', $Port)
        return $task.Wait(500) -and $client.Connected
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

$missing = @()
if (!(Test-LocalPort $databasePort)) {
    $missing += "MySQL ($databasePort)"
}
$needsRedis = !(Test-LocalPort $redisPort)
if ($needsRedis) {
    if (!$GarnetHome) {
        $GarnetHome = Join-Path $env:TEMP 'cad-hermes-garnet-2dc28791db714416b74a0fde52aa49be'
    }
    $garnet = Join-Path $GarnetHome 'net10.0/GarnetServer.exe'
    $dotnet = Join-Path $GarnetHome 'runtime'
    if (!(Test-Path -LiteralPath $garnet -PathType Leaf) -or !(Test-Path -LiteralPath (Join-Path $dotnet 'dotnet.exe') -PathType Leaf)) {
        $missing += "Redis ($redisPort); configure CAD_LOCAL_GARNET_HOME or start Redis"
    }
}
if ($missing.Count) { throw "Start the local dependencies first: $($missing -join ', ')." }
if ($Check) {
    Write-Host 'Local prerequisites are available.'
    exit 0
}

foreach ($port in 8080, 5173) {
    if (Test-LocalPort $port) { throw "Port $port is already in use. Existing services were left running." }
}

if (!(Test-Path -LiteralPath $vite -PathType Leaf)) {
    Push-Location $frontend
    try {
        & (Join-Path $nodeDirectory 'npm.cmd') ci
        if ($LASTEXITCODE) { throw "npm ci failed ($LASTEXITCODE)." }
    } finally { Pop-Location }
}
if ($needsBuild) {
    Push-Location $PSScriptRoot
    try {
        & $maven -pl ruoyi-admin -am package
        if ($LASTEXITCODE) { throw "Maven build failed ($LASTEXITCODE)." }
    } finally { Pop-Location }
}

$logs = Join-Path $env:LOCALAPPDATA ('HALV-CAD/admin-logs/' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $logs -Force | Out-Null
$env:CAD_HERMES_ADMIN_API_URL = 'http://127.0.0.1:8080'
function Wait-LocalService($Process, [string] $Url) {
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    do {
        if ($Process.HasExited) { throw "Service exited ($($Process.ExitCode)). Logs: $logs" }
        try {
            $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
            if ($response.StatusCode -eq 200) { return }
        } catch {
            Start-Sleep -Milliseconds 500
        }
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Service did not become ready: $Url. Logs: $logs"
}

$processes = @()
try {
    Write-Host "Logs: $logs"
    if ($needsRedis) {
        $env:DOTNET_ROOT = $dotnet
        $redis = Start-Process -FilePath $garnet -ArgumentList @('--bind', '127.0.0.1', '--port', $redisPort) `
            -WorkingDirectory $logs -WindowStyle Hidden -PassThru `
            -RedirectStandardOutput (Join-Path $logs 'redis.log') -RedirectStandardError (Join-Path $logs 'redis-error.log')
        $processes += $redis
        for ($attempt = 0; $attempt -lt 40 -and !$redis.HasExited -and !(Test-LocalPort $redisPort); $attempt++) {
            Start-Sleep -Milliseconds 250
        }
        if ($redis.HasExited -or !(Test-LocalPort $redisPort)) { throw "Local Redis failed to start. Logs: $logs" }
    }
    $backend = Start-Process -FilePath $java -ArgumentList @('-jar', ('"{0}"' -f $jar), '--server.address=127.0.0.1', '--server.port=8080') `
        -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $logs 'backend.log') -RedirectStandardError (Join-Path $logs 'backend-error.log')
    $processes += $backend
    Wait-LocalService $backend 'http://127.0.0.1:8080/'
    $web = Start-Process -FilePath $node -ArgumentList @('node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5173', '--strictPort') `
        -WorkingDirectory $frontend -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $logs 'frontend.log') -RedirectStandardError (Join-Path $logs 'frontend-error.log')
    $processes += $web
    Wait-LocalService $web 'http://127.0.0.1:5173/dev-api/captchaImage'
    Write-Host 'Frontend: http://127.0.0.1:5173/'
    Write-Host 'Backend:  http://127.0.0.1:8080/'
    Write-Host 'Press Ctrl+C to stop.'
    while (@($processes | Where-Object HasExited).Count -eq 0) { Start-Sleep -Seconds 1 }
    throw "A service exited. Logs: $logs"
} finally {
    foreach ($process in $processes) {
        if (!$process.HasExited) { Stop-Process -InputObject $process -ErrorAction SilentlyContinue }
    }
}
