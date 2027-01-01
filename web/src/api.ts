import type {
  AppConfig,
  AuditLogEntry,
  AutomationDecision,
  ClimateDecision,
  ConfigAuditEntry,
  CustomScene,
  DemoCounts,
  Device,
  DeviceType,
  EnvSample,
  Floor,
  Furniture,
  FurnitureType,
  ImportCounts,
  NlParseResult,
  Opening,
  OutdoorWeather,
  Result,
  Room,
  Scene,
  SceneRun,
  StateLog,
  User,
  Wall,
} from "./types";
import { getToken, setToken } from "./auth";

const REQUEST_TIMEOUT = 8000;

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...((init?.headers as Record<string, string>) || {}),
  };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers,
      signal: controller.signal,
    });
  } catch (e: any) {
    if (e?.name === "AbortError") throw new Error("请求超时，请检查后端状态");
    throw e;
  } finally {
    window.clearTimeout(timer);
  }
  if (!res.ok) {
    let detail: any = null;
    try {
      detail = await res.json();
    } catch {
      detail = null;
    }
    if (res.status === 401) {
      setToken(null);
      window.dispatchEvent(new Event("auth:expired"));
    }
    const msg =
      detail?.detail?.message || detail?.detail?.error || detail?.detail || `HTTP ${res.status}`;
    const error = new Error(String(msg)) as Error & { details?: unknown };
    error.details = detail?.detail?.details;
    throw error;
  }
  return res.json() as Promise<T>;
}

