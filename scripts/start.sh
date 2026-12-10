#!/usr/bin/env bash
# 一键启动：安装依赖 -> 构建前端 -> 启动 uvicorn
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SERVER="$ROOT/server"
WEB="$ROOT/web"
PORT="${PORT:-8000}"

echo "==> 检查运行环境"
PYTHON="$(command -v python3 || command -v python || true)"
NODE="$(command -v node || true)"
NPM="$(command -v npm || true)"
if [ -z "$PYTHON" ]; then echo "未找到 Python，请先安装 Python 3.11+"; exit 1; fi
if [ -z "$NODE" ] || [ -z "$NPM" ]; then echo "未找到 Node.js/npm，请先安装 Node.js 20+"; exit 1; fi
echo "Python: $("$PYTHON" --version)"
echo "Node:   $(node --version)"

if [ -f "$ROOT/.env" ]; then
  echo "==> 读取 .env"
  set -a
  # shellcheck disable=SC1091
  . "$ROOT/.env"
  set +a
fi

if [ -z "${SMART_HOME_PASSWORD:-}" ] && [ -z "${SMART_HOME_PASSWORD_HASH:-}" ]; then
  mkdir -p "$ROOT/.local"
  SMART_HOME_PASSWORD="$($PYTHON -c 'import secrets; print(secrets.token_urlsafe(9))')"
  export SMART_HOME_PASSWORD
  printf '%s' "$SMART_HOME_PASSWORD" > "$ROOT/.local/admin_password.txt"
  echo "已生成本机演示口令，保存在 .local/admin_password.txt"
fi
if [ -z "${SMART_HOME_SECRET:-}" ]; then
  SMART_HOME_SECRET="$($PYTHON -c 'import secrets; print(secrets.token_hex(32))')"
  export SMART_HOME_SECRET
fi
export SMART_HOME_AUTH="${SMART_HOME_AUTH:-on}"
export SMART_HOME_SAMPLER="${SMART_HOME_SAMPLER:-on}"

if "$PYTHON" - "$PORT" <<'PY'
import socket, sys
s = socket.socket()
try:
    s.bind(("127.0.0.1", int(sys.argv[1])))
except OSError:
    sys.exit(1)
finally:
    s.close()
PY
then
  :
else
  echo "端口 $PORT 已被占用，请先停止占用进程或改用 PORT=8001 bash scripts/start.sh"
  exit 1
fi

echo "==> 安装后端依赖"
"$PYTHON" -m pip install -q -r "$SERVER/requirements.txt"

echo "==> 安装前端依赖（首次较慢）"
if [ ! -d "$WEB/node_modules" ]; then
  npm install --prefix "$WEB" --no-audit --no-fund
else
  echo "node_modules 已存在，跳过 npm install"
fi

echo "==> 构建前端"
npm run build --prefix "$WEB"

echo "==> 启动后端 http://127.0.0.1:$PORT"
cd "$SERVER"
exec "$PYTHON" -m uvicorn app.main:app --host 127.0.0.1 --port "$PORT"
