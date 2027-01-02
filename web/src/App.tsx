import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { getToken, setToken } from "./auth";
import { LoginScreen } from "./components/LoginScreen";
import { ManageDialog } from "./components/ManageDialog";
import { SettingsDialog } from "./components/SettingsDialog";
import { ThemeToggle } from "./components/ThemeToggle";
import { PerfMeter } from "./components/PerfMeter";
import { QuickActionOverlay } from "./components/QuickActionOverlay";
import { ChangePasswordDialog } from "./components/ChangePasswordDialog";
import { DialogHost, confirmAction } from "./components/ConfirmDialog";
import { HomePage } from "./pages/HomePage";
import { RoomsPage } from "./pages/RoomsPage";
import { ScenesPage } from "./pages/ScenesPage";
import { AuditPage } from "./pages/AuditPage";
import type {
  CustomScene, Device, DeviceType, EnvSample, Floor, Furniture, FurnitureType,
  Opening, OutdoorWeather, Room, Scene, SceneRun, User,
} from "./types";
import { useRealtime } from "./useRealtime";

function hasWebGL() {
  try {
    const canvas = document.createElement("canvas");
    return !!(window.WebGLRenderingContext && (canvas.getContext("webgl2") || canvas.getContext("webgl")));
  } catch {
    return false;
  }
}

type Env = { temperature: number; humidity: number } | null;
type View = "home" | "rooms" | "scenes" | "audit";
type Theme = "light" | "dark";
type CommandReq = { deviceId: string; capability: string; value: unknown; requestId: string };

function newRequestId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return Math.random().toString(16).slice(2) + Date.now().toString(16);
}

