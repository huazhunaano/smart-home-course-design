import { useEffect, useMemo, useState } from "react";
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

function parseValue(raw: string): unknown {
  const text = raw.trim();
  if (text === "true") return true;
  if (text === "false") return false;
  if (text !== "" && !Number.isNaN(Number(text))) return Number(text);
  return text;
}

export function SettingsDialog({ devices, onClose, notify, onConfigChanged, onOpenAudit }: Props) {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [climate, setClimate] = useState<Record<string, number>>({});
  const [audit, setAudit] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);

  const [sceneId, setSceneId] = useState("custom_demo");
  const [sceneName, setSceneName] = useState("自定义场景");
  const [deviceId, setDeviceId] = useState(devices[0]?.id ?? "");
  const [capability, setCapability] = useState(devices[0]?.capabilities[0] ?? "power");
  const [value, setValue] = useState("true");

  const selected = useMemo(() => devices.find((d) => d.id === deviceId), [devices, deviceId]);

  const refresh = async () => {
    const [{ config: next }, rows] = await Promise.all([api.config(), api.configAudit(8)]);
    setConfig(next);
    setClimate(next.climate);
    setAudit(rows);
  };

  useEffect(() => {
    refresh().catch((e) => notify(String(e?.message || e), true));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (selected && !selected.capabilities.includes(capability)) {
      setCapability(selected.capabilities[0] ?? "power");
    }
  }, [selected, capability]);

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

  const addScene = async () => {
    if (!config) return;
    if (!selected || !selected.capabilities.includes(capability)) {
      notify("请选择设备与能力", true);
      return;
    }
    const item = {
      name: sceneName.trim(),
      actions: [{ deviceId, capability, value: parseValue(value) }],
      conditions: { presence: "any" },
      enabled: true,
    };
    setBusy(true);
    try {
      await api.updateConfig({
        customScenes: { ...config.customScenes, [sceneId.trim()]: item },
      });
      await refresh();
      await onConfigChanged();
      notify(`已新增自定义场景「${item.name}」`);
    } catch (e: any) {
      notify(String(e?.message || e), true);
    } finally {
      setBusy(false);
    }
  };

  const customScenes = Object.entries(config?.customScenes ?? {});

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

          <h3 className="settings-title">自定义场景</h3>
          <div className="settings-grid">
            <label>场景 ID<input value={sceneId} onChange={(e) => setSceneId(e.target.value)} /></label>
            <label>场景名称<input value={sceneName} onChange={(e) => setSceneName(e.target.value)} /></label>
            <label>设备
              <select value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
                {devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </label>
            <label>能力
              <select value={capability} onChange={(e) => setCapability(e.target.value)}>
                {(selected?.capabilities ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <label>值<input value={value} onChange={(e) => setValue(e.target.value)}
              placeholder="true / false / 数字 / 文本" /></label>
          </div>
          <button className="btn" disabled={busy} onClick={addScene}>新增或更新场景</button>

          {customScenes.length > 0 && (
            <div className="settings-list">
              {customScenes.map(([id, item]: [string, any]) => (
                <div key={id} className="settings-row">
                  <b>{item?.name ?? id}</b>
                  <span>{id} · {item?.actions?.length ?? 0} 条动作</span>
                </div>
              ))}
            </div>
          )}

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
