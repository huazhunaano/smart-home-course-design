import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import type { AuditLogEntry, Room } from "../types";

type Props = { rooms: Room[]; notify: (text: string, bad?: boolean) => void };

export const ACTION_LABELS: Record<string, string> = {
  "scene.trigger": "执行场景",
  "scene.create": "新建场景",
  "scene.update": "编辑场景",
  "scene.delete": "删除场景",
  "device.command": "控制设备",
  "device.create": "新增设备",
  "device.update": "修改设备",
  "device.delete": "删除设备",
  "device.reconnect": "重连设备",
  "room.create": "新增房间",
  "room.update": "修改房间",
  "room.carve": "扣出房间",
  "room.delete": "删除房间",
  "furniture.create": "新增家具",
  "furniture.update": "移动/修改家具",
  "furniture.delete": "删除家具",
  "furniture_type.create": "新增家具类型",
  "furniture_type.update": "修改家具类型",
  "furniture_type.delete": "删除家具类型",
  "config.update": "修改运行配置",
  "floor.create": "新增楼层",
  "floor.update": "修改楼层",
  "floor.delete": "删除楼层",
  "opening.create": "新增门窗",
  "opening.update": "修改门窗",
  "opening.delete": "删除门窗",
  "template.apply": "应用户型模板",
  "data.import": "导入数据",
};

const RESULT_LABELS: Record<string, string> = {
  ok: "成功",
  error: "失败",
  skipped: "未执行",
};

function actionLabel(action: string) {
  return ACTION_LABELS[action] ?? action;
}

function formatTs(ts: string) {
  const date = new Date(ts);
  return Number.isNaN(date.getTime()) ? ts : date.toLocaleString("zh-CN", { hour12: false });
}

function summarize(entry: AuditLogEntry): string {
  const d = entry.detail ?? {};
  if (entry.action === "device.command") {
    return `${d.capability ?? "能力"} → ${String(d.value)}${d.ok === false ? "（失败）" : ""}`;
  }
  if (entry.action === "scene.trigger") {
    if (Array.isArray(d.devices)) return `${d.devices.length} 台设备，${d.failed ?? 0} 台失败`;
    if (Array.isArray(d.skipped)) return d.reason ?? "条件未满足";
  }
  if (entry.action === "config.update" && Array.isArray(d.changed)) {
    return `修改：${d.changed.join("、")}`;
  }
  if (entry.action.startsWith("scene.") && d.name) return `场景「${d.name}」，${d.actions?.length ?? 0} 项设置`;
  if (entry.action.startsWith("room.") && d.name) return `房间「${d.name}」`;
  if (entry.action.startsWith("floor.") && d.name) return `楼层「${d.name}」`;
  if (entry.action === "opening.create" || entry.action === "opening.update") {
    return `${d.kind === "door" ? "门" : "窗"} · 房间 ${d.roomId}`;
  }
  if (entry.action === "template.apply") return `房间 ${d.rooms ?? 0} · 门窗 ${d.openings ?? 0} · 家具 ${d.furniture ?? 0}`;
  if (entry.action.startsWith("data.import")) return "导入数据快照";
  return entry.targetName ?? entry.targetId ?? "—";
}