function initialTheme(): Theme {
  const stored = window.localStorage.getItem("smarthome_theme");
  if (stored === "light" || stored === "dark") return stored;
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

type PlacementKind = "furniture" | "device";
type PlacementAction = "move" | "rotate";
type PlacementValues = { x?: number | null; y?: number | null; rotation?: number; roomId?: string };
type PlacementRecord = {
  kind: PlacementKind;
  action: PlacementAction;
  id: string;
  name: string;
  before: PlacementValues;
  after: PlacementValues;
};

function readStored(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function writeStored(key: string, value: string) {
  try { window.localStorage.setItem(key, value); } catch { /* 存储不可用时忽略 */ }
}

export default function App() {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [furniture, setFurniture] = useState<Furniture[]>([]);
  const [types, setTypes] = useState<FurnitureType[]>([]);
  const [deviceTypes, setDeviceTypes] = useState<DeviceType[]>([]);
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [customScenes, setCustomScenes] = useState<Record<string, CustomScene>>({});
  const [floors, setFloors] = useState<Floor[]>([]);
  const [openings, setOpenings] = useState<Opening[]>([]);
  const [env, setEnv] = useState<Env>(null);
  const [envHistory, setEnvHistory] = useState<EnvSample[]>([]);
  const [outdoor, setOutdoor] = useState<OutdoorWeather | null>(null);
  const [overlay, setOverlay] = useState<{ sceneName: string; run: SceneRun } | null>(null);
  const [busyScene, setBusyScene] = useState<string | null>(null);
  const [retryCommand, setRetryCommand] = useState<CommandReq | null>(null);
  const [selectedFloor, setSelectedFloor] = useState(() => readStored("smarthome_floor") || "F2");
  const [selectedRoom, setSelectedRoom] = useState("R2");
  const [selectedDevice, setSelectedDevice] = useState<string | null>(null);
  const [selectedFurniture, setSelectedFurniture] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [view, setView] = useState<View>("home");
  const [view3d, setView3d] = useState(() => readStored("smarthome_view3d") === "1" && hasWebGL());
  const [manageOpen, setManageOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pwdOpen, setPwdOpen] = useState(false);
  const [authState, setAuthState] = useState<"checking" | "required" | "ready">("checking");
  const [authRequired, setAuthRequired] = useState(false);
  const [authConfigured, setAuthConfigured] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const toastTimer = useRef<number | undefined>(undefined);
  const [undoStack, setUndoStack] = useState<PlacementRecord[]>([]);
  const [redoStack, setRedoStack] = useState<PlacementRecord[]>([]);
  const undoRef = useRef<() => void>(() => {});
  const redoRef = useRef<() => void>(() => {});
  const historyBusy = useRef(false);

  const notify = useCallback((text: string, bad = false) => {
    setToast({ text, bad });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const loadAll = useCallback(async () => {
    const [r, d, f, t, dt, s, cs, fl, op] = await Promise.all([
      api.rooms(), api.devices(), api.furniture(), api.furnitureTypes(),
      api.deviceTypes(), api.scenes(), api.customScenes(), api.floors(), api.openings(),
    ]);
    setRooms(r);
    setDevices(d);
    setFurniture(f);
    setTypes(t);
    setDeviceTypes(dt);
    setScenes(s);
    setCustomScenes(cs);
    setFloors(fl);
    setOpenings(op);
    setUndoStack([]);
    setRedoStack([]);
    const firstFloor = fl[0]?.id ?? "F1";
    const defaultFloor = fl.some((x) => x.id === "F2") ? "F2" : firstFloor;
    setSelectedFloor((prev) => {
      const floor = fl.some((x) => x.id === prev) ? prev : defaultFloor;
      setSelectedRoom((current) => {
        const inFloor = r.filter((x) => (x.floorId ?? "F1") === floor);
        return inFloor.some((x) => x.id === current) ? current : (inFloor[0]?.id ?? r[0]?.id ?? "");
      });
      return floor;
    });
    setSelectedDevice((prev) => (prev && d.some((x) => x.id === prev) ? prev : null));
    setSelectedFurniture((prev) => (prev && f.some((x) => x.id === prev) ? prev : null));
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const status = await api.authStatus();
        if (cancelled) return;
        setAuthRequired(status.required);
        setAuthConfigured(status.configured);
        if (status.required && !getToken()) {
          setAuthState("required");
          return;
        }
        try {
          const me = await api.authMe();
          if (!cancelled) setUser(me);
        } catch {
          if (!cancelled && status.required) {
            setAuthState("required");
            return;
          }
        }
        if (!cancelled) setAuthState("ready");
      } catch {
        if (!cancelled) setAuthState("ready");
      }
    })();
    const onExpired = () => setAuthState("required");
    window.addEventListener("auth:expired", onExpired);
    return () => {
      cancelled = true;
      window.removeEventListener("auth:expired", onExpired);
    };
  }, []);

  useEffect(() => {
    if (authState !== "ready") return;
    loadAll()
      .catch((e) => setLoadError(String(e.message || e)))
      .finally(() => setLoading(false));
  }, [authState, loadAll]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem("smarthome_theme", theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#171411" : "#f6f1e8");
  }, [theme]);

  useEffect(() => {
    if (user && user.role !== "admin" && view === "audit") setView("home");
  }, [user, view]);

  // 记忆楼层与 2D/3D 模式，刷新后回到上次所在视图
  useEffect(() => { writeStored("smarthome_floor", selectedFloor); }, [selectedFloor]);
  useEffect(() => { writeStored("smarthome_view3d", view3d ? "1" : "0"); }, [view3d]);

  const loadEnv = useCallback(async (roomId: string) => {
    try {
      const rows = await api.envHistory(roomId, 60);
      setEnvHistory(rows);
    } catch {
      setEnvHistory([]);
    }
  }, []);

  const coordsRef = useRef<{ latitude: number; longitude: number } | null>(null);

  const loadOutdoor = useCallback(async (force = false) => {
    try {
      const value = await api.weatherOutdoor(force, coordsRef.current);
      setOutdoor(value);
    } catch {
      setOutdoor(null);
    }
  }, []);

  useEffect(() => {
    if (authState !== "ready") return;
    let cancelled = false;
    // 先按配置位置加载，随后尝试浏览器定位；定位成功后自动改用当前位置刷新
    void loadOutdoor();
    if ("geolocation" in navigator) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (cancelled) return;
          coordsRef.current = {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
          };
          void loadOutdoor(true);
        },
        () => undefined,
        { enableHighAccuracy: false, timeout: 8000, maximumAge: 600000 },
      );
    }
    const timer = window.setInterval(() => void loadOutdoor(), 600000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [authState, loadOutdoor]);

  useEffect(() => {
    if (!selectedRoom) {
      setEnv(null);
      setEnvHistory([]);
      return;
    }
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
    } else if (msg.type === "command.result" && !msg.data.ok) {
      notify(`命令失败：${msg.data.error}`, true);
    } else if (
      msg.type.startsWith("device.") || msg.type.startsWith("room.") ||
      msg.type.startsWith("furnitureType.") || msg.type.startsWith("furniture.") ||
      msg.type.startsWith("floor.") || msg.type.startsWith("opening.") ||
      msg.type === "config.changed" || msg.type === "floorplan.template" || msg.type === "data.imported"
    ) {
      loadAll().catch(() => undefined);
    }
  }, authState === "ready");

  const selectedRoomData = rooms.find((r) => r.id === selectedRoom) ?? null;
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

  const onSelectFloor = (floorId: string) => {
    setSelectedFloor(floorId);
    const inFloor = rooms.filter((r) => (r.floorId ?? "F1") === floorId);
    setSelectedRoom(inFloor[0]?.id ?? "");
    setSelectedDevice(null);
    setSelectedFurniture(null);
  };

  const onAddFloor = async (name: string) => {
    try {
      const floor = await api.addFloor({ name });
      await loadAll();
      onSelectFloor(floor.id);
      notify(`已新增楼层「${floor.name}」`);
    } catch (e: any) {
      notify(String(e?.message || e), true);
    }
  };

  const onDeleteFloor = async (floorId: string) => {
    const floor = floors.find((f) => f.id === floorId);
    if (!floor) return;
    if ((floor.roomCount ?? 0) > 0) {
      notify(`楼层「${floor.name}」还有 ${floor.roomCount} 个房间，请先删除或迁移房间`, true);
      return;
    }
    const ok = await confirmAction({
      title: "删除楼层",
      message: `删除空楼层「${floor.name}」？此操作不可撤销。`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteFloor(floorId);
      await loadAll();
      notify(`已删除楼层「${floor.name}」`);
    } catch (e: any) {
      notify(String(e?.message || e), true);
    }
  };

  const onApplyTemplate = async () => {
    const ok = await confirmAction({
      title: "应用真实户型",
      message: "应用真实户型模板会替换房间轮廓、门窗与家具位置（保留设备与账号），是否继续？",
      confirmText: "应用模板",
    });
    if (!ok) return;
    try {
      const res = await api.applyTemplate();
      await loadAll();
      notify(`已应用户型模板：${res.rooms} 个房间 · ${res.openings} 处门窗 · ${res.furniture} 件家具`);
    } catch (e: any) {
      notify(String(e?.message || e), true);
    }
  };

  const onDeleteRoom = async () => {
    if (!selectedRoomData) return;
    const name = selectedRoomData.name;
    const mergeHint = selectedRoomData.parentId ? "，划分出的区域会并回父房间" : "";
    const ok = await confirmAction({
      title: "删除房间",
      message: `删除房间「${name}」？房间内不能有设备或家具${mergeHint}。`,
      confirmText: "删除房间",
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await api.deleteRoom(selectedRoomData.id);
      await loadAll();
      notify(res.mergedInto ? `已删除房间「${name}」，区域已并回父房间` : `已删除房间「${name}」`);
    } catch (e: any) {
      notify(String(e.message || e), true);
    }
  };

  const onCommand = async (deviceId: string, capability: string, value: unknown, requestId?: string) => {
    setPending(true);
    setError(null);
    const rid = requestId ?? newRequestId();
    const dev = devices.find((d) => d.id === deviceId);
    setRetryCommand({ deviceId, capability, value, requestId: rid });
    try {
      const res = await api.command(deviceId, capability, value, rid);
      setDevices((prev) => prev.map((d) => (d.id === deviceId
        ? { ...d, state: res.state ?? d.state, version: res.version ?? d.version,
            updatedAt: res.updatedAt ?? d.updatedAt }
        : d)));
      notify(`${dev?.name ?? deviceId} 已${capability === "power" ? (value ? "开启" : "关闭") : "更新"}`);
    } catch (e: any) {
      const msg = String(e.message || e);
      setError(msg);
      notify(`${dev?.name ?? deviceId} 操作失败：${msg}`, true);
    } finally {
      setPending(false);
    }
  };

  const onRetry = () => {
    if (!retryCommand) return;
    void onCommand(retryCommand.deviceId, retryCommand.capability, retryCommand.value, retryCommand.requestId);
  };

  const onReconnect = async (deviceId: string) => {
    const dev = devices.find((d) => d.id === deviceId);
    try {
      const res = await api.reconnect(deviceId);
      setDevices((prev) => prev.map((d) => (d.id === deviceId
        ? { ...d, state: res.state ?? d.state, version: res.version ?? d.version,
            updatedAt: res.updatedAt ?? d.updatedAt }
        : d)));
      setError(null);
      notify(`${dev?.name ?? deviceId} 已重新连接`);
    } catch (e: any) {
      notify(`${dev?.name ?? deviceId} 重新连接失败：${String(e.message || e)}`, true);
    }
  };

  const onSimulateSensor = async (deviceId: string, patch: Record<string, unknown>) => {
    const before = devices.find((d) => d.id === deviceId);
    try {
      const updated = await api.simulateSensor(deviceId, patch);
      setDevices((prev) => prev.map((d) => (d.id === deviceId ? updated : d)));
      if (updated.type === "thsensor" && selectedRoom === updated.roomId) {
        api.env(updated.roomId)
          .then((value) => setEnv(value))
          .catch(() => undefined);
        void loadEnv(updated.roomId);
      }
      notify(`${before?.name ?? deviceId} 模拟值已更新`);
    } catch (e: any) {
      notify(String(e?.message || e), true);
    }
  };

  const refreshAfterConfig = useCallback(async () => {
    await loadAll();
    await loadOutdoor(true);
  }, [loadAll, loadOutdoor]);

  const onDemoSwitched = async () => {
    await loadAll();
    await loadOutdoor(true);
    setSelectedDevice(null);
    setSelectedFurniture(null);
    setOverlay(null);
  };

  const onTrigger = async (scene: Scene, roomId?: string) => {
    if (!scene.enabled) {
      notify(`场景「${scene.name}」已停用`, true);
      return;
    }
    setError(null);
    setBusyScene(scene.id);
    try {
      const res = await api.trigger(scene.id, roomId);
      setOverlay({ sceneName: scene.name, run: res });
      if (res.results?.length) {
        setDevices((prev) => prev.map((d) => {
          const hit = res.results.find((r) => r.deviceId === d.id && r.ok && r.state);
          return hit ? { ...d, state: hit.state as any, version: hit.version ?? d.version } : d;
        }));
      }
      if (res.skipped?.length && !res.results?.length) {
        notify(`场景「${scene.name}」条件未满足，未执行`);
      }
    } catch (e: any) {
      notify(String(e.message || e), true);
    } finally {
      setBusyScene(null);
    }
  };

  const onCarveRoom = async (parentId: string, name: string, polygon: number[][]): Promise<boolean> => {
    try {
      const result = await api.carveRoom(parentId, { name, polygon });
      await loadAll();
      setSelectedRoom(result.room.id);
      setSelectedDevice(null);
      setSelectedFurniture(null);
      notify(`已从「${result.parent.name}」划分出房间「${result.room.name}」`);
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
      const bound = current.deviceId ? devices.find((d) => d.id === current.deviceId) : null;
      if (bound) {
        const ok = await confirmAction({
          title: "更换房间",
          message: `换房会解除与设备「${bound.name}」的绑定，是否继续？`,
          confirmText: "继续换房",
          danger: true,
        });
        if (!ok) return;
      }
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
        const target = rooms.find((r) => r.id === updated.roomId);
        if (target) setSelectedFloor(target.floorId ?? "F1");
        setSelectedRoom(updated.roomId);
        setSelectedFurniture(updated.id);
      }
      notify(roomChanged ? `已移动「${updated.name}」到新房间` : `已重命名为「${updated.name}」`);
    } catch (e: any) {
      notify(String(e.message || e), true);
    }
  };

  const recordPlacement = useCallback((record: PlacementRecord) => {
    setUndoStack((prev) => [...prev.slice(-19), record]);
    setRedoStack([]);
  }, []);

  const applyPlacement = useCallback(async (record: PlacementRecord, values: PlacementValues) => {
    if (record.kind === "furniture") {
      if (record.action === "move" && typeof values.x === "number" && typeof values.y === "number") {
        setFurniture((prev) => prev.map((f) => (f.id === record.id ? { ...f, x: values.x!, y: values.y! } : f)));
        await api.moveFurniture(record.id, values.x, values.y);
      } else if (record.action === "rotate" && typeof values.rotation === "number") {
        setFurniture((prev) => prev.map((f) => (f.id === record.id ? { ...f, rotation: values.rotation! } : f)));
        await api.rotateFurniture(record.id, values.rotation);
      }
      return;
    }
    if (record.action === "move") {
      const auto = values.x === null && values.y === null;
      const body: Partial<{ x: number; y: number; free: boolean; auto: boolean; roomId: string }> = auto
        ? { auto: true }
        : { x: values.x ?? 0, y: values.y ?? 0, free: true };
      if (values.roomId) body.roomId = values.roomId;
      setDevices((prev) => prev.map((d) => (d.id === record.id
        ? {
          ...d,
          x: auto ? undefined : (values.x as number),
          y: auto ? undefined : (values.y as number),
          ...(values.roomId ? { roomId: values.roomId } : {}),
        } : d)));
      const res = await api.updateDevice(record.id, body);
      const unbound = res?.unboundFurniture ?? [];
      if (unbound.length) {
        const ids = new Set(unbound.map((item) => item.id));
        setFurniture((prev) => prev.map((f) => (ids.has(f.id) ? { ...f, deviceId: null } : f)));
      }
    } else if (record.action === "rotate" && typeof values.rotation === "number") {
      setDevices((prev) => prev.map((d) => (d.id === record.id ? { ...d, rotation: values.rotation! } : d)));
      await api.updateDevice(record.id, { rotation: values.rotation });
    }
  }, []);

  const onMoveFurniture = async (id: string, x: number, y: number) => {
    const before = furniture.find((f) => f.id === id);
    setFurniture((prev) => prev.map((f) => (f.id === id ? { ...f, x, y } : f)));
    try {
      await api.moveFurniture(id, x, y);
      if (before && (before.x !== x || before.y !== y)) {
        recordPlacement({
          kind: "furniture", action: "move", id, name: before.name,
          before: { x: before.x, y: before.y }, after: { x, y },
        });
      }
    } catch (e: any) {
      if (before) setFurniture((prev) => prev.map((f) => (f.id === id ? before : f)));
      notify(String(e.message || e), true);
    }
  };

  const onMoveDevice = async (id: string, x: number, y: number, roomId?: string) => {
    const before = devices.find((d) => d.id === id);
    if (!before) return;
    const nextRoom = roomId && roomId !== before.roomId ? roomId : undefined;
    const body: Partial<{ x: number; y: number; free: boolean; roomId: string }> = { x, y, free: true };
    if (nextRoom) body.roomId = nextRoom;
    setDevices((prev) => prev.map((d) => (d.id === id ? { ...d, x, y, ...(nextRoom ? { roomId: nextRoom } : {}) } : d)));
    try {
      const res = await api.updateDevice(id, body);
      const unbound = res?.unboundFurniture ?? [];
      if (unbound.length) {
        const ids = new Set(unbound.map((item) => item.id));
        setFurniture((prev) => prev.map((f) => (ids.has(f.id) ? { ...f, deviceId: null } : f)));
        notify(`${before.name} 已换房，并解除与 ${unbound.length} 件家具的绑定`);
      }
      if ((before.x ?? null) !== x || (before.y ?? null) !== y || before.roomId !== (nextRoom ?? before.roomId)) {
        recordPlacement({
          kind: "device", action: "move", id, name: before.name,
          before: { x: before.x ?? null, y: before.y ?? null, roomId: before.roomId },
          after: { x, y, roomId: nextRoom ?? before.roomId },
        });
      }
    } catch (e: any) {
      setDevices((prev) => prev.map((d) => (d.id === id ? before : d)));
      notify(String(e?.message || e), true);
    }
  };

  const onRotateDevice = async (id: string, rotation: number) => {
    const before = devices.find((d) => d.id === id);
    if (!before) return;
    const prevRot = Number(before.rotation ?? 0);
    setDevices((prev) => prev.map((d) => (d.id === id ? { ...d, rotation } : d)));
    try {
      await api.updateDevice(id, { rotation });
      if (prevRot !== rotation) {
        recordPlacement({
          kind: "device", action: "rotate", id, name: before.name,
          before: { rotation: prevRot }, after: { rotation },
        });
      }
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
      if (before.rotation !== rotation) {
        recordPlacement({
          kind: "furniture", action: "rotate", id, name: before.name,
          before: { rotation: before.rotation }, after: { rotation },
        });
      }
    } catch (e: any) {
      setFurniture((prev) => prev.map((f) => (f.id === id ? before : f)));
      notify(String(e?.message || e), true);
    }
  };

  const undoPlacement = async () => {
    if (historyBusy.current || undoStack.length === 0) return;
    const record = undoStack[undoStack.length - 1];
    historyBusy.current = true;
    try {
      await applyPlacement(record, record.before);
      setUndoStack((prev) => prev.slice(0, -1));
      setRedoStack((prev) => [...prev, record]);
      notify(`已撤销「${record.name}」${record.action === "move" ? "移动" : "旋转"}`);
    } catch (e: any) {
      notify(String(e?.message || e), true);
    } finally {
      historyBusy.current = false;
    }
  };

  const redoPlacement = async () => {
    if (historyBusy.current || redoStack.length === 0) return;
    const record = redoStack[redoStack.length - 1];
    historyBusy.current = true;
    try {
      await applyPlacement(record, record.after);
      setRedoStack((prev) => prev.slice(0, -1));
      setUndoStack((prev) => [...prev, record]);
      notify(`已重做「${record.name}」${record.action === "move" ? "移动" : "旋转"}`);
    } catch (e: any) {
      notify(String(e?.message || e), true);
    } finally {
      historyBusy.current = false;
    }
  };
  undoRef.current = () => { void undoPlacement(); };
  redoRef.current = () => { void redoPlacement(); };

  const onAddFurniture = async (typeId: string, roomId: string) => {
    const type = types.find((t) => t.id === typeId);
    if (!type) return;
    try {
      const created = await api.addFurniture({ roomId, typeId, name: type.name });
      setFurniture((prev) => [...prev, created]);
      const target = rooms.find((r) => r.id === roomId);
      if (target) setSelectedFloor(target.floorId ?? "F1");
      setSelectedRoom(roomId);
      setSelectedFurniture(created.id);
      setSelectedDevice(null);
      notify(`已添加「${created.name}」到「${rooms.find((r) => r.id === roomId)?.name ?? roomId}」`);
    } catch (e: any) {
      notify(String(e.message || e), true);
    }
  };

  const onDropFurniture = async (typeId: string, roomId: string, x: number, y: number) => {
    const type = types.find((t) => t.id === typeId);
    if (!type) return;
    try {
      const created = await api.addFurniture({ roomId, typeId, name: type.name, x, y });
      setFurniture((prev) => [...prev, created]);
      const target = rooms.find((r) => r.id === roomId);
      if (target) setSelectedFloor(target.floorId ?? "F1");
      setSelectedRoom(roomId);
      setSelectedFurniture(created.id);
      setSelectedDevice(null);
      notify(`已把「${created.name}」放到「${target?.name ?? roomId}」`);
    } catch (e: any) {
      notify(String(e?.message || e), true);
    }
  };

  const onAddDevice = async (type: string, name: string, roomId: string) => {
    try {
      const created = await api.addDevice({ roomId, type, name: name || undefined });
      setDevices((prev) => [...prev, created]);
      const target = rooms.find((r) => r.id === roomId);
      if (target) setSelectedFloor(target.floorId ?? "F1");
      setSelectedRoom(roomId);
      setSelectedDevice(created.id);
      setSelectedFurniture(null);
      notify(`已添加设备「${created.name}」`);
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
    const ok = await confirmAction({
      title: "删除家具",
      message: `删除家具「${f.name}」？${extra}`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteFurniture(id);
      setFurniture((prev) => prev.filter((x) => x.id !== id));
      setSelectedFurniture(null);
      notify(`已删除「${f.name}」`);
    } catch (e: any) {
      notify(String(e.message || e), true);
    }
  };

  const onEnter3D = () => {
    if (!hasWebGL()) {
      notify("当前浏览器不支持 WebGL，已保持 2D 平面图", true);
      return;
    }
    setView3d(true);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || targetEl?.isContentEditable) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redoRef.current();
        else undoRef.current();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redoRef.current();
        return;
      }
      if (e.key === "Escape") {
        if (manageOpen) { setManageOpen(false); return; }
        if (settingsOpen) { setSettingsOpen(false); return; }
        if (view3d) { setView3d(false); return; }
        setSelectedFurniture(null);
        setSelectedDevice(null);
      }
      if ((e.key === "Delete" || e.key === "Backspace") && selectedFurniture) {
        e.preventDefault();
        void onDeleteFurniture(selectedFurniture);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedFurniture, furniture, view3d, manageOpen, settingsOpen]);

  const logout = () => {
    setToken(null);
    setUser(null);
    setAuthState("required");
    setView("home");
  };

  if (authState === "checking") {
    return <div className="boot"><h1>正在进入你的家…</h1><p className="hint">正在校验登录状态</p></div>;
  }

  if (authState === "required") {
    return (
      <LoginScreen configured={authConfigured}
        onSuccess={async () => {
          try {
            const me = await api.authMe();
            setUser(me);
          } catch {
            setUser({ username: "root", displayName: "管理员", role: "admin" });
          }
          setAuthState("ready");
        }} />
    );
  }

  if (loadError) {
    return (
      <div className="boot">
        <h1>暂时无法连接家中中枢</h1>
        <p>{loadError}</p>
        <p className="hint">请先在 server 目录启动后端服务。</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="boot">
        <h1>正在布置你的家…</h1>
        <p className="hint">读取房间、设备与家具数据</p>
      </div>
    );
  }

  const isAdmin = user?.role === "admin";
  const navItems: { id: View; label: string; admin?: boolean }[] = [
    { id: "home", label: "首页" },
    { id: "rooms", label: "房间" },
    { id: "scenes", label: "场景" },
    { id: "audit", label: "审计日志", admin: true },
  ];

  return (
    <div className="app-shell">
      <header className="topnav">
        <div className="topnav-brand" onClick={() => setView("home")} role="button" tabIndex={0}>
          <div className="brand-mark">⌂</div>
          <div>
            <b>暖居</b>
            <span>智能家居</span>
          </div>
        </div>

        <nav className="topnav-tabs" aria-label="主导航">
          {navItems.filter((item) => !item.admin || isAdmin).map((item) => (
            <button key={item.id} className={view === item.id ? "nav-tab active" : "nav-tab"}
              onClick={() => setView(item.id)}>
              {item.label}
            </button>
          ))}
        </nav>

        <div className="topnav-right">
          <span className={online ? "nav-status online" : "nav-status"}>
            <i /> {online ? "实时在线" : "重连中"}
          </span>
          <ThemeToggle theme={theme} onToggle={() => setTheme(theme === "dark" ? "light" : "dark")} />
          {isAdmin && (
            <>
              <button className="ghost-btn" onClick={() => setManageOpen(true)}>空间管理</button>
              <button className="ghost-btn" onClick={() => setSettingsOpen(true)}>运行配置</button>
            </>
          )}
          <div className="nav-user">
            <span className="nav-avatar">{(user?.displayName ?? "访客").slice(0, 1)}</span>
            <div>
              <b>{user?.displayName ?? "访客"}</b>
              <em>{isAdmin ? `管理员 · ${user?.username ?? "root"}` : `普通用户 · ${user?.username ?? "user"}`}</em>
            </div>
          </div>
          {authRequired && (
            <>
              <button className={user?.usingDefaultPassword ? "ghost-btn warn" : "ghost-btn"}
                onClick={() => setPwdOpen(true)}
                title={user?.usingDefaultPassword ? "当前仍在使用默认口令，点击修改" : "修改登录密码"}>
                {user?.usingDefaultPassword ? "修改默认密码" : "修改密码"}
              </button>
              <button className="ghost-btn" onClick={logout}>退出</button>
            </>
          )}
        </div>
      </header>

      <div className="page-scroll">
        {view === "home" && (
          <HomePage
            user={user}
            scenes={scenes}
            devices={devices}
            online={online}
            busyScene={busyScene}
            outdoor={outdoor}
            onTrigger={(scene) => void onTrigger(scene, undefined)}
            onReload={loadAll}
            notify={notify}
          />
        )}

        {view === "rooms" && (
          <RoomsPage
            allRooms={rooms}
            devices={devices}
            furniture={furniture}
            types={types}
            deviceTypes={deviceTypes}
            openings={openings}
            floors={floors}
            selectedFloor={selectedFloor}
            selectedRoom={selectedRoom}
            selectedDevice={selectedDevice}
            selectedFurniture={selectedFurniture}
            view3d={view3d}
            env={env}
            envHistory={envHistory}
            outdoor={outdoor}
            theme={theme}
            online={online}
            isAdmin={isAdmin}
            pending={pending}
            error={error}
            canRetry={!!retryCommand && retryCommand.deviceId === currentDevice?.id}
            query={query}
            typeFilter={typeFilter}
            searching={searching}
            matchedIds={matchedIds}
            onSelectFloor={onSelectFloor}
            onAddFloor={onAddFloor}
            onDeleteFloor={onDeleteFloor}
            onSelectRoom={setSelectedRoom}
            onSelectDevice={setSelectedDevice}
            onSelectFurniture={setSelectedFurniture}
            onToggle3D={() => setView3d((v) => !v)}
            onEnter3D={onEnter3D}
            onDeleteRoom={onDeleteRoom}
            onApplyTemplate={onApplyTemplate}
            onCarveRoom={onCarveRoom}
            onMoveFurniture={onMoveFurniture}
            onMoveDevice={onMoveDevice}
            onRotateDevice={onRotateDevice}
            onSetFurnitureRotation={onSetFurnitureRotation}
            onBindFurniture={onBindFurniture}
            onUpdateFurniture={onUpdateFurniture}
            onRotateFurniture={onRotateFurniture}
            onDeleteFurniture={onDeleteFurniture}
            onAddFurniture={onAddFurniture}
            onDropFurniture={onDropFurniture}
            onAddDevice={onAddDevice}
            canUndo={undoStack.length > 0}
            canRedo={redoStack.length > 0}
            onUndo={() => undoRef.current()}
            onRedo={() => redoRef.current()}
            notify={notify}
            onCommand={onCommand}
            onRetry={onRetry}
            onReconnect={onReconnect}
            onSimulateSensor={onSimulateSensor}
            setQuery={setQuery}
            setTypeFilter={setTypeFilter}
          />
        )}

        {view === "scenes" && (
          <ScenesPage
            rooms={rooms}
            devices={devices}
            deviceTypes={deviceTypes}
            scenes={scenes}
            customScenes={customScenes}
            onReload={loadAll}
            onTrigger={(scene) => void onTrigger(scene, undefined)}
            notify={notify}
          />
        )}

        {view === "audit" && (isAdmin ? (
          <AuditPage rooms={rooms} notify={notify} />
        ) : (
          <div className="page"><div className="empty-state"><b>仅管理员可以查看审计日志</b></div></div>
        ))}
      </div>

      {overlay && (
        <QuickActionOverlay sceneName={overlay.sceneName} run={overlay.run}
          devices={devices} onDone={() => setOverlay(null)} />
      )}

      {toast && <div className={toast.bad ? "toast bad" : "toast"}>{toast.text}</div>}

      <DialogHost />

      {pwdOpen && (
        <ChangePasswordDialog
          username={user?.username ?? ""}
          usingDefault={!!user?.usingDefaultPassword}
          onClose={() => setPwdOpen(false)}
          onChanged={() => {
            setPwdOpen(false);
            setToken(null);
            setUser(null);
            setAuthState("required");
          }}
        />
      )}

      {manageOpen && isAdmin && (
        <ManageDialog
          rooms={rooms}
          devices={devices}
          furniture={furniture}
          furnitureTypes={types}
          deviceTypes={deviceTypes}
          floors={floors}
          onClose={() => setManageOpen(false)}
          onChanged={loadAll}
          notify={notify}
        />
      )}

      {settingsOpen && isAdmin && (
        <SettingsDialog
          devices={devices}
          onClose={() => setSettingsOpen(false)}
          notify={notify}
          onConfigChanged={refreshAfterConfig}
          onDemoSwitched={onDemoSwitched}
          onOpenAudit={() => { setSettingsOpen(false); setView("audit"); }}
        />
      )}

      {new URLSearchParams(window.location.search).get("perf") === "1" && <PerfMeter />}
    </div>
  );
}
