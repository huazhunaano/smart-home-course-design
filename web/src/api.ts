import type {
  Device,
  DeviceType,
  EnvSample,
  Furniture,
  FurnitureType,
  Result,
  Room,
  Scene,
  SceneRun,
  StateLog,
  Wall,
} from "./types";

const REQUEST_TIMEOUT = 8000;

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
  let res: Response;
  try {
    res = await fetch(path, {
      headers: { "Content-Type": "application/json" },
      ...init,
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
    const msg =
      detail?.detail?.message || detail?.detail?.error || detail?.detail || `HTTP ${res.status}`;
    throw new Error(String(msg));
  }
  return res.json() as Promise<T>;
}

export const api = {
  rooms: () => req<Room[]>("/api/rooms"),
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

  addRoom: (body: { name: string; polygon: number[][]; walls?: Wall[] }) =>
    req<Room>("/api/rooms", { method: "POST", body: JSON.stringify(body) }),
  updateRoom: (id: string, body: Partial<{ name: string; polygon: number[][]; walls: Wall[] }>) =>
    req<Room>(`/api/rooms/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteRoom: (id: string) => req(`/api/rooms/${id}`, { method: "DELETE" }),

  addDevice: (body: { roomId: string; type: string; name?: string }) =>
    req<Device>("/api/devices", { method: "POST", body: JSON.stringify(body) }),
  updateDevice: (id: string, body: Partial<{ name: string; roomId: string }>) =>
    req<Device & { unboundFurniture?: { id: string; name: string }[] }>(
      `/api/devices/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteDevice: (id: string) => req(`/api/devices/${id}`, { method: "DELETE" }),

  addFurnitureType: (body: { name: string; w: number; h: number }) =>
    req<FurnitureType>("/api/furniture-types", { method: "POST", body: JSON.stringify(body) }),
  updateFurnitureType: (id: string, body: Partial<{ name: string; w: number; h: number }>) =>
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
    req<Furniture>(`/api/furniture/${id}`, { method: "PATCH", body: JSON.stringify({ x, y }) }),
  rotateFurniture: (id: string, rotation: number) =>
    req<Furniture>(`/api/furniture/${id}`, { method: "PATCH", body: JSON.stringify({ rotation }) }),
  deleteFurniture: (id: string) => req(`/api/furniture/${id}`, { method: "DELETE" }),
};
