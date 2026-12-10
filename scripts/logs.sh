#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="${LOG_DIR:-$ROOT_DIR/server/logs}"

MODE="query"
STREAM="app"
MIN_LEVEL="INFO"
SCOPE=""
REQ_ID=""
USER_ID=""
KEYWORD=""
TARGET_DATE=""
LIMIT=60

print_help() {
  cat <<'EOF'
用法: ./scripts/logs.sh [选项]

常用示例:
  ./scripts/logs.sh                  查看最近 60 条运行日志
  ./scripts/logs.sh -f               实时跟踪最新日志流 (Ctrl+C 退出)
  ./scripts/logs.sh -e               仅查看警告与错误日志 (WARN / ERROR / FATAL)
  ./scripts/logs.sh --auth           查看注册、登录、验证码与鉴权审计日志
  ./scripts/logs.sh --req <reqId>    按请求 ID 串联追踪单次请求全链路
  ./scripts/logs.sh --user <id>      按用户 ID 检索相关操作日志
  ./scripts/logs.sh --q <关键词>     全文搜索消息或元数据关键词
  ./scripts/logs.sh --date 2026-12-10 查看指定日期归档日志
  ./scripts/logs.sh --files          列出当前日志目录归档文件及占用体积

选项:
  -f, --follow          实时跟踪日志输出
  -e, --error           读取独立错误流 (error-*.ndjson, WARN 及以上)
      --auth            快捷过滤认证相关模块 (AuthAPI,MailService,AuthGuard)
      --level <LEVEL>   最低级别: TRACE | DEBUG | INFO | WARN | ERROR | FATAL
      --scope <SCOPE>   模块过滤 (逗号分隔，如 Powerliber,HTTP,Monitor)
      --req <REQ_ID>    按请求追踪 ID 过滤
      --user <USER_ID>  按用户 ID 过滤
      --q <KEYWORD>     关键词模糊匹配
      --date <DATE>     指定日期 (YYYY-MM-DD)
  -n, --limit <NUM>     返回条数上限 (默认 60)
      --files           查看所有日志文件体积与更新时间
  -h, --help            显示本帮助说明
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -f|--follow)
      MODE="follow"
      shift
      ;;
    -e|--error)
      STREAM="error"
      MIN_LEVEL="WARN"
      shift
      ;;
    --auth)
      SCOPE="AuthAPI,MailService,AuthGuard"
      shift
      ;;
    --level)
      MIN_LEVEL="${2:-INFO}"
      shift 2
      ;;
    --scope)
      SCOPE="${2:-}"
      shift 2
      ;;
    --req)
      REQ_ID="${2:-}"
      shift 2
      ;;
    --user)
      USER_ID="${2:-}"
      shift 2
      ;;
    --q)
      KEYWORD="${2:-}"
      shift 2
      ;;
    --date)
      TARGET_DATE="${2:-}"
      shift 2
      ;;
    -n|--limit)
      LIMIT="${2:-60}"
      shift 2
      ;;
    --files)
      MODE="files"
      shift
      ;;
    -h|--help)
      print_help
      exit 0
      ;;
    *)
      echo "未知参数: $1 (使用 --help 查看帮助)" >&2
      exit 1
      ;;
  esac
done

