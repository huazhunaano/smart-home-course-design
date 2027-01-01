import { useEffect, useState } from "react";
import { api } from "../api";
import type { ClimateDecision, Device, DeviceState, Furniture, Room, StateLog } from "../types";
import { DeviceIcon } from "./icons";

type Props = {
  device: Device | null;
  roomDevices: Device[];
  roomFurniture: Furniture[];
  rooms: Room[];
  furniture: Furniture | null;
  onSelect: (id: string) => void;
  onCommand: (deviceId: string, capability: string, value: unknown, requestId?: string) => Promise<void>;
  onRetry?: () => void;
  onReconnect?: (deviceId: string) => void;
  onSimulateSensor?: (deviceId: string, patch: Record<string, unknown>) => Promise<void>;
  canRetry?: boolean;
  onBindFurniture?: (id: string, deviceId: string | null) => void;
  onUpdateFurniture: (id: string, patch: { name: string; roomId: string }) => void;
  onRotateFurniture: (id: string) => void;
  onDeleteFurniture: (id: string) => void;
  pending: boolean;
  error: string | null;
};

const RANGES: Record<string, [number, number]> = {
  brightness: [0, 100],
  colorTemp: [2700, 6500],
  targetTemp: [16, 30],
  position: [0, 100],
  volume: [0, 100],
  fridgeTemp: [2, 8],
  freezerTemp: [-24, -16],
};

const MODES: Record<string, string[]> = {
  ac: ["cool", "heat", "fan", "dry", "auto"],
  purifier: ["auto", "sleep", "high"],
  robot: ["clean", "dock"],
  hood: ["low", "mid", "high"],
  dishwasher: ["quick", "standard", "eco"],
  ricecooker: ["cook", "soup", "keepwarm"],
  washer: ["standard", "quick", "spin"],
};

const FANS: Record<string, string[]> = {
  ac: ["low", "mid", "high", "auto"],
  hood: ["low", "mid", "high"],
};

const CN: Record<string, string> = {
  cool: "制冷", heat: "制热", fan: "送风", dry: "除湿", auto: "自动",
  sleep: "睡眠", high: "强力", clean: "清扫", dock: "回充",
  low: "低", mid: "中", quick: "快洗", standard: "标准", eco: "节能",
  cook: "煮饭", soup: "煲汤", keepwarm: "保温", spin: "脱水",
  brightness: "亮度", colorTemp: "色温", targetTemp: "目标温度", position: "开合度",
  volume: "音量", fridgeTemp: "冷藏", freezerTemp: "冷冻",
};

const READ_CN: Record<string, string> = {
  currentTemp: "当前温度", pm25: "PM2.5", remainingTime: "剩余时间", battery: "电量",
  smoke: "烟雾", temperature: "温度", humidity: "湿度", lux: "光照", presence: "有人",
  idleSec: "无人时长", powerConsumption: "功率", lockState: "门锁", doorState: "门状态",
  online: "在线",
};

function summary(d: Device): string {
  const s = d.state || {};
  if (s.online === false) return "离线";
  if (d.type === "light") return s.power ? `开 · ${s.brightness}%` : "关闭";
  if (d.type === "ac") return s.power ? `${s.targetTemp}℃ · ${CN[s.mode] ?? s.mode}` : "关闭";
  if (d.type === "curtain") return `开合 ${s.position}%`;
  if (d.type === "lock") return s.lockState === "unlocked" ? "已解锁" : "已上锁";
  if (d.type === "thsensor") return `${s.temperature}℃ / ${s.humidity}%`;
  if (d.type === "presence") return s.presence ? "有人" : "无人";
  if (d.type === "lux") return `${s.lux} lx`;
  if (d.type === "smoke") return s.smoke ? "报警" : "正常";
  if (s.power === true) return "运行中";
  if (s.power === false) return "关闭";
  return "—";
}

