import { useEffect, useState } from "react";
import { api } from "../api";
import { confirmAction } from "./ConfirmDialog";
import type { AppConfig, AutomationConfig, AutomationDecision, Device, WeatherConfig } from "../types";

type Props = {
  devices: Device[];
  onClose: () => void;
  notify: (text: string, bad?: boolean) => void;
  onConfigChanged: () => Promise<void>;
  onDemoSwitched?: () => Promise<void>;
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

const AUTO_BOOLS: { key: keyof AutomationConfig; label: string }[] = [
  { key: "enabled", label: "启用环境自适应" },
  { key: "autoLight", label: "低照度自动开灯" },
  { key: "autoDehumidify", label: "高湿自动除湿" },
  { key: "autoOffUnoccupied", label: "无人自动关闭" },
];

const AUTO_FIELDS: { key: keyof AutomationConfig; label: string; step?: number }[] = [
  { key: "lightLuxThreshold", label: "开灯光照阈值（lx）" },
  { key: "lightHysteresis", label: "光照回差（lx）" },
  { key: "dehumidifyHumidity", label: "除湿湿度阈值（%）" },
  { key: "dehumidifyHysteresis", label: "湿度回差（%）" },
  { key: "unoccupiedIdleSec", label: "无人关闭延时（秒）" },
  { key: "manualOverrideSeconds", label: "手动接管让位（秒）" },
];

const RULE_LABELS: Record<string, string> = {
  light: "自动灯光", humidity: "自动除湿", unoccupied: "无人关闭", climate: "自动温控",
};

export function SettingsDialog({ onClose, notify, onConfigChanged, onDemoSwitched, onOpenAudit }: Props) {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [climate, setClimate] = useState<Record<string, number>>({});
  const [weather, setWeather] = useState<WeatherConfig | null>(null);
  const [automation, setAutomation] = useState<AutomationConfig | null>(null);
  const [audit, setAudit] = useState<any[]>([]);
  const [autoLogs, setAutoLogs] = useState<AutomationDecision[]>([]);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    const [{ config: next }, rows, autoRows] = await Promise.all([
      api.config(), api.configAudit(8), api.automationDecisions(8),
    ]);
    setConfig(next);
    setClimate(next.climate);
    setWeather(next.weather);
    setAutomation(next.automation);
    setAudit(rows);
    setAutoLogs(autoRows);
  };

  useEffect(() => {
    refresh().catch((e) => notify(String(e?.message || e), true));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const saveSettings = async () => {
    if (!automation || !weather) return;
    if (!weather.city.trim()) {
      notify("请填写天气城市名称", true);
      return;
    }
    setBusy(true);
    try {
      await api.updateConfig({ climate, automation, weather: {
        city: weather.city.trim(),
        latitude: Number(weather.latitude),
        longitude: Number(weather.longitude),
      } });
      await refresh();
      await onConfigChanged();
      notify("温控与环境自适应配置已保存并立即生效");
    } catch (e: any) {
      notify(String(e?.message || e), true);
    } finally {
      setBusy(false);
    }
  };

  const runAutomation = async () => {
    setBusy(true);
    try {
      const res = await api.automationTick();
      await refresh();
      await onConfigChanged();
      notify(`已执行环境策略：${res.automation.length} 条最近决策`);
    } catch (e: any) {
      notify(String(e?.message || e), true);
    } finally {
      setBusy(false);
    }
  };

  const switchDemo = async (mode: "full" | "blank") => {
    const label = mode === "full" ? "完整演示数据" : "空白环境";
    const hint = mode === "full"
      ? "将重置为 2 层 16 个房间、65 台设备、20 件家具与完整门窗（保留账号与审计日志）。"
      : "将清空全部房间、设备、家具与门窗，仅保留空的一层平面图（保留账号与家具类型）。";
    const ok = await confirmAction({
      title: `切换到「${label}」`,
      message: hint,
      confirmText: `切换到${label}`,
      danger: mode === "blank",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await api.switchDemo(mode);
      await onDemoSwitched?.();
      await refresh();
      notify(`已切换到${label}：${res.rooms} 个房间 · ${res.devices} 台设备`);
      onClose();
    } catch (e: any) {
      notify(String(e?.message || e), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal settings-modal" role="dialog" aria-modal="true" aria-label="运行配置">
        <header className="modal-head">
          <div>
            <h2>运行配置</h2>
            <p>温控阈值、环境自适应与演示数据；保存后立即生效并写入审计日志</p>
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

          <h3 className="settings-title">天气位置（Open-Meteo）</h3>
          <p className="hint">
            默认会自动尝试使用浏览器定位获取当前位置的室外温湿度；定位不可用或未授权时，使用此处的城市与经纬度作为回退，修改保存后立即生效。
          </p>
          {weather && (
            <div className="settings-grid">
              <label>
                城市名称
                <input value={weather.city} maxLength={40}
                  placeholder="例如：上海"
                  onChange={(e) => setWeather({ ...weather, city: e.target.value })} />
              </label>
              <label>
                纬度（-90 ~ 90）
                <input type="number" step={0.0001} min={-90} max={90}
                  value={weather.latitude}
                  onChange={(e) => setWeather({ ...weather, latitude: Number(e.target.value) })} />
              </label>
              <label>
                经度（-180 ~ 180）
                <input type="number" step={0.0001} min={-180} max={180}
                  value={weather.longitude}
                  onChange={(e) => setWeather({ ...weather, longitude: Number(e.target.value) })} />
              </label>
            </div>
          )}

          <h3 className="settings-title">环境自适应（E1）</h3>
          <p className="hint">
            规则优先级：手动接管（近期手动操作让位）→ 无人超时关闭 → 高湿除湿 → 低照度开灯 → 滞回温控；
            室外温度/湿度来自 Open-Meteo（默认上海）。
          </p>
          {automation && (
            <>
              <div className="settings-checks">
                {AUTO_BOOLS.map((item) => (
                  <label key={item.key} className="check-field">
                    <input type="checkbox" checked={Boolean(automation[item.key])}
                      onChange={(e) => setAutomation({ ...automation, [item.key]: e.target.checked })} />
                    <span>{item.label}</span>
                  </label>
                ))}
              </div>
              <div className="settings-grid">
                {AUTO_FIELDS.map((field) => (
                  <label key={field.key}>
                    {field.label}
                    <input type="number" step={field.step ?? 1}
                      value={Number(automation[field.key] ?? 0)}
                      onChange={(e) => setAutomation({ ...automation, [field.key]: Number(e.target.value) } as AutomationConfig)} />
                  </label>
                ))}
              </div>
            </>
          )}
          <div className="row settings-actions">
            <button className="btn" disabled={busy || !config} onClick={() => void saveSettings()}>
              保存全部配置
            </button>
            <button className="btn ghost" disabled={busy} onClick={() => void runAutomation()}>
              立即执行环境策略
            </button>
          </div>

          <h3 className="settings-title">最近自动化决策</h3>
          <div className="settings-list">
            {autoLogs.length === 0 ? <p className="hint">暂无自动化决策</p> : autoLogs.map((row) => (
              <div key={row.id ?? `${row.ts}-${row.deviceId}`} className="settings-row">
                <b>{RULE_LABELS[row.rule] ?? row.rule}</b>
                <span>{new Date(row.ts).toLocaleTimeString()} · {row.reason}</span>
              </div>
            ))}
          </div>

          <h3 className="settings-title">演示数据</h3>
          <div className="settings-note demo-switch">
            <div>
              <b>完整演示数据 / 空白环境一键切换</b>
              <span>演示前准备两套数据：完整演示用于讲解，空白环境用于现场即兴建图与布家具。</span>
            </div>
            <div className="row">
              <button className="btn small" disabled={busy} onClick={() => void switchDemo("full")}>
                完整演示数据
              </button>
              <button className="btn small ghost" disabled={busy} onClick={() => void switchDemo("blank")}>
                空白环境
              </button>
            </div>
          </div>

          <div className="settings-note">
            <div>
              <b>自定义场景</b>
              <span>已改为分步向导：在“场景”页面选择多个房间与设备，按设备类型自然设置。</span>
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