if [[ "$MODE" == "files" ]]; then
  if [[ ! -d "$LOG_DIR" ]]; then
    echo "日志目录尚未生成: $LOG_DIR"
    exit 0
  fi
  echo "日志目录: $LOG_DIR"
  ls -lh "$LOG_DIR"/*.ndjson 2>/dev/null || echo "(暂无日志文件)"
  exit 0
fi

if [[ "$MODE" == "follow" ]]; then
  LATEST_FILE=""
  if [[ -d "$LOG_DIR" ]]; then
    LATEST_FILE="$(ls -1 "$LOG_DIR"/${STREAM}-*.ndjson 2>/dev/null | sort | tail -n 1 || true)"
  fi
  if [[ -n "$LATEST_FILE" ]]; then
    echo "# 正在实时跟踪 $LATEST_FILE (按 Ctrl+C 退出)..."
    tail -n "$LIMIT" -f "$LATEST_FILE" | LOG_SCOPE="$SCOPE" LOG_MIN_LEVEL="$MIN_LEVEL" LOG_Q="$KEYWORD" LOG_REQ="$REQ_ID" LOG_USER="$USER_ID" node -e '
      const readline = require("readline");
      const isTTY = process.stdout.isTTY;
      const PRI = { TRACE: 0, DEBUG: 1, INFO: 2, WARN: 3, ERROR: 4, FATAL: 5 };
      const minPri = PRI[(process.env.LOG_MIN_LEVEL || "INFO").toUpperCase()] ?? 2;
      const scopes = process.env.LOG_SCOPE ? new Set(process.env.LOG_SCOPE.toLowerCase().split(",").filter(Boolean)) : null;
      const q = (process.env.LOG_Q || "").toLowerCase();
      const reqId = process.env.LOG_REQ || "";
      const uid = process.env.LOG_USER ? Number(process.env.LOG_USER) : null;
      const colorLevel = (lv) => {
        const p = lv.padEnd(5, " ");
        if (!isTTY) return `[${p}]`;
        if (lv === "ERROR" || lv === "FATAL") return `\x1b[31m[${p}]\x1b[0m`;
        if (lv === "WARN") return `\x1b[33m[${p}]\x1b[0m`;
        if (lv === "INFO") return `\x1b[32m[${p}]\x1b[0m`;
        return `\x1b[90m[${p}]\x1b[0m`;
      };
      const rl = readline.createInterface({ input: process.stdin, terminal: false });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        try {
          const e = JSON.parse(line);
          if ((PRI[e.level] ?? 0) < minPri) return;
          if (scopes && !scopes.has(String(e.scope || "").toLowerCase())) return;
          if (reqId && e.reqId !== reqId) return;
          if (uid !== null && e.userId !== uid) return;
          if (q && !line.toLowerCase().includes(q)) return;
          const tags = [];
          if (e.reqId) tags.push(`req=${e.reqId}`);
          if (e.userId !== undefined) tags.push(`uid=${e.userId}`);
          if (e.ip) tags.push(`ip=${e.ip}`);
          const ctx = tags.length ? ` [${tags.join(" ")}]` : "";
          const meta = e.meta && Object.keys(e.meta).length ? " " + JSON.stringify(e.meta) : "";
          console.log(`[${e.ts}] ${colorLevel(e.level)} [${e.scope}]${ctx} ${e.msg}${meta}`);
        } catch {
          console.log(line);
        }
      });
    '
    exit 0
  elif command -v journalctl >/dev/null 2>&1; then
    exec journalctl -u lameichezhu-tool.service -n "$LIMIT" -f
  else
    echo "未找到可跟踪的日志文件: $LOG_DIR" >&2
    exit 1
  fi
fi

LOG_DIR="$LOG_DIR" \
LOG_STREAM="$STREAM" \
LOG_MIN_LEVEL="$MIN_LEVEL" \
LOG_SCOPE="$SCOPE" \
LOG_REQ="$REQ_ID" \
LOG_USER="$USER_ID" \
LOG_Q="$KEYWORD" \
LOG_DATE="$TARGET_DATE" \
LOG_LIMIT="$LIMIT" \
node -e '
const fs = require("fs");
const path = require("path");

const logDir = process.env.LOG_DIR;
const stream = process.env.LOG_STREAM || "app";
const minLevel = (process.env.LOG_MIN_LEVEL || "INFO").toUpperCase();
const PRI = { TRACE: 0, DEBUG: 1, INFO: 2, WARN: 3, ERROR: 4, FATAL: 5 };
const minPri = PRI[minLevel] ?? 2;
const effectiveStream = stream === "error" || minPri >= PRI.WARN ? "error" : "app";
const scopes = process.env.LOG_SCOPE
  ? new Set(process.env.LOG_SCOPE.toLowerCase().split(",").map((s) => s.trim()).filter(Boolean))
  : null;
const reqId = (process.env.LOG_REQ || "").trim();
const userId = process.env.LOG_USER ? Number(process.env.LOG_USER) : null;
const q = (process.env.LOG_Q || "").trim().toLowerCase();
const date = (process.env.LOG_DATE || "").trim();
const limit = Math.max(1, Number(process.env.LOG_LIMIT || 60));
const isTTY = process.stdout.isTTY;

if (!fs.existsSync(logDir)) {
  console.log(`日志目录尚未生成 (${logDir})`);
  process.exit(0);
}

const prefix = date ? `${effectiveStream}-${date}` : `${effectiveStream}-`;
const files = fs
  .readdirSync(logDir)
  .filter((f) => f.startsWith(prefix) && f.endsWith(".ndjson"))
  .sort();

const matched = [];
for (let f = files.length - 1; f >= 0 && matched.length < limit; f--) {
  const content = fs.readFileSync(path.join(logDir, files[f]), "utf8");
  const lines = content.split("\n");
  for (let i = lines.length - 1; i >= 0 && matched.length < limit; i--) {
    const raw = lines[i].trim();
    if (!raw) continue;
    try {
      const e = JSON.parse(raw);
      if ((PRI[e.level] ?? 0) < minPri) continue;
      if (scopes && !scopes.has(String(e.scope || "").toLowerCase())) continue;
      if (reqId && e.reqId !== reqId) continue;
      if (userId !== null && e.userId !== userId) continue;
      if (q && !raw.toLowerCase().includes(q)) continue;
      matched.push(e);
    } catch {}
  }
}

matched.reverse();
const colorLevel = (lv) => {
  const p = String(lv).padEnd(5, " ");
  if (!isTTY) return `[${p}]`;
  if (lv === "ERROR" || lv === "FATAL") return `\x1b[31m[${p}]\x1b[0m`;
  if (lv === "WARN") return `\x1b[33m[${p}]\x1b[0m`;
  if (lv === "INFO") return `\x1b[32m[${p}]\x1b[0m`;
  return `\x1b[90m[${p}]\x1b[0m`;
};

console.log(`# 共匹配 ${matched.length} 条日志 (stream=${effectiveStream}, minLevel=${minLevel})`);
for (const e of matched) {
  const tags = [];
  if (e.reqId) tags.push(`req=${e.reqId}`);
  if (e.userId !== undefined) tags.push(`uid=${e.userId}`);
  if (e.ip) tags.push(`ip=${e.ip}`);
  const ctx = tags.length ? ` [${tags.join(" ")}]` : "";
  const meta = e.meta && Object.keys(e.meta).length ? " " + JSON.stringify(e.meta) : "";
  console.log(`[${e.ts}] ${colorLevel(e.level)} [${e.scope}]${ctx} ${e.msg}${meta}`);
}
'
