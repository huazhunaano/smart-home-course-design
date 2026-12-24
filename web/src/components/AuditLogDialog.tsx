import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import type { ConfigAuditEntry } from "../types";

type Props = { onClose: () => void };

type Change = { path: string; before: unknown; after: unknown };

const KEY_LABELS: Record<string, string> = {
  climate: "温控参数",
  sceneConditions: "场景条件",
  customScenes: "自定义场景",
  logs: "日志策略",
};

const FIELD_LABELS: Record<string, string> = {
  summerHotOutdoor: "夏季高温阈值",
  summerHotTarget: "夏季高温目标",
  summerEcoTarget: "夏季上限目标",
  summerHumidTarget: "夏季除湿目标",
  humidThreshold: "除湿湿度阈值",
  winterColdOutdoor: "冬季低温阈值",
  winterColdTarget: "冬季低温目标",
  winterEcoTarget: "冬季上限目标",
  mildTarget: "过渡季目标",
  hysteresis: "滞回带宽",
  sampleSeconds: "采样周期",
  retentionDays: "日志保留天数",
  maxRows: "日志最大行数",
};

function keyLabel(key: string) {
  return KEY_LABELS[key] ?? key;
}

function actorLabel(actor: string) {
  return actor === "owner" ? "管理员" : actor;
}

function fieldLabel(path: string) {
  const leaf = path.split(".").filter(Boolean).pop() ?? path;
  return FIELD_LABELS[leaf] ?? path;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectChanges(before: unknown, after: unknown, path = "", out: Change[] = []): Change[] {
  if (before === after) return out;
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
      const childPath = path ? `${path}.${key}` : key;
      if (!(key in before)) out.push({ path: childPath, before: undefined, after: after[key] });
      else if (!(key in after)) out.push({ path: childPath, before: before[key], after: undefined });
      else collectChanges(before[key], after[key], childPath, out);
    }
    return out;
  }
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    out.push({ path: path || "配置内容", before, after });
  }
  return out;
}

function shortValue(value: unknown): string {
  if (value === undefined || value === null) return "未设置";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    const text = JSON.stringify(value);
    return text.length > 160 ? `${text.slice(0, 157)}…` : text;
  } catch {
    return String(value);
  }
}

function prettyValue(value: unknown): string {
  if (value === undefined || value === null) return "未设置";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function formatTs(ts: string): string {
  const date = new Date(ts);
  return Number.isNaN(date.getTime()) ? ts : date.toLocaleString("zh-CN", { hour12: false });
}

function searchText(row: ConfigAuditEntry): string {
  return [row.key, keyLabel(row.key), row.actor, actorLabel(row.actor), row.ts,
    JSON.stringify(row.oldValue ?? null), JSON.stringify(row.newValue ?? null)]
    .join(" ").toLowerCase();
}

export function AuditLogDialog({ onClose }: Props) {
  const [rows, setRows] = useState<ConfigAuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [keyFilter, setKeyFilter] = useState("all");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setRows(await api.configAudit(200));
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const keys = useMemo(() => Array.from(new Set(rows.map((row) => row.key))), [rows]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (keyFilter !== "all" && row.key !== keyFilter) return false;
      return !q || searchText(row).includes(q);
    });
  }, [rows, query, keyFilter]);

  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal audit-modal" role="dialog" aria-modal="true" aria-label="审计日志">
        <header className="modal-head">
          <div>
            <h2>审计日志</h2>
            <p>运行配置的每次修改都会写入审计表：操作者、时间与旧值 → 新值</p>
          </div>
          <button className="icon-btn text" onClick={onClose}>关闭</button>
        </header>

        <div className="modal-body">
          <div className="audit-toolbar">
            <input value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索操作者、配置项或值" aria-label="搜索审计日志" />
            <select value={keyFilter} onChange={(e) => setKeyFilter(e.target.value)} aria-label="按配置项筛选">
              <option value="all">全部配置项</option>
              {keys.map((key) => <option key={key} value={key}>{keyLabel(key)}</option>)}
            </select>
            <button className="btn small" onClick={() => void load()} disabled={loading}>
              {loading ? "刷新中…" : "刷新"}
            </button>
            <span className="audit-count">共 {filtered.length} / {rows.length} 条</span>
          </div>

          {loading && rows.length === 0 ? (
            <p className="audit-empty">正在读取审计日志…</p>
          ) : error ? (
            <div className="audit-empty">
              <p>读取失败：{error}</p>
              <button className="btn small" onClick={() => void load()}>重试</button>
            </div>
          ) : filtered.length === 0 ? (
            <p className="audit-empty">{rows.length === 0 ? "暂无审计记录" : "没有匹配的审计记录"}</p>
          ) : (
            <div className="audit-list">
              {filtered.map((row) => {
                const changes = collectChanges(row.oldValue, row.newValue);
                return (
                  <article key={row.id} className="audit-row">
                    <div className="audit-row-head">
                      <b className="audit-key">{keyLabel(row.key)}</b>
                      <code className="audit-key-code">{row.key}</code>
                      <span className="audit-time">{formatTs(row.ts)}</span>
                      <span className="audit-actor" title={row.actor}>{actorLabel(row.actor)}</span>
                    </div>
                    {changes.length > 0 ? (
                      <div className="audit-changes">
                        {changes.slice(0, 6).map((change, index) => (
                          <div key={`${row.id}-${index}`} className="audit-change">
                            <b>{fieldLabel(change.path)}</b>
                            <span className="audit-old">{shortValue(change.before)}</span>
                            <span className="audit-arrow">→</span>
                            <span className="audit-new">{shortValue(change.after)}</span>
                          </div>
                        ))}
                        {changes.length > 6 && (
                          <span className="audit-more">另有 {changes.length - 6} 项变更，展开查看完整内容</span>
                        )}
                      </div>
                    ) : (
                      <p className="audit-more">记录内容无差异</p>
                    )}
                    <details className="audit-detail">
                      <summary>查看旧值 / 新值</summary>
                      <div className="audit-json-grid">
                        <div>
                          <span className="audit-json-label">旧值</span>
                          <pre>{prettyValue(row.oldValue)}</pre>
                        </div>
                        <div>
                          <span className="audit-json-label">新值</span>
                          <pre>{prettyValue(row.newValue)}</pre>
                        </div>
                      </div>
                    </details>
                  </article>
                );
              })}
            </div>
          )}
          <p className="audit-footer">数据来源：config_audit 表 · 最多显示最近 200 条记录</p>
        </div>
      </div>
    </div>
  );
}