function readValue(v: unknown): string {
  if (typeof v === "boolean") return v ? "是" : "否";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function changedFields(next: DeviceState, prev?: DeviceState): string[] {
  const keys = Object.keys(next);
  if (!prev) return keys.filter((k) => k !== "online").slice(0, 4);
  return keys.filter((k) => JSON.stringify(next[k]) !== JSON.stringify(prev[k])).slice(0, 4);
}

function faultId(): string {
  return Math.random().toString(16).slice(2) + Date.now().toString(16);
}

function sourceText(source: string): string {
  if (source.startsWith("scene:")) return `场景 ${source.slice(6)}`;
  if (source === "system:offline") return "离线标记";
  if (source === "system:climate") return "自动温控";
  if (source === "auto:light") return "自动灯光";
  if (source === "auto:humidity") return "自动除湿";
  if (source === "auto:idle") return "无人关闭";
  if (source === "nl") return "自然语言";
  if (source === "simulator:sensor") return "传感器模拟";
  if (source === "register") return "注册";
  if (source === "seed") return "初始化";
  return "手动";
}

export function DevicePanel(props: Props) {
  const { device, roomDevices, roomFurniture, furniture, onSelect, onCommand, pending, error } = props;
  const [draft, setDraft] = useState<Record<string, number>>({});
  const [logs, setLogs] = useState<StateLog[]>([]);
  const [fName, setFName] = useState("");
  const [fRoom, setFRoom] = useState("");
  const [decision, setDecision] = useState<ClimateDecision | null>(null);
  const [simDraft, setSimDraft] = useState<Record<string, any>>({});

  useEffect(() => {
    setDraft({});
    setLogs([]);
    setSimDraft({});
    if (!device) return;
    let cancelled = false;
    api.stateLogs(device.id, 20)
      .then((rows) => { if (!cancelled) setLogs(rows); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [device?.id, device?.version]);

  useEffect(() => {
    if (device?.type !== "ac") {
      setDecision(null);
      return;
    }
    let cancelled = false;
    api.climateDecisions(device.id, 1)
      .then((rows) => { if (!cancelled) setDecision(rows[0] ?? null); })
      .catch(() => { if (!cancelled) setDecision(null); });
    return () => { cancelled = true; };
  }, [device?.id, device?.version]);

  useEffect(() => {
    if (!furniture) return;
    setFName(furniture.name);
    setFRoom(furniture.roomId);
  }, [furniture?.id, furniture?.name, furniture?.roomId]);

  if (furniture) {
    const boundElsewhere = new Set(
      roomFurniture
        .filter((f) => f.id !== furniture.id && f.deviceId)
        .map((f) => f.deviceId as string)
    );
    const options = roomDevices.filter((d) => !boundElsewhere.has(d.id));
    return (
      <div className="panel">
        <div className="panel-head">
          <h3>{furniture.name}</h3>
          <span className="tag">家具</span>
        </div>
        <p className="meta">位置 {Math.round(furniture.x)}, {Math.round(furniture.y)} · 旋转 {furniture.rotation}°</p>
        <div className="control">
          <label>家具名称</label>
          <input value={fName} onChange={(e) => setFName(e.target.value)}
            placeholder="家具名称" maxLength={40} />
        </div>
        <div className="control">
          <label>所属房间</label>
          <select value={fRoom} onChange={(e) => setFRoom(e.target.value)}>
            {props.rooms.map((room) => (
              <option key={room.id} value={room.id}>{room.name}</option>
            ))}
          </select>
        </div>
        <div className="furniture-actions">
          <button className="btn" disabled={pending || !fName.trim()
            || (fName.trim() === furniture.name && fRoom === furniture.roomId)}
            onClick={() => props.onUpdateFurniture(furniture.id, { name: fName.trim(), roomId: fRoom })}>
            保存名称与房间
          </button>
        </div>
        <div className="control">
          <label>绑定设备</label>
          <select
            value={furniture.deviceId ?? ""}
            onChange={(e) => props.onBindFurniture?.(furniture.id, e.target.value || null)}
          >
            <option value="">不绑定</option>
            {options.map((d) => (
              <option key={d.id} value={d.id}>{d.name}（{d.type}）</option>
            ))}
          </select>
          <p className="hint">仅列出本房间未绑定其他家具的设备；绑定后设备标记跟随家具中心。</p>
        </div>
        <div className="furniture-actions">
          <button className="btn" onClick={() => props.onRotateFurniture(furniture.id)}>
            旋转 90°
          </button>
          <button className="btn danger" onClick={() => props.onDeleteFurniture(furniture.id)}>
            删除家具
          </button>
        </div>
        <p className="hint">也可以选中后按 Delete 删除，按 Esc 取消选择。</p>
      </div>
    );
  }

  if (!device) {
    return (
      <div className="panel">
        <div className="panel-head">
          <h3>本房间设备</h3>
          <span className="tag">{roomDevices.length} 台</span>
        </div>
        {roomDevices.length === 0 && (
          <div className="empty-state">
            <b>这个房间还没有设备</b>
            <span>在“空间管理”中新增设备，或切换到其他房间。</span>
          </div>
        )}
        <div className="tile-grid">
          {roomDevices.map((d) => {
            const on = d.state?.power === true;
            const offline = d.state?.online === false;
            const canPower = d.capabilities.includes("power");
            return (
              <div key={d.id}
                className={`${on ? "tile on" : "tile"}${offline ? " offline" : ""}`}
                onClick={() => onSelect(d.id)}>
                <div className="tile-icon"><DeviceIcon type={d.type} icon={d.icon} size={20} /></div>
                <div className="tile-name">{d.name}</div>
                <div className="tile-state">{summary(d)}</div>
                {canPower && (
                  <button
                    className="tile-btn"
                    disabled={pending || offline}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCommand(d.id, "power", !on);
                    }}
                  >
                    {on ? "关" : "开"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <p className="hint">点击磁贴查看详情；右上角按钮可快速开关。</p>
      </div>
    );
  }

  const caps = device.capabilities;
  const offline = device.state?.online === false;
  const locked = pending || offline;
  const readonly = Object.entries(device.state || {})
    .filter(([k]) => !caps.includes(k) && k !== "online");
  const isOn = device.state?.power === true;
  const updated = device.updatedAt ? new Date(device.updatedAt).toLocaleString() : "—";

  return (
    <div className="panel">
      <button className="back" onClick={() => onSelect("")}>← 返回设备列表</button>
      <div className="device-hero">
        <div className={isOn ? "hero-icon on" : "hero-icon"}>
          <DeviceIcon type={device.type} icon={device.icon} size={28} />
        </div>
        <div>
          <h3>{device.name}</h3>
          <p className="meta">{device.id} · v{device.version} · 更新 {updated}</p>
        </div>
      </div>
      <p className="hero-state">{summary(device)}</p>
      {device.type === "ac" && decision && (
        <div className="climate-reason">
          <b>最近一次温控决策</b>
          <span>{decision.reason}</span>
          <em>{decision.currentTemp.toFixed(1)}℃ → 目标 {decision.targetTemp}℃ · {decision.action}</em>
        </div>
      )}
      {offline && (
        <div className="offline-banner">
          <b>设备离线</b>
          <span>连续超时后已标记离线，控件暂时禁用。</span>
          {props.onReconnect && (
            <button className="btn small" onClick={() => props.onReconnect?.(device.id)}>重新连接</button>
          )}
          {props.canRetry && props.onRetry && (
            <button className="btn small" onClick={props.onRetry}>重试上一条命令</button>
          )}
        </div>
      )}
      {error && (
        <div className="error">
          <span>{error}</span>
          {!offline && props.canRetry && props.onRetry && (
            <button className="btn small" onClick={props.onRetry}>重试上一条命令</button>
          )}
        </div>
      )}

      <div className="controls">
        {caps.includes("power") && (
          <button className={isOn ? "power on" : "power"} disabled={locked} onClick={() => onCommand(device.id, "power", !isOn)}>
            {isOn ? "关闭设备" : "打开设备"}
          </button>
        )}

        {caps.includes("lockState") && (
          <button className="power" disabled={locked}
            onClick={() => onCommand(device.id, "lockState", device.state.lockState === "unlocked" ? "locked" : "unlocked")}>
            {device.state.lockState === "unlocked" ? "上锁" : "解锁"}
          </button>
        )}

        {caps.includes("mode") && (
          <div className="control">
            <label>模式</label>
            <select value={device.state.mode} disabled={locked}
              onChange={(e) => onCommand(device.id, "mode", e.target.value)}>
              {(MODES[device.type] ?? []).map((m) => <option key={m} value={m}>{CN[m] ?? m}</option>)}
            </select>
          </div>
        )}

        {caps.includes("fanSpeed") && (
          <div className="control">
            <label>风速</label>
            <select value={device.state.fanSpeed} disabled={locked}
              onChange={(e) => onCommand(device.id, "fanSpeed", e.target.value)}>
              {(FANS[device.type] ?? ["low", "mid", "high"]).map((m) => <option key={m} value={m}>{CN[m] ?? m}</option>)}
            </select>
          </div>
        )}

        {caps.filter((c) => RANGES[c]).map((c) => {
          const [lo, hi] = device.type === "waterheater" && c === "targetTemp" ? [35, 60] : RANGES[c];
          const value = draft[c] ?? Number(device.state[c] ?? lo);
          return (
            <div className="control" key={c}>
              <div className="control-head">
                <label>{CN[c] ?? c}</label>
                <b>{value}</b>
              </div>
              <input type="range" min={lo} max={hi} value={value} disabled={locked}
                onChange={(e) => setDraft({ ...draft, [c]: Number(e.target.value) })} />
              <div className="row">
                <span className="hint">{lo} – {hi}</span>
                <button className="btn small" disabled={locked}
                  onClick={() => onCommand(device.id, c, Number(value))}>应用</button>
              </div>
            </div>
          );
        })}
      </div>

      {caps.includes("power") && (
        <div className="fault">
          <h4>故障注入</h4>
          <p className="hint">模拟设备超时或拒绝，验证重试、离线标记与恢复流程。</p>
          <div className="row">
            <button className="btn small" disabled={locked}
              onClick={() => onCommand(device.id, "power", !isOn, `timeout-${faultId()}`)}>
              模拟超时
            </button>
            <button className="btn small" disabled={locked}
              onClick={() => onCommand(device.id, "power", !isOn, `reject-${faultId()}`)}>
              模拟拒绝
            </button>
            {offline && props.onReconnect && (
              <button className="btn small" onClick={() => props.onReconnect?.(device.id)}>
                恢复连接
              </button>
            )}
          </div>
        </div>
      )}

      {["presence", "lux", "thsensor"].includes(device.type) && props.onSimulateSensor && (
        <div className="sensor-sim">
          <h4>传感器模拟</h4>
          <p className="hint">用于演示环境自适应：低照度开灯、高湿除湿、无人自动关闭与手动接管。</p>
          {device.type === "presence" && (
            <>
              <div className="row">
                <button className="btn small" onClick={() => void props.onSimulateSensor?.(device.id, { presence: true, idleSec: 0 })}>
                  模拟有人
                </button>
                <button className="btn small ghost" onClick={() => void props.onSimulateSensor?.(device.id, { presence: false, idleSec: 0 })}>
                  模拟无人
                </button>
                <button className="btn small ghost" onClick={() => void props.onSimulateSensor?.(device.id, { presence: false, idleSec: 600 })}>
                  无人 10 分钟
                </button>
              </div>
              <div className="row">
                <span className="hint">当前：{device.state.presence ? "有人" : "无人"} · 无人时长 {device.state.idleSec ?? 0}s</span>
              </div>
            </>
          )}
          {device.type === "lux" && (
            <div className="row">
              <input type="range" min={0} max={1000} step={10}
                value={simDraft.lux ?? Number(device.state.lux ?? 300)}
                onChange={(e) => setSimDraft({ ...simDraft, lux: Number(e.target.value) })} />
              <b>{simDraft.lux ?? device.state.lux ?? 300} lx</b>
              <button className="btn small" onClick={() => void props.onSimulateSensor?.(device.id, {
                lux: Number(simDraft.lux ?? device.state.lux ?? 300),
              })}>应用</button>
            </div>
          )}
          {device.type === "thsensor" && (
            <>
              <div className="row">
                <span className="hint">温度</span>
                <input type="number" step={0.5} value={simDraft.temperature ?? device.state.temperature ?? 26}
                  onChange={(e) => setSimDraft({ ...simDraft, temperature: Number(e.target.value) })} />
                <span className="hint">湿度</span>
                <input type="number" step={1} min={0} max={100} value={simDraft.humidity ?? device.state.humidity ?? 55}
                  onChange={(e) => setSimDraft({ ...simDraft, humidity: Number(e.target.value) })} />
                <button className="btn small" onClick={() => void props.onSimulateSensor?.(device.id, {
                  temperature: Number(simDraft.temperature ?? device.state.temperature ?? 26),
                  humidity: Number(simDraft.humidity ?? device.state.humidity ?? 55),
                })}>应用</button>
              </div>
            </>
          )}
        </div>
      )}

      {readonly.length > 0 && (
        <div className="readonly">
          <h4>设备状态</h4>
          <div className="kv-grid">
            {readonly.map(([k, v]) => (
              <div className="kv" key={k}>
                <span>{READ_CN[k] ?? k}</span>
                <b>{readValue(v)}</b>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="timeline">
        <h4>状态时间线</h4>
        {logs.length === 0 ? (
          <p className="hint">暂无状态记录</p>
        ) : (
          logs.map((log, i) => {
            const fields = changedFields(log.state, logs[i + 1]?.state);
            return (
              <div className="timeline-row" key={log.id}>
                <span>{new Date(log.ts).toLocaleTimeString()}</span>
                <b>{sourceText(log.source)}</b>
                <em>{fields.length ? fields.map((k) => `${k}=${readValue(log.state[k])}`).join("，") : "无字段变化"}</em>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