export function AuditPage({ rooms, notify }: Props) {
  const [items, setItems] = useState<AuditLogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [action, setAction] = useState("");
  const [actor, setActor] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<AuditLogEntry | null>(null);

  const roomName = useMemo(() => new Map(rooms.map((r) => [r.id, r.name])), [rooms]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await api.auditLogs({
        limit: 120, action: action || undefined, actor: actor.trim() || undefined,
        q: query.trim() || undefined,
      });
      setItems(res.items);
      setTotal(res.total);
    } catch (e: any) {
      setError(String(e?.message || e));
      notify(String(e?.message || e), true);
    } finally {
      setLoading(false);
    }
  }, [action, actor, query, notify]);

  useEffect(() => { void load(); }, [load]);

  const actions = Object.keys(ACTION_LABELS);

  return (
    <div className="page audit-page">
      <header className="page-head">
        <div>
          <span className="eyebrow">管理员</span>
          <h1>审计日志</h1>
          <p>记录每次设备控制、场景执行、房间与配置修改：谁在什么时间做了什么、结果如何。</p>
        </div>
        <div className="page-head-stats">
          <div><b>{total}</b><span>条记录</span></div>
          <div><b>{items.filter((i) => i.result === "error").length}</b><span>条失败</span></div>
        </div>
      </header>

      <div className="audit-toolbar">
        <select value={action} onChange={(e) => setAction(e.target.value)} aria-label="操作类型">
          <option value="">全部操作类型</option>
          {actions.map((key) => <option key={key} value={key}>{actionLabel(key)}</option>)}
        </select>
        <input value={actor} onChange={(e) => setActor(e.target.value)}
          placeholder="操作人（如 root / user）" aria-label="操作人" />
        <input value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索目标设备、场景或内容" aria-label="关键字" />
        <button className="btn" onClick={() => void load()} disabled={loading}>
          {loading ? "读取中…" : "刷新"}
        </button>
      </div>

      {error ? (
        <div className="empty-state"><b>读取审计日志失败</b><span>{error}</span></div>
      ) : loading && items.length === 0 ? (
        <div className="empty-state"><b>正在读取审计日志…</b></div>
      ) : items.length === 0 ? (
        <div className="empty-state"><b>暂无审计记录</b><span>执行场景、控制设备或修改房间后会出现在这里。</span></div>
      ) : (
        <div className="audit-table" role="table" aria-label="审计日志列表">
          <div className="audit-table-head" role="row">
            <span>时间</span><span>操作人</span><span>操作类型</span>
            <span>目标</span><span>变更内容</span><span>结果</span>
          </div>
          {items.map((entry) => (
            <button key={entry.id} className="audit-table-row" role="row"
              onClick={() => setSelected(entry)}>
              <span className="audit-time">{formatTs(entry.ts)}</span>
              <span className="audit-actor-cell">
                <b>{entry.actor}</b>
                <em>{entry.actorRole === "admin" ? "管理员" : "普通用户"}</em>
              </span>
              <span><span className="audit-action-badge">{actionLabel(entry.action)}</span></span>
              <span className="audit-target">
                <b>{entry.targetName ?? entry.targetId ?? "—"}</b>
                {entry.roomId && <em>{roomName.get(entry.roomId) ?? entry.roomId}</em>}
              </span>
              <span className="audit-summary">{summarize(entry)}</span>
              <span className={`audit-result ${entry.result}`}>{RESULT_LABELS[entry.result] ?? entry.result}</span>
            </button>
          ))}
        </div>
      )}

      {selected && (
        <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && setSelected(null)}>
          <div className="modal audit-detail-modal" role="dialog" aria-modal="true" aria-label="审计详情">
            <header className="modal-head">
              <div>
                <h2>{actionLabel(selected.action)}</h2>
                <p>{formatTs(selected.ts)} · {selected.actor}（{selected.actorRole === "admin" ? "管理员" : "普通用户"}）</p>
              </div>
              <button className="icon-btn text" onClick={() => setSelected(null)}>关闭</button>
            </header>
            <div className="modal-body">
              <div className="audit-detail-grid">
                <div><span>目标</span><b>{selected.targetName ?? selected.targetId ?? "—"}</b></div>
                <div><span>目标类型</span><b>{selected.targetType}</b></div>
                <div><span>房间</span><b>{selected.roomId ? (roomName.get(selected.roomId) ?? selected.roomId) : "—"}</b></div>
                <div><span>结果</span><b>{RESULT_LABELS[selected.result] ?? selected.result}</b></div>
              </div>
              {Array.isArray(selected.detail?.devices) && selected.detail.devices.length > 0 && (
                <div className="audit-device-list">
                  <h3>设备状态变化</h3>
                  {selected.detail.devices.map((d: any, index: number) => (
                    <div key={`${d.deviceId}-${index}`} className="audit-device-row">
                      <span>{d.deviceName ?? d.deviceId}</span>
                      <em>{d.capability} → {String(d.value)}</em>
                      <b className={d.ok ? (d.power ? "on" : "") : "bad"}>
                        {d.ok ? (d.power ? "开" : "关") : "失败"}
                      </b>
                    </div>
                  ))}
                </div>
              )}
              <details className="audit-json" open>
                <summary>完整变更内容</summary>
                <pre>{JSON.stringify(selected.detail ?? {}, null, 2)}</pre>
              </details>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
