import type { Device, SceneRun } from "../types";

type Props = {
  sceneName: string;
  run: SceneRun;
  devices: Device[];
  onClose: () => void;
};

function valueText(value: unknown): string {
  if (typeof value === "boolean") return value ? "开" : "关";
  if (value === null || value === undefined) return "-";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function SceneReport({ sceneName, run, devices, onClose }: Props) {
  const nameOf = (id: string) => devices.find((d) => d.id === id)?.name ?? id;

  return (
    <div className="scene-report">
      <div className="scene-report-head">
        <div>
          <b>场景执行明细 · {sceneName}</b>
          <span>
            共 {run.total} 条，成功 {run.total - run.failed} 条，失败 {run.failed} 条
          </span>
        </div>
        <button className="icon-btn text" onClick={onClose}>关闭</button>
      </div>
      <div className="scene-report-list">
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
      </div>
    </div>
  );
}
