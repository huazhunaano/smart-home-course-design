import { useMemo, useState } from "react";
import { api } from "../api";
import type { CustomScene, Device, DeviceType, Room, SceneAction } from "../types";
import { DeviceIcon } from "./icons";

type Props = {
  rooms: Room[];
  devices: Device[];
  deviceTypes: DeviceType[];
  editing?: { id: string; scene: CustomScene } | null;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  notify: (text: string, bad?: boolean) => void;
};

const CAP_LABELS: Record<string, string> = {
  power: "开关",
  brightness: "亮度",
  colorTemp: "色温",
  targetTemp: "目标温度",
  mode: "模式",
  fanSpeed: "风速",
  position: "开合度",
  volume: "音量",
  lockState: "门锁",
  fridgeTemp: "冷藏温度",
  freezerTemp: "冷冻温度",
  heaterMode: "加热模式",
};

const CAPS_BY_TYPE: Record<string, string[]> = {
  light: ["power", "brightness", "colorTemp"],
  ac: ["power", "mode", "targetTemp", "fanSpeed"],
  curtain: ["position"],
  lock: ["lockState"],
  tv: ["power", "volume"],
  speaker: ["power", "volume"],
  fridge: ["power", "fridgeTemp", "freezerTemp"],
  waterheater: ["power", "targetTemp"],
  hood: ["power", "fanSpeed"],
  purifier: ["power", "mode"],
  robot: ["power", "mode"],
  dishwasher: ["power", "mode"],
  ricecooker: ["power", "mode"],
  washer: ["power", "mode"],
  socket: ["power"],
};

const RANGES: Record<string, [number, number, string]> = {
  brightness: [0, 100, "%"],
  colorTemp: [2700, 6500, "K"],
  targetTemp: [16, 30, "℃"],
  position: [0, 100, "%"],
  volume: [0, 100, "%"],
  fridgeTemp: [2, 8, "℃"],
  freezerTemp: [-24, -16, "℃"],
};

const OPTIONS: Record<string, [string, string][]> = {
  "ac.mode": [["cool", "制冷"], ["heat", "制热"], ["fan", "送风"], ["dry", "除湿"], ["auto", "自动"]],
  "ac.fanSpeed": [["low", "低风"], ["mid", "中风"], ["high", "高风"], ["auto", "自动"]],
  "purifier.mode": [["auto", "自动"], ["sleep", "睡眠"], ["high", "强力"]],
  "robot.mode": [["clean", "清扫"], ["dock", "回充"]],
  "hood.fanSpeed": [["low", "低档"], ["mid", "中档"], ["high", "高档"]],
  "dishwasher.mode": [["quick", "快洗"], ["standard", "标准"], ["eco", "节能"]],
  "ricecooker.mode": [["cook", "煮饭"], ["soup", "煲汤"], ["keepwarm", "保温"]],
  "washer.mode": [["standard", "标准"], ["quick", "快洗"], ["spin", "脱水"]],
  "lock.lockState": [["locked", "上锁"], ["unlocked", "解锁"]],
};

const STEP_TITLES = ["场景名称", "选择房间", "选择设备", "设备设置", "确认保存"];

function defaultConfig(device: Device): Record<string, unknown> {
  const caps = CAPS_BY_TYPE[device.type] ?? ["power"];
  const out: Record<string, unknown> = {};
  for (const cap of caps) {
    if (cap === "power") out.power = Boolean(device.state?.power);
    else if (cap === "brightness") out.brightness = Number(device.state?.brightness ?? 80) || 80;
    else if (cap === "colorTemp") out.colorTemp = Number(device.state?.colorTemp ?? 4000);
    else if (cap === "targetTemp") out.targetTemp = Number(device.state?.targetTemp ?? 26);
    else if (cap === "position") out.position = Number(device.state?.position ?? 50);
    else if (cap === "volume") out.volume = Number(device.state?.volume ?? 30);
    else if (cap === "fridgeTemp") out.fridgeTemp = Number(device.state?.fridgeTemp ?? 4);
    else if (cap === "freezerTemp") out.freezerTemp = Number(device.state?.freezerTemp ?? -18);
    else if (cap === "lockState") out.lockState = String(device.state?.lockState ?? "locked");
    else if (cap === "mode") out.mode = String(device.state?.mode ?? OPTIONS[`${device.type}.mode`]?.[0]?.[0] ?? "");
    else if (cap === "fanSpeed") out.fanSpeed = String(device.state?.fanSpeed ?? OPTIONS[`${device.type}.fanSpeed`]?.[0]?.[0] ?? "");
    else out[cap] = device.state?.[cap] ?? true;
  }
  return out;
}

