import { useEffect, useMemo } from "react";
import type { Device, SceneRun } from "../types";

type Props = {
  sceneName: string;
  run: SceneRun;
  devices: Device[];
  onDone: () => void;
};

function isOn(device: Device | undefined, state: Record<string, any>): boolean {
  if (typeof state.power === "boolean") return state.power;
  if (device?.type === "curtain") return Number(state.position ?? 0) > 0;
  if (device?.type === "lock") return state.lockState === "unlocked";
  return false;
}

/** 一键操作后的轻量反馈：只展示设备开关状态，短暂闪现后自动消失。 */
export function QuickActionOverlay({ sceneName, run, devices, onDone }: Props) {
  const rows = useMemo(() => {
    const map = new Map(devices.map((d) => [d.id, d]));
    const merged = new Map<string, { id: string; name: string; ok: boolean; on: boolean }>();
    for (const result of run.results ?? []) {
      const device = map.get(result.deviceId);
      const state = (result.state ?? device?.state ?? {}) as Record<string, any>;
      const prev = merged.get(result.deviceId);
      merged.set(result.deviceId, {
        id: result.deviceId,
        name: device?.name ?? result.deviceId,
        ok: result.ok,
        on: result.ok ? isOn(device, state) : false,
      });
      if (prev && !prev.ok) merged.set(result.deviceId, prev);
    }
    return Array.from(merged.values());
  }, [run.results, devices]);

  useEffect(() => {
    const timer = window.setTimeout(onDone, 1900);
    return () => window.clearTimeout(timer);
  }, [onDone]);

  return (
    <div className="quick-overlay" role="status" aria-live="polite" onClick={onDone}>
      <div className="quick-overlay-card">
        <div className="quick-overlay-head">
          <b>{sceneName}</b>
          <span>
            {run.failed > 0 ? `${run.failed} 台未成功` : rows.length === 0 ? "未执行" : `${rows.length} 台设备`}
          </span>
        </div>
        {rows.length === 0 ? (
          <p className="quick-overlay-empty">
            {run.skipped?.length ? "当前场景条件未满足" : "没有需要执行的设备"}
          </p>
        ) : (
          <div className="quick-overlay-grid">
            {rows.map((row) => (
              <div key={row.id} className="quick-device">
                <span className="quick-device-name">{row.name}</span>
                <span className={row.ok ? (row.on ? "quick-state on" : "quick-state") : "quick-state bad"}>
                  {row.ok ? (row.on ? "开" : "关") : "失败"}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
