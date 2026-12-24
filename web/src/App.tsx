import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { AuditLogDialog } from "./components/AuditLogDialog";
import { FloorPlan } from "./components/FloorPlan";
import { DevicePanel } from "./components/DevicePanel";
import { EnvChart } from "./components/EnvChart";
import { FurnitureTypeThumb } from "./components/FurnitureTypeThumb";
import { ManageDialog } from "./components/ManageDialog";
import { SceneReport } from "./components/SceneReport";
import { LoginScreen } from "./components/LoginScreen";
import { PerfMeter } from "./components/PerfMeter";
import { SettingsDialog } from "./components/SettingsDialog";
import { ThemeToggle } from "./components/ThemeToggle";
import { SceneIcon } from "./components/icons";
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

type Theme = "light" | "dark";

function initialTheme(): Theme {
  const stored = window.localStorage.getItem("smarthome_theme");
  if (stored === "light" || stored === "dark") return stored;
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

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
  const [auditOpen, setAuditOpen] = useState(false);
  const [authState, setAuthState] = useState<"checking" | "required" | "ready">("checking");
  const [authRequired, setAuthRequired] = useState(false);
  const [authConfigured, setAuthConfigured] = useState(true);
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [inspectorOpen, setInspectorOpen] = useState(
    () => !window.matchMedia("(max-width: 1400px), (max-height: 820px)").matches);
  const [libraryOpen, setLibraryOpen] = useState(false);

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

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem("smarthome_theme", theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#141412" : "#f3f1ec");
  }, [theme]);

  useEffect(() => {
    if (!(selectedDevice || selectedFurniture)) return;
    // 3D 沙盘在窄屏下用抽屉展示控制面板，会遮住沙盘，此时先只更新 HUD
    const narrow = window.matchMedia("(max-width: 1400px), (max-height: 820px)").matches;
    if (!view3d || !narrow) setInspectorOpen(true);
  }, [selectedDevice, selectedFurniture, view3d]);

  // 进入 3D 时收起窄屏抽屉，避免面板遮住整屋沙盘
  useEffect(() => {
    if (view3d && window.matchMedia("(max-width: 1400px), (max-height: 820px)").matches) {
      setInspectorOpen(false);
    }
  }, [view3d]);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 1400px), (max-height: 820px)");
    const onChange = () => setInspectorOpen(!query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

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
  const selectedRoomData = rooms.find((r) => r.id === selectedRoom) ?? null;

  const onDeleteRoom = async () => {
    if (!selectedRoomData) return;
    const name = selectedRoomData.name;
    const mergeHint = selectedRoomData.parentId ? "，扣出的区域会并回父房间" : "";
    if (!window.confirm(`删除房间「${name}」？房间内不能有设备或家具${mergeHint}。`)) return;
    try {
      const res = await api.deleteRoom(selectedRoomData.id);
      await loadAll();
      notify(res.mergedInto
        ? `已删除房间「${name}」，区域已并回父房间`
        : `已删除房间「${name}」`);
    } catch (e: any) {
      notify(String(e.message || e), true);
    }
  };
  const onlineCount = devices.filter((d) => d.state?.online !== false).length;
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

  const onCarveRoom = async (parentId: string, name: string,
                             polygon: number[][]): Promise<boolean> => {
    try {
      const result = await api.carveRoom(parentId, { name, polygon });
      await loadAll();
      setSelectedRoom(result.room.id);
      setSelectedDevice(null);
      setSelectedFurniture(null);
      notify(`已从「${result.parent.name}」扣出房间「${result.room.name}」`);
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

  const onMoveDevice = async (id: string, x: number, y: number) => {
    const before = devices.find((d) => d.id === id);
    if (!before) return;
    setDevices((prev) => prev.map((d) => (d.id === id ? { ...d, x, y } : d)));
    try {
      await api.updateDevice(id, { x, y });
    } catch (e: any) {
      setDevices((prev) => prev.map((d) => (d.id === id ? before : d)));
      notify(String(e?.message || e), true);
    }
  };

  const onRotateDevice = async (id: string, rotation: number) => {
    const before = devices.find((d) => d.id === id);
    if (!before) return;
    setDevices((prev) => prev.map((d) => (d.id === id ? { ...d, rotation } : d)));
    try {
      await api.updateDevice(id, { rotation });
    } catch (e: any) {
      setDevices((prev) => prev.map((d) => (d.id === id ? before : d)));
      notify(String(e?.message || e), true);
    }
  };

  const onSetFurnitureRotation = async (id: string, rotation: number) => {
    const before = furniture.find((f) => f.id === id);
    if (!before) return;
    setFurniture((prev) => prev.map((f) => (f.id === id ? { ...f, rotation } : f)));
    try {
      await api.rotateFurniture(id, rotation);
    } catch (e: any) {
      setFurniture((prev) => prev.map((f) => (f.id === id ? before : f)));
      notify(String(e?.message || e), true);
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
      setLibraryOpen(false);
      notify(`已添加「${created.name}」，可在控制面板旋转或删除`);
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
    if (!hasWebGL()) {
      notify("当前浏览器不支持 WebGL，已保持 2D 平面图", true);
      return;
    }
    setView3d(true);
  };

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
          <div className="brand">
            <div className="logo">⌂</div>
            <div><h1>智能家居</h1><p>正在载入空间与设备…</p></div>
          </div>
        </header>
        <div className="roombar skeleton-roombar">
          <div className="sk sk-chip" /><div className="sk sk-chip" /><div className="sk sk-chip" />
        </div>
        <div className="skeleton-layout">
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
            <h1>智能家居</h1>
            <p>第 18 组 · 全屋 {allOn}/{devices.length} 开启 · {onlineCount} 台在线</p>
          </div>
        </div>

        <div className="home-status">
          <span className={online ? "status-dot online" : "status-dot"} />
          <div>
            <b>{online ? "家中一切正常" : "正在连接中枢"}</b>
            <em>{rooms.length} 个空间 · {devices.length} 台设备 · {furniture.length} 件家具</em>
          </div>
        </div>

        <div className="appbar-right">
          <ThemeToggle theme={theme} onToggle={() => setTheme(theme === "dark" ? "light" : "dark")} />
          <button className="ghost-btn" onClick={() => setSettingsOpen(true)}>运行配置</button>
          <button className="ghost-btn" onClick={() => setAuditOpen(true)}>审计日志</button>
          <button className="ghost-btn" onClick={() => setManageOpen(true)}>空间管理</button>
          {authRequired && (
            <button className="ghost-btn" onClick={() => { setToken(null); setAuthState("required"); }}>
              退出
            </button>
          )}
          <button className={online ? "pill online" : "pill"} onClick={() => setInspectorOpen((v) => !v)}>
            <i className="pulse" />{online ? "实时在线" : "重连中"}
          </button>
        </div>
      </header>

      <nav className="roombar">
        <div className="room-tabs">
          {rooms.map((r) => {
            const total = devices.filter((d) => d.roomId === r.id).length;
            const on = devices.filter((d) => d.roomId === r.id && d.state?.power).length;
            const offline = devices.filter((d) => d.roomId === r.id && d.state?.online === false).length;
            return (
              <button key={r.id} className={r.id === selectedRoom ? "room-tab active" : "room-tab"}
                onClick={() => { setSelectedRoom(r.id); setSelectedDevice(null); setSelectedFurniture(null); }}>
                <span className={offline ? "room-dot offline" : on ? "room-dot on" : "room-dot"} />
                <span className="room-tab-name">{r.name}</span>
                <em>{on}/{total}</em>
              </button>
            );
          })}
        </div>

        <div className="roombar-tools">
          <div className="searchbar">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="11" cy="11" r="6.5" />
              <path d="m16 16 4 4" />
            </svg>
            <input value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索设备或房间" />
            {(query || typeFilter) && (
              <button className="search-clear" onClick={() => { setQuery(""); setTypeFilter(""); }}
                aria-label="清空筛选">×</button>
            )}
            <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label="设备类别">
              <option value="">全部</option>
              {deviceTypes.map((t) => (
                <option key={t.type} value={t.type}>{t.name}</option>
              ))}
            </select>

            {searching && (
              <div className="search-pop">
                <div className="search-pop-head">
                  <b>筛选结果</b>
                  <span>{matchedDevices.length} 台设备</span>
                </div>
                {matchedDevices.slice(0, 7).map((d) => (
                  <button key={d.id} className="search-item"
                    onClick={() => {
                      setSelectedDevice(d.id);
                      setSelectedFurniture(null);
                      setSelectedRoom(d.roomId);
                      setQuery("");
                      setTypeFilter("");
                    }}>
                    <span>{d.name}</span>
                    <em>{rooms.find((r) => r.id === d.roomId)?.name ?? d.roomId}</em>
                  </button>
                ))}
                {matchedDevices.length === 0 && (
                  <p className="search-empty">未找到匹配设备，试试其他关键字。</p>
                )}
              </div>
            )}
          </div>
          <button className="library-trigger" onClick={() => setLibraryOpen((v) => !v)}>
            <span>+</span> 家具库
          </button>
          <button className="panel-trigger" onClick={() => setInspectorOpen((v) => !v)}>
            {inspectorOpen ? "收起面板" : "控制面板"}
          </button>
        </div>
      </nav>

      <main className={inspectorOpen ? "workspace" : "workspace inspector-closed"}>
        <section className="stage">
          <div className="room-hero">
            <div className="room-hero-main">
              <span className="eyebrow">当前空间 · {selectedRoomData?.id ?? "--"}</span>
              <h2>{selectedRoomData?.name ?? "未选择房间"}</h2>
              <p>
                {roomOn}/{roomDevices.length} 台设备开启 · {roomFurniture.length} 件家具
                {roomDevices.filter((d) => d.state?.online === false).length
                  ? ` · ${roomDevices.filter((d) => d.state?.online === false).length} 台离线` : ""}
              </p>
            </div>
            <div className="room-hero-env">
              <div><span>温度</span><b>{env ? env.temperature.toFixed(1) : "--"}<small>℃</small></b></div>
              <div><span>湿度</span><b>{env ? env.humidity.toFixed(0) : "--"}<small>%</small></b></div>
            </div>
            <div className="room-hero-actions">
              <button className="btn small" onClick={() => setLibraryOpen((v) => !v)}>+ 添加家具</button>
              <button className="btn small" onClick={view3d ? () => setView3d(false) : onEnter3D}>
                {view3d ? "返回 2D" : "3D 沙盘"}
              </button>
              <button className="btn small danger" onClick={onDeleteRoom}
                title="房间内不能有设备或家具">
                删除房间
              </button>
            </div>
          </div>

          <div className="scene-dock">
            <div className="scene-dock-head">
              <span className="eyebrow">快捷场景</span>
              {progress && <span className="progress-pill">{progress}</span>}
            </div>
            <div className="scene-cards">
              {scenes.map((s) => (
                <button key={s.id} className={s.enabled ? "scene-card" : "scene-card disabled"}
                  disabled={!s.enabled} title={s.enabled ? undefined : "该场景已停用"}
                  onClick={() => onTrigger(s)}>
                  <span className="scene-glyph"><SceneIcon sceneId={s.id} size={20} /></span>
                  <span className="scene-text">
                    <b>{s.name}</b>
                    <em>{s.enabled ? (SCENE_DESC[s.id] ?? "一键执行") : "已停用"}</em>
                  </span>
                  <span className="scene-arrow">→</span>
                </button>
              ))}
            </div>
          </div>

          {libraryOpen && (
            <div className="library-pop">
              <div className="library-head">
                <div><b>家具库</b><span>添加到「{selectedRoomData?.name ?? selectedRoom}」</span></div>
                <button className="icon-btn" onClick={() => setLibraryOpen(false)} aria-label="关闭家具库">×</button>
              </div>
              <div className="library-grid">
                {types.map((t) => (
                  <button key={t.id} className="library-item" onClick={() => onAddFurniture(t.id)}>
                    <FurnitureTypeThumb typeId={t.id} size={30} />
                    <span>{t.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {sceneRun && (
            <SceneReport
              sceneName={sceneRun.sceneName}
              run={sceneRun.run}
              devices={devices}
              onClose={() => setSceneRun(null)}
            />
          )}
          <div className="plan-area">
            {view3d ? (
              <Suspense fallback={<div className="scene3d scene3d-loading">正在载入全屋 3D 沙盘…</div>}>
                <Scene3D
                  key={theme}
                  rooms={rooms}
                  devices={devices}
                  furniture={furniture}
                  types={types}
                  selectedRoom={selectedRoom}
                  selectedDevice={selectedDevice}
                  selectedFurniture={selectedFurniture}
                  onSelectRoom={(id) => {
                    setSelectedRoom(id);
                    setSelectedDevice(null);
                    setSelectedFurniture(null);
                  }}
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
                  onMoveDevice={onMoveDevice}
                  onRotateFurniture={onSetFurnitureRotation}
                  onRotateDevice={onRotateDevice}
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
                onCarveRoom={onCarveRoom}
                parentRoomId={selectedRoom}
                onEnter3D={onEnter3D}
                matchedIds={matchedIds}
                searching={searching}
              />
            )}
          </div>

          <div className="insights">
            <EnvChart samples={envHistory} roomName={selectedRoomData?.name ?? selectedRoom} />
            <div className="metrics">
              <div className="metric">
                <span>本房间开启</span>
                <b>{roomOn}<small> / {roomDevices.length}</small></b>
                <em>{selectedRoomData?.name}</em>
              </div>
              <div className="metric">
                <span>全屋开启</span>
                <b>{allOn}<small> / {devices.length}</small></b>
                <em>{progress || "实时同步中"}</em>
              </div>
              <div className="metric">
                <span>在线设备</span>
                <b>{onlineCount}<small> / {devices.length}</small></b>
                <em>{devices.length - onlineCount ? "存在离线设备" : "全部在线"}</em>
              </div>
              <div className="metric">
                <span>房间家具</span>
                <b>{roomFurniture.length}<small> 件</small></b>
                <em>可拖动、旋转与绑定</em>
              </div>
            </div>
          </div>
        </section>

        <aside className={inspectorOpen ? "inspector open" : "inspector"}>
          <div className="inspector-grip" onClick={() => setInspectorOpen((v) => !v)}>
            <span />
          </div>
          <div className="inspector-head">
            <div>
              <b>控制面板</b>
              <span>{currentDevice?.name ?? currentFurniture?.name ?? selectedRoomData?.name ?? "本房间"}</span>
            </div>
            <button className="icon-btn" onClick={() => setInspectorOpen(false)}
              aria-label="收起控制面板">×</button>
          </div>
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
          onOpenAudit={() => { setSettingsOpen(false); setAuditOpen(true); }}
        />
      )}

      {auditOpen && <AuditLogDialog onClose={() => setAuditOpen(false)} />}

      {new URLSearchParams(window.location.search).get("perf") === "1" && <PerfMeter />}
    </div>
  );
}
