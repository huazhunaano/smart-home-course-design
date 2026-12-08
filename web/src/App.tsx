import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { FloorPlan } from "./components/FloorPlan";
import { DevicePanel } from "./components/DevicePanel";
import { EnvChart } from "./components/EnvChart";
import { FurnitureTypeThumb } from "./components/FurnitureTypeThumb";
import { ManageDialog } from "./components/ManageDialog";
import { SceneReport } from "./components/SceneReport";
import { LoginScreen } from "./components/LoginScreen";
import { PerfMeter } from "./components/PerfMeter";
import { SettingsDialog } from "./components/SettingsDialog";
import { getToken, setToken } from "./auth";
import type {
  Device,
  DeviceType,
  EnvSample,
  EventItem,
  Furniture,
  FurnitureType,
  Room,
  Scene,
  SceneRun,
} from "./types";
import { useRealtime } from "./useRealtime";

// 3D 场景体积较大，按需加载，避免拖慢首屏
const Scene3D = lazy(() => import("./components/Scene3D").then((m) => ({ default: m.Scene3D })));

let seq = 1;

function hasWebGL() {
  try {
    const canvas = document.createElement("canvas");
    return !!(window.WebGLRenderingContext && (canvas.getContext("webgl2") || canvas.getContext("webgl")));
  } catch {
    return false;
  }
}

type Env = { temperature: number; humidity: number } | null;

type CommandReq = {
  deviceId: string;
  capability: string;
  value: unknown;
  requestId: string;
};

function newRequestId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return Math.random().toString(16).slice(2) + Date.now().toString(16);
}

const SCENE_DESC: Record<string, string> = {
  home: "开灯 · 空调 · 窗帘",
  away: "关灯 · 断电 · 清扫",
  sleep: "关灯 · 窗帘 · 静音",
  night: "夜灯 · 镜前灯",
};