function actionText(action: SceneAction, devices: Device[], _types: DeviceType[]): string {
  const device = devices.find((d) => d.id === action.deviceId);
  const capLabel = CAP_LABELS[action.capability] ?? action.capability;
  const value = action.value;
  const delayNote = action.delay ? `（延时 ${action.delay}s）` : "";
  if (action.capability === "power") return `${device?.name ?? action.deviceId}：${value ? "开启" : "关闭"}${delayNote}`;
  if (action.capability === "lockState") return `${device?.name ?? action.deviceId}：${value === "locked" ? "上锁" : "解锁"}${delayNote}`;
  if (action.capability === "mode" || action.capability === "fanSpeed") {
    const opt = OPTIONS[`${device?.type}.${action.capability}`]?.find(([v]) => v === value);
    return `${device?.name ?? action.deviceId}：${capLabel} ${opt?.[1] ?? value}${delayNote}`;
  }
  const range = RANGES[action.capability];
  return `${device?.name ?? action.deviceId}：${capLabel} ${String(value)}${range?.[2] ?? ""}${delayNote}`;
}

export function SceneWizard({ rooms, devices, deviceTypes, editing, onClose, onSaved, notify }: Props) {
  const [step, setStep] = useState(1);
  const [name, setName] = useState(editing?.scene.name ?? "");
  const [sceneId] = useState(
    editing?.id ?? `custom_${Date.now().toString(36)}${Math.floor(Math.random() * 90 + 10)}`);
  const [roomIds, setRoomIds] = useState<string[]>(() => {
    const roomSet = new Set<string>();
    for (const action of editing?.scene.actions ?? []) {
      const device = devices.find((d) => d.id === action.deviceId);
      if (device?.roomId) roomSet.add(device.roomId);
    }
    if (roomSet.size) return Array.from(roomSet);
    return rooms[0] ? [rooms[0].id] : [];
  });
  const [picked, setPicked] = useState<string[]>(() =>
    Array.from(new Set((editing?.scene.actions ?? []).map((a) => a.deviceId))));
  const [configs, setConfigs] = useState<Record<string, Record<string, unknown>>>(() => {
    const out: Record<string, Record<string, unknown>> = {};
    for (const action of editing?.scene.actions ?? []) {
      const device = devices.find((d) => d.id === action.deviceId);
      if (!device) continue;
      out[action.deviceId] = {
        ...defaultConfig(device), ...(out[action.deviceId] ?? {}), [action.capability]: action.value,
      };
    }
    return out;
  });
  const [busy, setBusy] = useState(false);
  const [delays, setDelays] = useState<Record<string, number>>(() => {
    const out: Record<string, number> = {};
    for (const action of editing?.scene.actions ?? []) {
      if (action.delay && !out[action.deviceId]) out[action.deviceId] = action.delay;
    }
    return out;
  });

  const roomDevices = useMemo(
    () => devices.filter((d) => roomIds.includes(d.roomId)
      && (CAPS_BY_TYPE[d.type] ?? []).length > 0),
    [devices, roomIds]);

  const toggleRoom = (id: string) => {
    if (roomIds.includes(id)) {
      setRoomIds((prev) => prev.filter((x) => x !== id));
      setPicked((prev) => prev.filter((pid) =>
        devices.find((d) => d.id === pid)?.roomId !== id));
    } else {
      setRoomIds((prev) => [...prev, id]);
    }
  };

  const toggleDevice = (id: string) => {
    setPicked((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]);
    const device = devices.find((d) => d.id === id);
    if (device) {
      setConfigs((prev) => prev[id] ? prev : { ...prev, [id]: defaultConfig(device) });
    }
  };

  const setCap = (deviceId: string, cap: string, value: unknown) => {
    setConfigs((prev) => ({ ...prev, [deviceId]: { ...(prev[deviceId] ?? {}), [cap]: value } }));
  };

  const actions: SceneAction[] = useMemo(() => {
    const out: SceneAction[] = [];
    for (const id of picked) {
      const device = devices.find((d) => d.id === id);
      if (!device) continue;
      const caps = CAPS_BY_TYPE[device.type] ?? ["power"];
      const cfg = configs[id] ?? defaultConfig(device);
      let delayApplied = false;
      for (const cap of caps) {
        if (cfg[cap] === undefined) continue;
        const action: SceneAction = { deviceId: id, capability: cap, value: cfg[cap] };
        const delay = Number(delays[id] || 0);
        if (!delayApplied && delay > 0) {
          action.delay = Math.min(60, Math.max(0, delay));
          delayApplied = true;
        }
        out.push(action);
      }
    }
    return out;
  }, [picked, configs, delays, devices]);

  const canNext = step === 1 ? name.trim().length > 0
    : step === 2 ? roomIds.length > 0
    : step === 3 ? picked.length > 0
    : true;

  const save = async () => {
    if (!name.trim() || actions.length === 0) {
      notify("请填写场景名称并至少添加一个设备设置", true);
      return;
    }
    setBusy(true);
    try {
      await api.saveCustomScene(sceneId, {
        name: name.trim(), actions, conditions: { presence: "any" }, enabled: true,
      });
      await onSaved();
      notify(`自定义场景「${name.trim()}」已保存`);
      onClose();
    } catch (e: any) {
      notify(String(e?.message || e), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wizard-modal" role="dialog" aria-modal="true" aria-label="自定义场景向导">
        <header className="modal-head">
          <div>
            <h2>{editing ? "编辑自定义场景" : "新建自定义场景"}</h2>
            <p>按步骤选择房间与设备，用自然语言式控件完成批量设置</p>
          </div>
          <button className="icon-btn text" onClick={onClose}>关闭</button>
        </header>

        <div className="wizard-steps" aria-label="步骤">
          {STEP_TITLES.map((title, index) => {
            const n = index + 1;
            return (
              <div key={title} className={n === step ? "wizard-step active" : n < step ? "wizard-step done" : "wizard-step"}>
                <span>{n}</span>
                <b>{title}</b>
              </div>
            );
          })}
        </div>

        <div className="modal-body wizard-body">
          {step === 1 && (
            <div className="wizard-panel">
              <h3>给这个场景起个名字</h3>
              <p className="hint">例如“观影模式”“睡前放松”“周末打扫”，名称会显示在场景列表中。</p>
              <label className="field">
                <span>场景名称</span>
                <input autoFocus value={name} maxLength={40} onChange={(e) => setName(e.target.value)}
                  placeholder="例如：观影模式" />
              </label>
            </div>
          )}

          {step === 2 && (
            <div className="wizard-panel">
              <h3>选择房间（可多选）</h3>
              <p className="hint">可一次选择多个房间，下一步会把所选房间的可控设备汇总在一起。已选 {roomIds.length} 个房间。</p>
              <div className="wizard-room-grid">
                {rooms.map((room) => {
                  const count = devices.filter((d) => d.roomId === room.id
                    && (CAPS_BY_TYPE[d.type] ?? []).length > 0).length;
                  const active = roomIds.includes(room.id);
                  return (
                    <button key={room.id} type="button"
                      className={active ? "wizard-room active" : "wizard-room"}
                      aria-pressed={active} onClick={() => toggleRoom(room.id)}>
                      <span className="wizard-room-top">
                        <b>{room.name}</b>
                        <span className="wizard-check">{active ? "✓" : ""}</span>
                      </span>
                      <span>{count} 台可控设备</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="wizard-panel">
              <h3>选择设备（可多选）</h3>
              <p className="hint">
                已选择 {roomIds.length} 个房间、{picked.length} 台设备；下一步可分别设置开关、温度、亮度等。
              </p>
              {roomDevices.length === 0 ? (
                <div className="empty-state"><b>所选房间没有可控设备</b><span>请返回上一步多选其他房间。</span></div>
              ) : (
                rooms.filter((room) => roomIds.includes(room.id)).map((room) => {
                  const list = roomDevices.filter((d) => d.roomId === room.id);
                  if (!list.length) return null;
                  return (
                    <div key={room.id} className="wizard-device-group">
                      <h4>{room.name}<span>{list.length} 台可控设备</span></h4>
                      <div className="wizard-device-grid">
                        {list.map((device) => {
                          const active = picked.includes(device.id);
                          return (
                            <button key={device.id} type="button"
                              className={active ? "wizard-device active" : "wizard-device"}
                              aria-pressed={active} onClick={() => toggleDevice(device.id)}>
                              <span className="wizard-device-icon"><DeviceIcon type={device.type} icon={device.icon} size={22} /></span>
                              <span className="wizard-device-name">{device.name}</span>
                              <span className="wizard-check">{active ? "✓" : ""}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {step === 4 && (
            <div className="wizard-panel">
              <h3>设置每台设备</h3>
              <p className="hint">按设备类型显示可理解的设置项；例如空调直接输入目标温度。</p>
              {picked.map((id) => {
                const device = devices.find((d) => d.id === id);
                if (!device) return null;
                const cfg = configs[id] ?? defaultConfig(device);
                const caps = CAPS_BY_TYPE[device.type] ?? ["power"];
                return (
                  <div key={id} className="wizard-config-card">
                    <div className="wizard-config-head">
                      <span className="wizard-device-icon"><DeviceIcon type={device.type} icon={device.icon} size={20} /></span>
                      <b>{device.name}</b>
                      <span className="wizard-device-room">
                        {rooms.find((r) => r.id === device.roomId)?.name ?? device.roomId}
                      </span>
                      <button className="icon-btn text danger" onClick={() => setPicked((prev) => prev.filter((x) => x !== id))}>
                        移除
                      </button>
                    </div>
                    <div className="wizard-config-grid">
                      <div className="wizard-field wizard-delay">
                        <label>延时执行（秒，0–60）</label>
                        <input type="number" min={0} max={60} step={1}
                          value={delays[id] ?? 0}
                          onChange={(e) => setDelays({
                            ...delays,
                            [id]: Math.min(60, Math.max(0, Number(e.target.value) || 0)),
                          })} />
                      </div>
                      {caps.map((cap) => {
                        const range = RANGES[cap];
                        const options = OPTIONS[`${device.type}.${cap}`];
                        const value = cfg[cap];
                        return (
                          <div key={cap} className="wizard-field">
                            <label>{CAP_LABELS[cap] ?? cap}</label>
                            {cap === "power" ? (
                              <div className="segmented small">
                                <button className={value === true ? "segmented-item active" : "segmented-item"}
                                  onClick={() => setCap(id, cap, true)}>开</button>
                                <button className={value === false ? "segmented-item active" : "segmented-item"}
                                  onClick={() => setCap(id, cap, false)}>关</button>
                              </div>
                            ) : options ? (
                              <select value={String(value ?? "")} onChange={(e) => setCap(id, cap, e.target.value)}>
                                {options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                              </select>
                            ) : range ? (
                              <div className="range-field">
                                <input type="range" min={range[0]} max={range[1]} step={1}
                                  value={Number(value ?? range[0])}
                                  onChange={(e) => setCap(id, cap, Number(e.target.value))} />
                                <input type="number" min={range[0]} max={range[1]} value={Number(value ?? range[0])}
                                  onChange={(e) => setCap(id, cap, Number(e.target.value))} />
                                <span>{range[2]}</span>
                              </div>
                            ) : (
                              <input value={String(value ?? "")} onChange={(e) => setCap(id, cap, e.target.value)} />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {step === 5 && (
            <div className="wizard-panel">
              <h3>确认场景内容</h3>
              <p className="hint">
                场景「{name.trim() || "未命名"}」共 {actions.length} 项设备设置，涉及 {roomIds.length} 个房间。
              </p>
              <div className="wizard-summary">
                {actions.map((action, index) => (
                  <div key={`${action.deviceId}-${action.capability}-${index}`} className="wizard-summary-row">
                    <span>{actionText(action, devices, deviceTypes)}</span>
                    <button className="icon-btn text danger" onClick={() => {
                      const device = devices.find((d) => d.id === action.deviceId);
                      if (!device) return;
                      setCap(action.deviceId, action.capability, undefined as unknown);
                      setConfigs((prev) => {
                        const next = { ...prev, [action.deviceId]: { ...(prev[action.deviceId] ?? {}) } };
                        delete next[action.deviceId][action.capability];
                        return next;
                      });
                    }}>删除</button>
                  </div>
                ))}
                {actions.length === 0 && <p className="hint">还没有设备设置，请返回上一步添加。</p>}
              </div>
            </div>
          )}
        </div>

        <footer className="wizard-footer">
          <button className="btn ghost" disabled={step === 1 || busy} onClick={() => setStep((s) => s - 1)}>
            上一步
          </button>
          <span className="wizard-count">第 {step} / {STEP_TITLES.length} 步</span>
          {step < 5 ? (
            <button className="btn" disabled={!canNext} onClick={() => setStep((s) => s + 1)}>
              下一步
            </button>
          ) : (
            <button className="btn" disabled={busy || actions.length === 0} onClick={() => void save()}>
              {busy ? "保存中…" : "保存场景"}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
