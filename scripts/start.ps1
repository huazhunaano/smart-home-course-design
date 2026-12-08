# 一键启动：安装依赖 -> 构建前端 -> 启动 uvicorn
# 用法：powershell -ExecutionPolicy Bypass -File scripts\start.ps1
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Server = Join-Path $Root "server"
$Web = Join-Path $Root "web"

Write-Host "==> 检查运行环境"
$python = Get-Command python -ErrorAction SilentlyContinue
if (-not $python) { $python = Get-Command py -ErrorAction SilentlyContinue }
if (-not $python) { throw "未找到 Python，请先安装 Python 3.11+ 并加入 PATH" }
$node = Get-Command node -ErrorAction SilentlyContinue
$npm = Get-Command npm -ErrorAction SilentlyContinue
if (-not $node -or -not $npm) { throw "未找到 Node.js/npm，请先安装 Node.js 20+ 并加入 PATH" }
Write-Host ("Python: " + (& $python.Source --version))
Write-Host ("Node:   " + (& node --version))

Write-Host "==> 读取 .env（可选）"
$envFile = Join-Path $Root ".env"
if (Test-Path $envFile) {
    Get-Content $envFile | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
            $parts = $line.Split("=", 2)
            [Environment]::SetEnvironmentVariable($parts[0].Trim(), $parts[1].Trim(), "Process")
        }
    }
}

if (-not $env:SMART_HOME_PASSWORD -and -not $env:SMART_HOME_PASSWORD_HASH) {
    $local = Join-Path $Root ".local"
    if (-not (Test-Path $local)) { New-Item -ItemType Directory -Path $local | Out-Null }
    $password = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 12 | ForEach-Object { [char]$_ })
    $env:SMART_HOME_PASSWORD = $password
    Set-Content -Path (Join-Path $local "admin_password.txt") -Value $password -Encoding utf8
    Write-Host "已生成本机演示口令，保存在 .local\admin_password.txt" -ForegroundColor Yellow
}
if (-not $env:SMART_HOME_SECRET) {
    $env:SMART_HOME_SECRET = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
}
if (-not $env:SMART_HOME_AUTH) { $env:SMART_HOME_AUTH = "on" }
if (-not $env:SMART_HOME_SAMPLER) { $env:SMART_HOME_SAMPLER = "on" }

$listener = Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue
if ($listener) {
    throw "端口 8000 已被占用，请先停止占用进程或改用：python -m uvicorn app.main:app --port 8001"
}

Write-Host "==> 安装后端依赖"
Push-Location $Server
try {
    & $python.Source -m pip install -q -r requirements.txt
} finally {
    Pop-Location
}

Write-Host "==> 安装前端依赖（首次较慢）"
if (-not (Test-Path (Join-Path $Web "node_modules"))) {
    & npm install --prefix $Web --no-audit --no-fund
} else {
    Write-Host "node_modules 已存在，跳过 npm install"
}

Write-Host "==> 构建前端"
& npm run build --prefix $Web

Write-Host "==> 启动后端 http://127.0.0.1:8000"
Push-Location $Server
try {
    & $python.Source -m uvicorn app.main:app --host 127.0.0.1 --port 8000
} finally {
    Pop-Location
}