export const api = {
  rooms: (floorId?: string) =>
    req<Room[]>("/api/rooms" + (floorId ? `?floor_id=${encodeURIComponent(floorId)}` : "")),
  floors: () => req<Floor[]>("/api/floors"),
  addFloor: (body: { name: string; elevation?: number; id?: string }) =>
    req<Floor>("/api/floors", { method: "POST", body: JSON.stringify(body) }),
  updateFloor: (id: string, body: Partial<{ name: string; sort: number; elevation: number }>) =>
    req<Floor>(`/api/floors/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteFloor: (id: string) => req(`/api/floors/${id}`, { method: "DELETE" }),
  openings: (roomId?: string) =>
    req<Opening[]>("/api/openings" + (roomId ? `?room_id=${encodeURIComponent(roomId)}` : "")),
  addOpening: (body: Omit<Opening, "id"> & { id?: string }) =>
    req<Opening>("/api/openings", { method: "POST", body: JSON.stringify(body) }),
  updateOpening: (id: string, body: Partial<Opening>) =>
    req<Opening>(`/api/openings/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteOpening: (id: string) => req(`/api/openings/${id}`, { method: "DELETE" }),
  applyTemplate: () =>
    req<{ ok: boolean; rooms: number; openings: number; furniture: number }>(
      "/api/floorplans/realistic-template", { method: "POST" }),
  auditLogs: (params: {
    limit?: number; offset?: number; action?: string; actor?: string;
    target_type?: string; q?: string; room_id?: string;
  } = {}) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== "") query.set(key, String(value));
    }
    return req<{ items: AuditLogEntry[]; total: number }>(
      `/api/audit/logs${query.toString() ? `?${query}` : ""}`);
  },
  customScenes: () => req<Record<string, CustomScene>>("/api/custom-scenes"),
  saveCustomScene: (id: string, body: CustomScene) =>
    req<CustomScene & { id: string }>(`/api/custom-scenes/${encodeURIComponent(id)}`, {
      method: "PUT", body: JSON.stringify(body),
    }),
  deleteCustomScene: (id: string) =>
    req(`/api/custom-scenes/${encodeURIComponent(id)}`, { method: "DELETE" }),
  authMe: () => req<User>("/api/auth/me"),
  devices: (roomId?: string) =>
    req<Device[]>("/api/devices" + (roomId ? `?room_id=${roomId}` : "")),
  deviceTypes: () => req<DeviceType[]>("/api/device-types"),
  furniture: (roomId?: string) =>
    req<Furniture[]>("/api/furniture" + (roomId ? `?room_id=${roomId}` : "")),
  furnitureTypes: () => req<FurnitureType[]>("/api/furniture-types"),
  env: (roomId?: string) =>
    req<{ roomId: string; temperature: number; humidity: number; ts: string }>(
      "/api/env/latest" + (roomId ? `?room_id=${roomId}` : "")
    ),
  envHistory: (roomId?: string, limit = 60) =>
    req<EnvSample[]>(
      `/api/env/history?limit=${limit}` + (roomId ? `&room_id=${roomId}` : "")
    ),
  scenes: () => req<Scene[]>("/api/scenes"),
  command: (deviceId: string, capability: string, value: unknown, requestId?: string) =>
    req<Result>(`/api/devices/${deviceId}/commands`, {
      method: "POST",
      body: JSON.stringify({ capability, value, requestId }),
    }),
  reconnect: (deviceId: string) =>
    req<Result>(`/api/devices/${deviceId}/reconnect`, { method: "POST" }),
  stateLogs: (deviceId: string, limit = 20) =>
    req<StateLog[]>(`/api/devices/${deviceId}/state-logs?limit=${limit}`),
  trigger: (sceneId: string, roomId?: string) =>
    req<SceneRun>(
      `/api/scenes/${sceneId}/trigger${roomId ? `?room_id=${encodeURIComponent(roomId)}` : ""}`,
      { method: "POST" }
    ),

  authStatus: () => req<{ required: boolean; configured: boolean }>("/api/auth/status"),
  changePassword: (oldPassword: string, newPassword: string) =>
    req<{ ok: boolean; relogin: boolean }>("/api/auth/change-password", {
      method: "POST", body: JSON.stringify({ oldPassword, newPassword }),
    }),
  login: (username: string, password: string) =>
    req<{ required: boolean; token: string | null; expiresAt: number | null;
          username?: string; displayName?: string; role?: "admin" | "user" }>(
      "/api/auth/login", { method: "POST", body: JSON.stringify({ username, password }) }),
  exportCsv: async (kind: "furniture" | "devices") => {
    const token = getToken();
    const res = await fetch(`/api/export/${kind}.csv`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new Error(`导出失败：HTTP ${res.status}`);
    return res.text();
  },

  weatherOutdoor: (force = false, coords?: { latitude: number; longitude: number } | null) => {
    const params = new URLSearchParams();
    if (force) params.set("force", "true");
    if (coords) {
      params.set("lat", coords.latitude.toFixed(4));
      params.set("lon", coords.longitude.toFixed(4));
    }
    const qs = params.toString();
    return req<OutdoorWeather>(`/api/weather/outdoor${qs ? `?${qs}` : ""}`);
  },
  automationDecisions: (limit = 20) =>
    req<AutomationDecision[]>(`/api/automation/decisions?limit=${limit}`),
  automationTick: (season?: string) =>
    req<{ season: string; decisions: ClimateDecision[]; automation: AutomationDecision[] }>(
      `/api/automation/tick${season ? `?season=${encodeURIComponent(season)}` : ""}`,
      { method: "POST" }),
  simulateSensor: (deviceId: string, patch: Record<string, unknown>) =>
    req<Device>(`/api/devices/${encodeURIComponent(deviceId)}/sensor`, {
      method: "POST", body: JSON.stringify(patch),
    }),
  switchDemo: (mode: "full" | "blank") =>
    req<DemoCounts>("/api/demo/switch", { method: "POST", body: JSON.stringify({ mode }) }),
  nlParse: (text: string) =>
    req<NlParseResult>("/api/nl/parse", { method: "POST", body: JSON.stringify({ text }) }),
  nlExecute: (text: string, confirmed = false) =>
    req<NlParseResult>("/api/nl/execute", {
      method: "POST", body: JSON.stringify({ text, confirmed }),
    }),
  config: () => req<{ config: AppConfig }>("/api/config"),
  updateConfig: (patch: Partial<AppConfig>) =>
    req<{ changed: string[]; config: AppConfig }>("/api/config", {
      method: "PUT",
      body: JSON.stringify(patch),
    }),
  configAudit: (limit = 10) => req<ConfigAuditEntry[]>(`/api/config/audit?limit=${limit}`),
  climateDecisions: (deviceId: string, limit = 10) =>
    req<ClimateDecision[]>(`/api/climate/decisions?device_id=${encodeURIComponent(deviceId)}&limit=${limit}`),

  exportSnapshot: () => req<any>("/api/export"),
  importSnapshot: (data: unknown) =>
    req<ImportCounts & { ok: boolean }>("/api/import", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  importCsv: (kind: string, content: string) =>
    req<ImportCounts & { ok: boolean }>("/api/import/csv", {
      method: "POST",
      body: JSON.stringify({ kind, content }),
    }),

  addRoom: (body: { name: string; polygon: number[][]; walls?: Wall[]; floorId?: string }) =>
    req<Room>("/api/rooms", { method: "POST", body: JSON.stringify(body) }),
  carveRoom: (id: string, body: { name: string; polygon: number[][] }) =>
    req<{ parent: Room; room: Room }>(`/api/rooms/${id}/carve`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateRoom: (id: string, body: Partial<{ name: string; polygon: number[][]; walls: Wall[]; floorId: string }>) =>
    req<Room>(`/api/rooms/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteRoom: (id: string) =>
    req<{ roomId: string; mergedInto?: string | null }>(`/api/rooms/${id}`, { method: "DELETE" }),

  addDevice: (body: { roomId: string; type: string; name?: string }) =>
    req<Device>("/api/devices", { method: "POST", body: JSON.stringify(body) }),
  updateDevice: (id: string, body: Partial<{ name: string; roomId: string; x: number; y: number; rotation: number; free: boolean; auto: boolean }>) =>
    req<Device & { unboundFurniture?: { id: string; name: string }[] }>(
      `/api/devices/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteDevice: (id: string) => req(`/api/devices/${id}`, { method: "DELETE" }),

  addFurnitureType: (body: { name: string; w: number; h: number; icon?: string }) =>
    req<FurnitureType>("/api/furniture-types", { method: "POST", body: JSON.stringify(body) }),
  updateFurnitureType: (id: string, body: Partial<{ name: string; w: number; h: number; icon: string }>) =>
    req<FurnitureType>(`/api/furniture-types/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteFurnitureType: (id: string) =>
    req(`/api/furniture-types/${id}`, { method: "DELETE" }),

  addFurniture: (body: Partial<Furniture> & { roomId: string; typeId: string }) =>
    req<Furniture>("/api/furniture", { method: "POST", body: JSON.stringify(body) }),
  updateFurniture: (id: string, body: Partial<Furniture>) =>
    req<Furniture>(`/api/furniture/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  moveFurniture: (id: string, x: number, y: number) =>
    req<Furniture>(`/api/furniture/${id}`, { method: "PATCH", body: JSON.stringify({ x, y, free: true }) }),
  rotateFurniture: (id: string, rotation: number) =>
    req<Furniture>(`/api/furniture/${id}`, { method: "PATCH", body: JSON.stringify({ rotation, free: true }) }),
  deleteFurniture: (id: string) => req(`/api/furniture/${id}`, { method: "DELETE" }),
};
