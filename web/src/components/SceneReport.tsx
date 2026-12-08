import type { Device, SceneRun } from "../types";

type Props = {
  sceneName: string;
  run: SceneRun;
  devices: Device[];
  onClose: () => void;
};

const SEASON_CN: Record<string, string> = {
  summer: "夏季",
  winter: "冬季",
  mild: "过渡季",
};

function valueText(value: unknown): string {
  if (typeof value === "boolean") return value ? "开" : "关";
  if (value === null || value === undefined) return "-";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function SceneReport({ sceneName, run, devices, onClose }: Props) {
  const nameOf = (id: string) => devices.find((d) => d.id === id)?.name ?? id;
  const decision = run.decision;
  const skipped = run.skipped ?? [];

  return (
    <div className="scene-report">
      <div className="scene-report-head">
        <div>
          <b>场景执行明细 · {sceneName}</b>
          <span>
            计划 {run.planned ?? run.total} 条，执行 {run.total} 条，失败 {run.failed} 条
            {skipped.length ? `，跳过 ${skipped.length} 条` : ""}
          </span>
        </div>
        <button className="icon-btn text" onClick={onClose}>关闭</button>
      </div>

      {decision && (
        <div className={decision.allowed ? "scene-decision" : "scene-decision blocked"}>
          <b>{decision.allowed ? "执行依据" : "条件未满足，已跳过"}</b>
          <span>{decision.reason}</span>
          <em>
            {SEASON_CN[decision.season] ?? decision.season}
            {" · "}室内 {decision.indoor.toFixed(1)}℃
            {" · "}室外 {decision.outdoor.toFixed(1)}℃{decision.outdoorEstimated ? "（估算）" : ""}
            {" · "}湿度 {decision.humidity.toFixed(0)}%
            {decision.targetTemp !== null ? ` · 目标 ${decision.targetTemp}℃` : ""}
            {decision.hysteresis !== null ? ` · 滞回 ${decision.hysteresis}℃` : ""}
          </em>
        </div>
      )}

      <div className="scene-report-list">
        {skipped.map((item, i) => (
          <div key={`skip-${item.deviceId}-${i}`} className="scene-report-row skipped">
            <span className="sr-index">跳</span>
            <b>{nameOf(item.deviceId)}</b>
            <span>{item.capability}</span>
            <span>已跳过：{item.reason}</span>
            <span>—</span>
            <span className="sr-rid">未下发</span>
          </div>
        ))}
        {run.results.map((r, i) => (
          <div key={`${r.deviceId}-${i}`} className={r.ok ? "scene-report-row" : "scene-report-row bad"}>
            <span className="sr-index">{i + 1}</span>
            <b>{nameOf(r.deviceId)}</b>
            <span>{r.capability ?? "-"} → {valueText(r.value)}</span>
            <span>{r.ok ? "成功" : `失败：${r.error ?? "未知"}`}</span>
            <span>{r.latencyMs} ms · {r.attempts} 次</span>
            <span className="sr-rid">{r.requestId.slice(0, 8)}</span>
          </div>
        ))}
        {!skipped.length && !run.results.length && (
          <p className="hint">该场景没有可执行动作。</p>
        )}
      </div>
    </div>
  );
}
