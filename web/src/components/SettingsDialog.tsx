import { useEffect, useState } from "react";
import { api } from "../api";
import type { AppConfig, Device } from "../types";

type Props = {
  devices: Device[];
  onClose: () => void;
  notify: (text: string, bad?: boolean) => void;
  onConfigChanged: () => Promise<void>;
  onOpenAudit?: () => void;
};

const CLIMATE_FIELDS: { key: string; label: string; step?: number }[] = [
  { key: "summerHotOutdoor", label: "夏季高温阈值（室外℃）" },
  { key: "summerHotTarget", label: "夏季高温目标℃" },
  { key: "summerEcoTarget", label: "夏季上限目标℃" },
  { key: "summerHumidTarget", label: "夏季除湿目标℃" },
  { key: "humidThreshold", label: "除湿湿度阈值%" },
  { key: "winterColdOutdoor", label: "冬季低温阈值（室外℃）" },
  { key: "winterColdTarget", label: "冬季低温目标℃" },
  { key: "winterEcoTarget", label: "冬季上限目标℃" },
  { key: "mildTarget", label: "过渡季目标℃" },
  { key: "hysteresis", label: "滞回带宽℃", step: 0.1 },
  { key: "sampleSeconds", label: "采样周期（秒）", step: 5 },
];

export function SettingsDialog({ onClose, notify, onConfigChanged, onOpenAudit }: Props) {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [climate, setClimate] = useState<Record<string, number>>({});
  const [audit, setAudit] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    const [{ config: next }, rows] = await Promise.all([api.config(), api.configAudit(8)]);
    setConfig(next);
    setClimate(next.climate);
    setAudit(rows);
  };

  useEffect(() => {
    refresh().catch((e) => notify(String(e?.message || e), true));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const saveClimate = async () => {
    setBusy(true);
    try {
      await api.updateConfig({ climate });
      await refresh();
      await onConfigChanged();
      notify("温控配置已保存并立即生效");
    } catch (e: any) {
      notify(String(e?.message || e), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="运行配置">
        <header className="modal-head">
          <div>
            <h2>运行配置</h2>
            <p>温控阈值、滞回与自定义场景；保存后立即生效并写入审计日志</p>
          </div>
          <button className="icon-btn text" onClick={onClose}>关闭</button>
        </header>

        <div className="modal-body">
          <h3 className="settings-title">温控参数</h3>
          <div className="settings-grid">
            {CLIMATE_FIELDS.map((field) => (
              <label key={field.key}>
                {field.label}
                <input type="number" step={field.step ?? 1} value={climate[field.key] ?? ""}
                  onChange={(e) => setClimate({ ...climate, [field.key]: Number(e.target.value) })} />
              </label>
            ))}
          </div>
          <button className="btn" disabled={busy} onClick={saveClimate}>保存温控参数</button>

          <div className="settings-note">
            <div>
              <b>自定义场景</b>
              <span>已改为分步向导：在“场景”页面选择房间与设备，按设备类型自然设置。</span>
            </div>
          </div>

          <div className="settings-title-row">
            <h3 className="settings-title">最近配置审计</h3>
            {onOpenAudit && (
              <button className="icon-btn text" onClick={onOpenAudit}>查看全部</button>
            )}
          </div>
          <div className="settings-list">
            {audit.length === 0 ? <p className="hint">暂无配置修改</p> : audit.map((row) => (
              <div key={row.id} className="settings-row">
                <b>{row.key}</b>
                <span>{new Date(row.ts).toLocaleString()} · {row.actor}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