export default function App() {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [furniture, setFurniture] = useState<Furniture[]>([]);
  const [types, setTypes] = useState<FurnitureType[]>([]);
  const [deviceTypes, setDeviceTypes] = useState<DeviceType[]>([]);
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [env, setEnv] = useState<Env>(null);
  const [envHistory, setEnvHistory] = useState<EnvSample[]>([]);
  const [sceneRun, setSceneRun] = useState<{ sceneName: string; run: SceneRun } | null>(null);
  const [retryCommand, setRetryCommand] = useState<CommandReq | null>(null);
  const [selectedRoom, setSelectedRoom] = useState("R2");
  const [selectedDevice, setSelectedDevice] = useState<string | null>(null);
  const [selectedFurniture, setSelectedFurniture] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [events, setEvents] = useState<EventItem[]>([]);
  const [progress, setProgress] = useState("");
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [logOpen, setLogOpen] = useState(false);
  const [view3d, setView3d] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [authState, setAuthState] = useState<"checking" | "required" | "ready">("checking");
  const [authRequired, setAuthRequired] = useState(false);
  const [authConfigured, setAuthConfigured] = useState(true);
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  const notify = useCallback((text: string, bad = false) => {
    setToast({ text, bad });
    window.setTimeout(() => setToast(null), 2600);
    setEvents((prev) => [{ id: seq++, text, time: new Date().toLocaleTimeString(), bad }, ...prev].slice(0, 50));
  }, []);

  const loadAll = useCallback(async () => {
    const [r, d, f, t, dt, s] = await Promise.all([
      api.rooms(), api.devices(), api.furniture(), api.furnitureTypes(), api.deviceTypes(), api.scenes(),
    ]);
    setRooms(r);
    setDevices(d);
    setFurniture(f);
    setTypes(t);
    setDeviceTypes(dt);
    setScenes(s);
    setSelectedRoom((prev) => (r.some((x) => x.id === prev) ? prev : (r[0]?.id ?? "")));
    setSelectedDevice((prev) => (prev && d.some((x) => x.id === prev) ? prev : null));
    setSelectedFurniture((prev) => (prev && f.some((x) => x.id === prev) ? prev : null));
  }, []);

  useEffect(() => {
    loadAll()
      .catch((e) => setLoadError(String(e.message || e)))
      .finally(() => setLoading(false));
  }, [loadAll]);

  useEffect(() => {
    let cancelled = false;
    api.authStatus()
      .then((status) => {
        if (cancelled) return;
        setAuthRequired(status.required);
        setAuthConfigured(status.configured);
        setAuthState(status.required ? (getToken() ? "ready" : "required") : "ready");
      })
      .catch(() => { if (!cancelled) setAuthState("ready"); });
    const onExpired = () => setAuthState("required");
    window.addEventListener("auth:expired", onExpired);
    return () => {
      cancelled = true;
      window.removeEventListener("auth:expired", onExpired);
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  const loadEnv = useCallback(async (roomId: string) => {
    try {
      const rows = await api.envHistory(roomId, 60);
      setEnvHistory(rows);
    } catch {
      setEnvHistory([]);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    api.env(selectedRoom)
      .then((value) => { if (!cancelled) setEnv(value); })
      .catch(() => api.env().then((value) => { if (!cancelled) setEnv(value); })
        .catch(() => { if (!cancelled) setEnv(null); }));
    void loadEnv(selectedRoom);
    const timer = window.setInterval(() => void loadEnv(selectedRoom), 30000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [selectedRoom, loadEnv]);

  const online = useRealtime((msg) => {
    if (msg.type === "device.state") {
      const { deviceId, state, version, updatedAt } = msg.data;
      setDevices((prev) => prev.map((d) =>
        (d.id === deviceId ? { ...d, state, version, updatedAt: updatedAt ?? d.updatedAt } : d)));
      if (typeof state?.temperature === "number" && typeof state?.humidity === "number") {
        const dev = devices.find((d) => d.id === deviceId);
        if (dev?.roomId === selectedRoom) setEnv({ temperature: state.temperature, humidity: state.humidity });
      }
    } else if (msg.type === "command.result" && !msg.data.ok) {
      notify(`命令失败：${msg.data.error}`, true);
    } else if (msg.type === "scene.progress") {
      const p = msg.data;
      setProgress(`场景执行 ${p.done}/${p.total}${p.failed ? `，失败 ${p.failed}` : ""}`);
      if (p.done === p.total) window.setTimeout(() => setProgress(""), 2600);
    } else if (
      msg.type.startsWith("device.") ||
      msg.type.startsWith("room.") ||
      msg.type.startsWith("furnitureType.") ||
      msg.type.startsWith("furniture.")
    ) {
      loadAll().catch(() => undefined);
    }
  }, authState === "ready");

  const roomDevices = useMemo(() => devices.filter((d) => d.roomId === selectedRoom), [devices, selectedRoom]);
  const roomFurniture = useMemo(() => furniture.filter((f) => f.roomId === selectedRoom), [furniture, selectedRoom]);
  const currentDevice = devices.find((d) => d.id === selectedDevice) ?? null;
  const currentFurniture = furniture.find((f) => f.id === selectedFurniture) ?? null;
  const searching = !!debouncedQuery || !!typeFilter;
  const matchedDevices = useMemo(() => {
    const keyword = debouncedQuery.toLowerCase();
    return devices.filter((d) =>
      (!typeFilter || d.type === typeFilter)
      && (!keyword || d.name.toLowerCase().includes(keyword) || d.id.toLowerCase().includes(keyword)));
  }, [devices, typeFilter, debouncedQuery]);
  const matchedIds = useMemo(() => new Set(matchedDevices.map((d) => d.id)), [matchedDevices]);
  const roomOn = roomDevices.filter((d) => d.state?.power === true).length;
  const allOn = devices.filter((d) => d.state?.power === true).length;

  const onCommand = async (deviceId: string, capability: string, value: unknown,
                           requestId?: string) => {
    setPending(true);
    setError(null);
    const rid = requestId ?? newRequestId();
    const dev = devices.find((d) => d.id === deviceId);
    setRetryCommand({ deviceId, capability, value, requestId: rid });
    try {
      const res = await api.command(deviceId, capability, value, rid);
      setDevices((prev) =>
        prev.map((d) => (d.id === deviceId
          ? { ...d, state: res.state ?? d.state, version: res.version ?? d.version,
              updatedAt: res.updatedAt ?? d.updatedAt }
          : d))
      );
      notify(`${dev?.name ?? deviceId} · ${capability} → ${String(value)}（${res.latencyMs} ms · ${rid.slice(0, 8)}）`);
    } catch (e: any) {
      const msg = String(e.message || e);
      setError(msg);
      notify(`${dev?.name ?? deviceId} 失败：${msg}（${rid.slice(0, 8)}）`, true);
    } finally {
      setPending(false);
    }
  };

  const onRetry = () => {
    if (!retryCommand) return;
    void onCommand(retryCommand.deviceId, retryCommand.capability, retryCommand.value,
                   retryCommand.requestId);
  };

  const onReconnect = async (deviceId: string) => {
    const dev = devices.find((d) => d.id === deviceId);
    try {
      const res = await api.reconnect(deviceId);
      setDevices((prev) =>
        prev.map((d) => (d.id === deviceId
          ? { ...d, state: res.state ?? d.state, version: res.version ?? d.version,
              updatedAt: res.updatedAt ?? d.updatedAt }
          : d))
      );
      setError(null);
      notify(`${dev?.name ?? deviceId} 已重新连接`);
    } catch (e: any) {
      notify(`${dev?.name ?? deviceId} 重新连接失败：${String(e.message || e)}`, true);
    }
  };

  const onTrigger = async (scene: Scene) => {
    if (!scene.enabled) {
      notify(`场景「${scene.name}」已停用`, true);
      return;
    }
    setError(null);
    setProgress(`场景 ${scene.name}：执行中`);
    try {
      const res = await api.trigger(scene.id, selectedRoom);
      setSceneRun({ sceneName: scene.name, run: res });
      notify(`场景「${scene.name}」完成：${res.total - res.failed}/${res.total}`);
    } catch (e: any) {
      notify(String(e.message || e), true);
    } finally {
      // HTTP 已返回最终结果，不依赖 WebSocket 进度帧，断线时也不会卡在“执行中”。
      setProgress("");
    }
  };

  const onCreateRoom = async (name: string, polygon: number[][]): Promise<boolean> => {
    try {
      const room = await api.addRoom({ name, polygon });
      await loadAll();
      setSelectedRoom(room.id);
      setSelectedDevice(null);
      setSelectedFurniture(null);
      notify(`已创建房间「${room.name}」`);
      return true;
    } catch (e: any) {
      notify(String(e.message || e), true);
      return false;
    }
  };

  const onBindFurniture = async (id: string, deviceId: string | null) => {
    try {
      const updated = await api.updateFurniture(id, { deviceId });
      setFurniture((prev) => prev.map((f) => (f.id === id ? updated : f)));
      const name = deviceId ? devices.find((d) => d.id === deviceId)?.name ?? deviceId : null;
      notify(name ? `已绑定设备「${name}」` : "已解绑设备");
    } catch (e: any) {
      notify(String(e.message || e), true);
    }
  };

  const onUpdateFurniture = async (id: string, patch: { name: string; roomId: string }) => {
    const current = furniture.find((f) => f.id === id);
    if (!current) return;
    const roomChanged = patch.roomId !== current.roomId;
    const body: Partial<Furniture> = { name: patch.name };
    if (roomChanged) {
      const bound = current.deviceId
        ? devices.find((d) => d.id === current.deviceId)
        : null;
      if (bound && !window.confirm(
        `换房会解除与设备「${bound.name}」的绑定，是否继续？`)) return;
      const room = rooms.find((r) => r.id === patch.roomId);
      const type = types.find((t) => t.id === current.typeId);
      if (!room || !type) {
        notify("目标房间或家具类型不存在", true);
        return;
      }
      const cx = room.polygon.reduce((sum, p) => sum + p[0], 0) / room.polygon.length;
      const cy = room.polygon.reduce((sum, p) => sum + p[1], 0) / room.polygon.length;
      body.roomId = patch.roomId;
      body.deviceId = null;
      body.x = Math.round(cx - type.w / 2);
      body.y = Math.round(cy - type.h / 2);
    }
    try {
      const updated = await api.updateFurniture(id, body);
      setFurniture((prev) => prev.map((f) => (f.id === id ? updated : f)));
      if (roomChanged) {
        setSelectedRoom(updated.roomId);
        setSelectedFurniture(updated.id);
      }
      notify(roomChanged ? `已移动「${updated.name}」到新房间` : `已重命名为「${updated.name}」`);
    } catch (e: any) {
      notify(String(e.message || e), true);
    }
  };

  const onMoveFurniture = async (id: string, x: number, y: number) => {
    const before = furniture.find((f) => f.id === id);
    setFurniture((prev) => prev.map((f) => (f.id === id ? { ...f, x, y } : f)));
    try {
      await api.moveFurniture(id, x, y);
    } catch (e: any) {
      if (before) setFurniture((prev) => prev.map((f) => (f.id === id ? before : f)));
      notify(String(e.message || e), true);
    }
  };

  const onAddFurniture = async (typeId: string) => {
    const t = types.find((x) => x.id === typeId);
    if (!t) return;
    try {
      // 坐标交给后端按房间中心生成，避免固定 (60,60) 落到房间外。
      const created = await api.addFurniture({
        roomId: selectedRoom,
        typeId,
        name: t.name,
      });
      setFurniture((prev) => [...prev, created]);
      setSelectedFurniture(created.id);
      setSelectedDevice(null);
      notify(`已添加「${created.name}」，可在右侧旋转或删除`);
    } catch (e: any) {
      notify(String(e.message || e), true);
    }
  };

  const onRotateFurniture = async (id: string) => {
    const f = furniture.find((x) => x.id === id);
    if (!f) return;
    const rotation = (f.rotation + 90) % 360;
    setFurniture((prev) => prev.map((x) => (x.id === id ? { ...x, rotation } : x)));
    try {
      await api.rotateFurniture(id, rotation);
    } catch (e: any) {
      setFurniture((prev) => prev.map((x) => (x.id === id ? { ...x, rotation: f.rotation } : x)));
      notify(String(e.message || e), true);
    }
  };

  const onDeleteFurniture = async (id: string) => {
    const f = furniture.find((x) => x.id === id);
    if (!f) return;
    const bound = f.deviceId ? devices.find((d) => d.id === f.deviceId) : null;
    const extra = bound ? `，同时解绑设备「${bound.name}」` : "";
    if (!window.confirm(`删除家具「${f.name}」？${extra}`)) return;
    try {
      await api.deleteFurniture(id);
      setFurniture((prev) => prev.filter((x) => x.id !== id));
      setSelectedFurniture(null);
      notify(`已删除「${f.name}」`);
    } catch (e: any) {
      notify(String(e.message || e), true);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if (e.key === "Escape") {
        if (manageOpen) {
          setManageOpen(false);
          return;
        }
        if (view3d) {
          setView3d(false);
          return;
        }
        setSelectedFurniture(null);
        setSelectedDevice(null);
      }
      if ((e.key === "Delete" || e.key === "Backspace") && selectedFurniture) {
        e.preventDefault();
        onDeleteFurniture(selectedFurniture);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedFurniture, furniture, view3d, manageOpen]);

  const onEnter3D = () => {
    if (!currentDevice) {
      notify("请先在平面图或设备列表中选择一个设备", true);
      return;
    }
    if (!hasWebGL()) {
      notify("当前浏览器不支持 WebGL，已保持 2D 平面图", true);
      return;
    }
    setView3d(true);
  };

  const currentRoom = rooms.find((r) => r.id === currentDevice?.roomId) ?? null;

  useEffect(() => {
    if (view3d && !currentDevice) setView3d(false);
  }, [view3d, currentDevice]);

  if (authState === "checking") {
    return (
      <div className="boot">
        <h1>正在校验登录状态…</h1>
        <p className="hint">读取 /api/auth/status</p>
      </div>
    );
  }

  if (authState === "required") {
    return <LoginScreen configured={authConfigured}
      onSuccess={() => { setAuthState("ready"); void loadAll().catch(() => undefined); }} />;
  }

  if (loadError) {
    return (
      <div className="boot">
        <h1>无法连接后端</h1>
        <p>{loadError}</p>
        <p className="hint">请先在 server 目录执行：python -m uvicorn app.main:app --port 8000</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="app">
        <header className="appbar">
          <div className="brand"><div className="logo">⌂</div><div><h1>智能家居控制台</h1><p>正在载入…</p></div></div>
        </header>
        <div className="skeleton-layout">
          <div className="sk sk-rail" />
          <div className="sk sk-stage" />
          <div className="sk sk-inspector" />
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <header className="appbar">
        <div className="brand">
          <div className="logo">⌂</div>
          <div>
            <h1>智能家居控制台</h1>
            <p>第 18 组 · 平面图 · 五层架构</p>
          </div>
        </div>
        <div className="appbar-right">
          <button className="btn small" onClick={() => setSettingsOpen(true)}>运行配置</button>
          <button className="btn small" onClick={() => setManageOpen(true)}>空间管理</button>
          {authRequired && (
            <button className="btn small" onClick={() => { setToken(null); setAuthState("required"); }}>
              退出
            </button>
          )}
          <span className={online ? "pill online" : "pill"}><i className="pulse" />{online ? "实时在线" : "重连中"}</span>
        </div>
      </header>

      <section className="scene-row">
        {scenes.map((s) => (
          <button key={s.id} className={s.enabled ? "scene-card" : "scene-card disabled"}
            disabled={!s.enabled} title={s.enabled ? undefined : "该场景已停用"}
            onClick={() => onTrigger(s)}>
            <span className="scene-glyph">{s.name.slice(0, 1)}</span>
            <span className="scene-text">
              <b>{s.name}</b>
              <em>{s.enabled ? (SCENE_DESC[s.id] ?? "一键执行") : "已停用"}</em>
            </span>
          </button>
        ))}
        {progress && <span className="progress-pill">{progress}</span>}
      </section>

      <main className="workspace">
        <aside className="rail">
          <h3>搜索设备</h3>
          <div className="search-box">
            <input value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="名称或 ID" />
            <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
              <option value="">全部类别</option>
              {deviceTypes.map((t) => (
                <option key={t.type} value={t.type}>{t.name}</option>
              ))}
            </select>
            {(query || typeFilter) && (
              <button className="btn small" onClick={() => { setQuery(""); setTypeFilter(""); }}>
                清空筛选
              </button>
            )}
          </div>
          {searching && (
            <div className="search-results">
              <p className="hint">命中 {matchedDevices.length} 台设备</p>
              {matchedDevices.slice(0, 8).map((d) => (
                <button key={d.id} className="search-item"
                  onClick={() => {
                    setSelectedDevice(d.id);
                    setSelectedFurniture(null);
                    setSelectedRoom(d.roomId);
                  }}>
                  <span>{d.name}</span>
                  <em>{rooms.find((r) => r.id === d.roomId)?.name ?? d.roomId}</em>
                </button>
              ))}
              {matchedDevices.length === 0 && (
                <p className="hint">未找到匹配设备，请清空筛选后重试。</p>
              )}
            </div>
          )}
          <h3>房间</h3>
          <div className="room-list">
            {rooms.map((r) => {
              const total = devices.filter((d) => d.roomId === r.id).length;
              const on = devices.filter((d) => d.roomId === r.id && d.state?.power).length;
              return (
                <button
                  key={r.id}
                  className={r.id === selectedRoom ? "room active" : "room"}
                  onClick={() => { setSelectedRoom(r.id); setSelectedDevice(null); setSelectedFurniture(null); }}
                >
                  <span>{r.name}</span>
                  <em>{on}/{total}</em>
                </button>
              );
            })}
          </div>
          <h3>添加家具</h3>
          <div className="palette">
            {types.map((t) => (
              <button key={t.id} className="chip" onClick={() => onAddFurniture(t.id)}>
                <FurnitureTypeThumb typeId={t.id} size={24} />
                <span>{t.name}</span>
              </button>
            ))}
          </div>
        </aside>

        <section className="stage">
          {sceneRun && (
            <SceneReport
              sceneName={sceneRun.sceneName}
              run={sceneRun.run}
              devices={devices}
              onClose={() => setSceneRun(null)}
            />
          )}
          <EnvChart samples={envHistory} roomName={rooms.find((r) => r.id === selectedRoom)?.name ?? selectedRoom} />
          <div className="metrics">
            <div className="metric">
              <span>室内环境</span>
              <b>{env ? `${env.temperature.toFixed(1)}℃` : "--"}</b>
              <em>{env ? `湿度 ${env.humidity.toFixed(0)}%` : "暂无采样"}</em>
            </div>
            <div className="metric">
              <span>本房间开启</span>
              <b>{roomOn}<small> / {roomDevices.length}</small></b>
              <em>{rooms.find((r) => r.id === selectedRoom)?.name}</em>
            </div>
            <div className="metric">
              <span>全屋开启</span>
              <b>{allOn}<small> / {devices.length}</small></b>
              <em>{progress || "WebSocket 实时同步"}</em>
            </div>
          </div>

          {view3d && currentDevice && currentRoom ? (
            <Suspense fallback={<div className="scene3d scene3d-loading">正在载入 3D 场景…</div>}>
              <Scene3D
                room={currentRoom}
                device={currentDevice}
                devices={roomDevices}
                furniture={furniture}
                types={types}
                onExit={() => setView3d(false)}
              />
            </Suspense>
          ) : (
            <FloorPlan
              rooms={rooms}
              furniture={furniture}
              types={types}
              devices={devices}
              selectedRoom={selectedRoom}
              selectedDevice={selectedDevice}
              selectedFurniture={selectedFurniture}
              onSelectRoom={(id) => { setSelectedRoom(id); setSelectedDevice(null); setSelectedFurniture(null); }}
              onSelectDevice={(id) => {
                setSelectedDevice(id);
                setSelectedFurniture(null);
                const d = devices.find((x) => x.id === id);
                if (d) setSelectedRoom(d.roomId);
              }}
              onSelectFurniture={(id) => {
                setSelectedFurniture(id);
                setSelectedDevice(null);
                const f = furniture.find((x) => x.id === id);
                if (f) setSelectedRoom(f.roomId);
              }}
              onMoveFurniture={onMoveFurniture}
              onCreateRoom={onCreateRoom}
              onEnter3D={onEnter3D}
              matchedIds={matchedIds}
              searching={searching}
            />
          )}
        </section>

        <aside className="inspector">
          <DevicePanel
            device={currentDevice}
            roomDevices={roomDevices}
            roomFurniture={roomFurniture}
            rooms={rooms}
            furniture={currentFurniture}
            onSelect={(id) => {
              if (!id) { setSelectedDevice(null); return; }
              setSelectedDevice(id);
              setSelectedFurniture(null);
              const d = devices.find((x) => x.id === id);
              if (d) setSelectedRoom(d.roomId);
            }}
            onCommand={onCommand}
            onRetry={onRetry}
            onReconnect={onReconnect}
            canRetry={!!retryCommand && retryCommand.deviceId === currentDevice?.id}
            onBindFurniture={onBindFurniture}
            onUpdateFurniture={onUpdateFurniture}
            onRotateFurniture={onRotateFurniture}
            onDeleteFurniture={onDeleteFurniture}
            pending={pending}
            error={error}
          />
        </aside>
      </main>

      <footer className={logOpen ? "logbar open" : "logbar"}>
        <button className="log-toggle" onClick={() => setLogOpen((v) => !v)}>
          <b>事件记录</b>
          <span>{events[0] ? `${events[0].time} · ${events[0].text}` : "暂无事件"}</span>
          <em>{logOpen ? "收起" : "展开"}</em>
        </button>
        {logOpen && (
          <div className="log-list">
            {events.length === 0 ? <p className="hint">暂无事件</p> : events.map((e) => (
              <div key={e.id} className={e.bad ? "log-row bad" : "log-row"}>
                <span>{e.time}</span><b>{e.text}</b>
              </div>
            ))}
          </div>
        )}
      </footer>

      {toast && <div className={toast.bad ? "toast bad" : "toast"}>{toast.text}</div>}

      {manageOpen && (
        <ManageDialog
          rooms={rooms}
          devices={devices}
          furniture={furniture}
          furnitureTypes={types}
          deviceTypes={deviceTypes}
          onClose={() => setManageOpen(false)}
          onChanged={loadAll}
          notify={notify}
        />
      )}

      {settingsOpen && (
        <SettingsDialog
          devices={devices}
          onClose={() => setSettingsOpen(false)}
          notify={notify}
          onConfigChanged={loadAll}
        />
      )}

      {new URLSearchParams(window.location.search).get("perf") === "1" && <PerfMeter />}
    </div>
  );
}
