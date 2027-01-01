import { useCallback, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { Device, Furniture, FurnitureType, Opening, Room } from "../types";
import {
  bbox, centroid, devicePositions, furnitureFitsRoom, furnitureOverlapsOthers, pointInPolygon,
} from "../layout";

const CM = 0.01; // 平面图单位 cm → 3D 米
const WALL_H = 2.4; // 真实墙高：家具不再穿出墙体，剖切感由“透视墙”实现
const WALL_T = 0.1;
const DOOR_H = 2.0;
const WINDOW_SILL = 0.9;
const WINDOW_TOP = 2.1;

// 温湿度、人体、光照、烟感只提供数据，不做 3D 实体
const SENSOR_TYPES = new Set(["thsensor", "presence", "lux", "smoke"]);

type Mount = "floor" | "table" | "wall" | "center";

type ModelSpec = {
  file: string;
  size: number; // 模型最大边的目标长度（米）
  mount: Mount;
  y?: number; // table / wall / center 的安装高度
  turn?: number; // 模型正面朝向修正（弧度）
};

// 模型来源与许可见 web/public/models/ATTRIBUTION.md
const MODEL_SPECS: Record<string, ModelSpec> = {
  "light-ceiling": { file: "light-ceiling.glb", size: 0.5, mount: "center", y: 2.26 },
  "light-wall": { file: "light-wall.glb", size: 0.34, mount: "wall", y: 1.85 },
  "light-table": { file: "light-table.glb", size: 0.42, mount: "table", y: 0.52 },
  "light-night": { file: "light-wall.glb", size: 0.3, mount: "wall", y: 1.15 },
  ac: { file: "ac.glb", size: 0.95, mount: "wall", y: 1.9 },
  curtain: { file: "curtain.glb", size: 1.05, mount: "wall", y: 1.2 },
  tv: { file: "tv.glb", size: 0.92, mount: "table", y: 0.5 },
  speaker: { file: "speaker.glb", size: 0.34, mount: "floor" },
  purifier: { file: "purifier.glb", size: 0.62, mount: "floor" },
  robot: { file: "robot.glb", size: 0.35, mount: "floor" },
  hood: { file: "hood.glb", size: 0.8, mount: "wall", y: 1.55 },
  dishwasher: { file: "dishwasher.glb", size: 0.85, mount: "floor" },
  ricecooker: { file: "ricecooker.glb", size: 0.32, mount: "table", y: 0.72 },
  fridge: { file: "fridge.glb", size: 1.85, mount: "floor" },
  socket: { file: "socket.glb", size: 0.14, mount: "wall", y: 0.32 },
  waterheater: { file: "waterheater.glb", size: 0.82, mount: "floor" },
  washer: { file: "washer.glb", size: 0.9, mount: "floor" },
  lock: { file: "lock.glb", size: 0.26, mount: "wall", y: 1.05 },
};

const MODEL_BY_TYPE: Record<string, string> = {
  light: "light-ceiling",
  ac: "ac",
  curtain: "curtain",
  tv: "tv",
  speaker: "speaker",
  purifier: "purifier",
  robot: "robot",
  hood: "hood",
  dishwasher: "dishwasher",
  ricecooker: "ricecooker",
  fridge: "fridge",
  socket: "socket",
  waterheater: "waterheater",
  washer: "washer",
  lock: "lock",
};

// 少数灯具有更合适的外观：镜前灯/橱柜灯、床头灯/夜灯
const MODEL_BY_DEVICE: Record<string, string> = {
  "light.bath": "light-wall",
  "light.kitchen": "light-wall",
  "light.master": "light-table",
  "light.elder": "light-night",
};

// ---------- 3D 模型校准（调试模式）----------
// 仅保存“模型显示偏移”，不写入业务数据；键为 furniture:<id> / device:<id>
type DebugOffset = { dx: number; dy: number; dz: number; rot: number };
const DEBUG_OFFSET_ZERO: DebugOffset = { dx: 0, dy: 0, dz: 0, rot: 0 };
const CALIBRATION_KEY = "smarthome_3d_calibration_v1";
const CAMERA_VIEW_KEY = "smarthome_3d_cameras_v1";
type CalibrationMap = Record<string, DebugOffset>;
type StoredView = { position: [number, number, number]; target: [number, number, number] };

function normalizeDebugOffset(raw?: Partial<DebugOffset> | null): DebugOffset {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : 0);
  return { dx: num(raw?.dx), dy: num(raw?.dy), dz: num(raw?.dz), rot: num(raw?.rot) };
}
function hasDebugOffset(off: DebugOffset): boolean {
  return !!(off.dx || off.dy || off.dz || off.rot);
}
function readCalibration(): CalibrationMap {
  try {
    const raw = window.localStorage.getItem(CALIBRATION_KEY);
    if (!raw) return {};
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== "object") return {};
    const out: CalibrationMap = {};
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      if (!key || !value || typeof value !== "object") continue;
      const off = normalizeDebugOffset(value as Partial<DebugOffset>);
      if (hasDebugOffset(off)) out[key] = off;
    }
    return out;
  } catch {
    return {};
  }
}
function saveCalibration(map: CalibrationMap) {
  try { window.localStorage.setItem(CALIBRATION_KEY, JSON.stringify(map)); } catch { /* 存储不可用时仅本次生效 */ }
}
function readStoredViews(): Record<string, StoredView> {
  try {
    const raw = window.localStorage.getItem(CAMERA_VIEW_KEY);
    if (!raw) return {};
    const data: unknown = JSON.parse(raw);
    return data && typeof data === "object" ? data as Record<string, StoredView> : {};
  } catch {
    return {};
  }
}
function validVec3(v: unknown): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n));
}
function pickStoredView(views: Record<string, StoredView>, floorId: string | undefined): StoredView | null {
  if (!floorId) return null;
  const item = views[floorId];
  if (!item || !validVec3(item.position) || !validVec3(item.target)) return null;
  const dist = Math.hypot(item.position[0] - item.target[0], item.position[1] - item.target[1],
    item.position[2] - item.target[2]);
  return dist > 0.3 && dist < 120 ? item : null;
}
function writeStoredView(floorId: string | undefined, position: THREE.Vector3, target: THREE.Vector3) {
  if (!floorId) return;
  try {
    const views = readStoredViews();
    views[floorId] = {
      position: [position.x, position.y, position.z],
      target: [target.x, target.y, target.z],
    };
    window.localStorage.setItem(CAMERA_VIEW_KEY, JSON.stringify(views));
  } catch { /* ignore */ }
}

const MODEL_BASE = `${import.meta.env.BASE_URL}models/devices/`;
const gltfLoader = new GLTFLoader();
const modelCache = new Map<string, Promise<THREE.Group>>();

function loadDeviceModel(file: string): Promise<THREE.Group> {
  let cached = modelCache.get(file);
  if (!cached) {
    cached = gltfLoader.loadAsync(MODEL_BASE + file)
      .then((gltf) => gltf.scene)
      .catch((err) => {
        modelCache.delete(file);
        throw err;
      });
    modelCache.set(file, cached);
  }
  return cached;
}

// 键为家具类型 icon 标识（与后端 FurnitureType.icon 一致）；未命中时回退按 typeId 查找
const FURNITURE_MODEL_BY_ICON: Record<string, string> = {
  sofa: "sofa.glb",
  bed_double: "bed-double.glb",
  bed_single: "bed-single.glb",
  wardrobe: "wardrobe.glb",
  dining_table: "dining-table.glb",
  tv_cabinet: "tv-cabinet.glb",
  desk: "desk.glb",
  nightstand: "nightstand.glb",
};
// 家具高度（米）：取模型原生高度作为占位盒与桌面设备高度的估算值；
// 加载后按“足迹等比缩放”计算真实高度，不再纵向拉伸，比例与墙体（2.4m）关系准确
const FURNITURE_H: Record<string, number> = {
  sofa: 0.48,
  bed_double: 0.98,
  bed_single: 0.92,
  wardrobe: 1.72,
  dining_table: 0.66,
  tv_cabinet: 0.33,
  desk: 0.68,
  nightstand: 0.33,
};
const PROP_BASE = `${import.meta.env.BASE_URL}models/furniture/`;
const propModelCache = new Map<string, Promise<THREE.Group>>();
/** 家具、门、窗等沙盘道具模型加载（含缓存） */
function loadPropModel(file: string): Promise<THREE.Group> {
  let cached = propModelCache.get(file);
  if (!cached) {
    cached = gltfLoader.loadAsync(PROP_BASE + file)
      .then((gltf) => gltf.scene)
      .catch((err) => {
        propModelCache.delete(file);
        throw err;
      });
    propModelCache.set(file, cached);
  }
  return cached;
}

function furnitureModelFile(type: FurnitureType | undefined): { key: string; file: string } | null {
  const icon = type?.icon;
  const byIcon = icon ? FURNITURE_MODEL_BY_ICON[icon] : undefined;
  if (byIcon) return { key: icon as string, file: byIcon };
  const byId = type ? FURNITURE_MODEL_BY_ICON[type.id] : undefined;
  return byId ? { key: type!.id, file: byId } : null;
}

// 墙面安装：把设备点吸附到最近的墙，并朝房间中心
function wallAnchor(room: Room, xCm: number, yCm: number, inset = 0.18) {
  const poly = room.polygon;
  const px = wx(xCm);
  const pz = wz(yCm);
  let bestX = px;
  let bestZ = pz;
  let bestD2 = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ax = wx(a[0]);
    const az = wz(a[1]);
    const bx = wx(b[0]);
    const bz = wz(b[1]);
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2));
    const qx = ax + t * dx;
    const qz = az + t * dz;
    const d2 = (qx - px) ** 2 + (qz - pz) ** 2;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestX = qx;
      bestZ = qz;
    }
  }
  const [ccx, ccy] = centroid(poly);
  let nx = wx(ccx) - bestX;
  let nz = wz(ccy) - bestZ;
  const len = Math.hypot(nx, nz) || 1;
  nx /= len;
  nz /= len;
  return { x: bestX + nx * inset, z: bestZ + nz * inset, rot: Math.atan2(nx, nz) };
}

type LayoutHint =
  | { kind: "centroid" }
  | { kind: "furniture"; typeId: string }
  | { kind: "wall"; side: "north" | "south" | "west" | "east"; along: number };

// 3D 场景中的设备落位：灯具居中、家具设备跟随家具、墙装/大家电贴墙
const DEVICE_LAYOUT: Record<string, LayoutHint> = {
  "light.entry": { kind: "centroid" },
  "light.living": { kind: "centroid" },
  "light.second": { kind: "centroid" },
  "light.dining": { kind: "furniture", typeId: "dining_table" },
  "light.bath": { kind: "furniture", typeId: "desk" },
  "light.kitchen": { kind: "furniture", typeId: "desk" },
  "light.elder": { kind: "wall", side: "north", along: 0.25 },
  "ac.living": { kind: "wall", side: "west", along: 0.65 },
  "ac.master": { kind: "wall", side: "south", along: 0.5 },
  "ac.second": { kind: "wall", side: "east", along: 0.5 },
  "ac.elder": { kind: "wall", side: "north", along: 0.5 },
  "curtain.living": { kind: "wall", side: "north", along: 0.62 },
  "curtain.master": { kind: "wall", side: "west", along: 0.58 },
  "curtain.balcony": { kind: "wall", side: "south", along: 0.5 },
  "lock.entry": { kind: "wall", side: "north", along: 0.5 },
  "hood.kitchen": { kind: "wall", side: "east", along: 0.6 },
  "fridge.kitchen": { kind: "wall", side: "east", along: 0.15 },
  "dishwasher.kitchen": { kind: "wall", side: "south", along: 0.27 },
  "washer.balcony": { kind: "wall", side: "east", along: 0.31 },
  "waterheater.bath": { kind: "wall", side: "south", along: 0.8 },
  "purifier.living": { kind: "wall", side: "west", along: 0.92 },
  "speaker.living": { kind: "wall", side: "west", along: 0.25 },
  "socket.kitchen.1": { kind: "wall", side: "south", along: 0.32 },
  "socket.kitchen.2": { kind: "wall", side: "south", along: 0.82 },
  "socket.balcony": { kind: "wall", side: "east", along: 0.81 },
};

function modelFor(device: Device) {
  // 优先使用服务端下发的 model（新增设备类型只要登记 model 即可渲染，无需改前端）
  if (device.model && MODEL_SPECS[device.model]) {
    return { kind: device.model, spec: MODEL_SPECS[device.model] };
  }
  const kind = MODEL_BY_DEVICE[device.id] ?? MODEL_BY_TYPE[device.type];
  return { kind, spec: kind ? MODEL_SPECS[kind] : undefined };
}

function hintPoint(
  hint: LayoutHint | undefined,
  room: Room,
  furniture: Furniture[],
  types: FurnitureType[],
  fallback: [number, number],
): [number, number] {
  if (!hint) return fallback;
  if (hint.kind === "centroid") return centroid(room.polygon);
  if (hint.kind === "furniture") {
    const f = furniture.find((item) => item.roomId === room.id && item.typeId === hint.typeId);
    if (!f) return fallback;
    const t = types.find((item) => item.id === f.typeId);
    return [f.x + (t?.w ?? 60) / 2, f.y + (t?.h ?? 60) / 2];
  }
  const b = bbox(room.polygon);
  const x = b.x1 + (b.x2 - b.x1) * hint.along;
  const y = b.y1 + (b.y2 - b.y1) * hint.along;
  if (hint.side === "north") return [x, b.y1];
  if (hint.side === "south") return [x, b.y2];
  if (hint.side === "west") return [b.x1, y];
  return [b.x2, y];
}

function resolveDeviceAnchor(
  device: Device,
  room: Room,
  furniture: Furniture[],
  types: FurnitureType[],
  fallback: [number, number],
  spec: ModelSpec | undefined,
) {
  if (typeof device.x === "number" && typeof device.y === "number") {
    const x = wx(device.x);
    const z = wz(device.y);
    // 自由拖动后的设备保留落点；壁挂与落地家电朝向房间中心，避免背对/侧对房间
    if (spec && (spec.mount === "wall" || spec.mount === "floor")) {
      const [rcx, rcy] = centroid(room.polygon);
      const nx = wx(rcx) - x;
      const nz = wz(rcy) - z;
      const len = Math.hypot(nx, nz);
      if (len > 0.05) return { x, z, rot: Math.atan2(nx / len, nz / len) };
    }
    return { x, z, rot: 0 };
  }
  const hint = DEVICE_LAYOUT[device.id];
  let [px, py] = hintPoint(hint, room, furniture, types, fallback);
  if (!spec) return { x: wx(px), z: wz(py), rot: 0 };
  // 未单独登记布局的设备按挂载方式自动归位：吸顶灯居中、落地家电靠墙、机器人留在房间中部
  if (!hint && spec.mount === "center") {
    [px, py] = centroid(room.polygon);
  }
  const wallHugging = spec.mount === "wall"
    || (spec.mount === "floor" && (hint?.kind === "wall" || (!hint && device.type !== "robot")));
  if (wallHugging) {
    const inset = spec.mount === "floor"
      ? Math.max(0.18, Math.min(0.34, spec.size * 0.25))
      : 0.18;
    return { ...wallAnchor(room, px, py, inset), wallInset: inset };
  }
  if (!hint && spec.mount === "floor") {
    [px, py] = centroid(room.polygon);
  }
  return { x: wx(px), z: wz(py), rot: 0 };
}

/** 设备锚点最近的房间墙段（平面图 cm）：t 为沿墙参数 */
function nearestWallSegment(room: Room, px: number, py: number) {
  let best: {
    x1: number; y1: number; x2: number; y2: number;
    ux: number; uy: number; lenCm: number; t: number;
  } | null = null;
  let bestD = Infinity;
  const poly = room.polygon;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy || 1;
    const t = Math.min(Math.max(((px - x1) * dx + (py - y1) * dy) / len2, 0), 1);
    const qx = x1 + t * dx;
    const qy = y1 + t * dy;
    const d = Math.hypot(px - qx, py - qy);
    if (d < bestD) {
      bestD = d;
      const len = Math.sqrt(len2);
      best = { x1, y1, x2, y2, ux: dx / len, uy: dy / len, lenCm: len, t: t * len };
    }
  }
  return best;
}

function furnitureTopY(device: Device, furniture: Furniture[], types: FurnitureType[]): number | undefined {
  const bound = furniture.find((item) => item.deviceId === device.id);
  if (!bound) return undefined;
  if (typeof device.x === "number" && typeof device.y === "number") {
    const t = types.find((item) => item.id === bound.typeId);
    const w = t?.w ?? 60;
    const h = t?.h ?? 60;
    if (device.x < bound.x || device.x > bound.x + w ||
        device.y < bound.y || device.y > bound.y + h) {
      return undefined;
    }
  }
  const t = types.find((item) => item.id === bound.typeId);
  return FURNITURE_H[t?.icon ?? bound.typeId] ?? 0.65;
}

type DragObject = { obj: THREE.Object3D; x: number; z: number };

type DragSession = {
  kind: "furniture" | "device";
  id: string;
  room: Room;
  startClientX: number;
  startClientY: number;
  startPoint: THREE.Vector3;
  moved: boolean;
  objects: DragObject[];
  originX: number;
  originY: number;
  widthCm: number;
  heightCm: number;
  rotation: number;
  lastX: number;
  lastY: number;
  blockedNotified?: boolean;
};

function normalizeAngle(value: number): number {
  return ((Math.round(value) % 360) + 360) % 360;
}

function markerObjects(
  id: string,
  markers: Map<string, Marker>,
  points: Map<string, THREE.PointLight>,
  effects: Map<string, LampGlow>,
): DragObject[] {
  const out: DragObject[] = [];
  const marker = markers.get(id);
  if (marker) {
    for (const obj of [marker.model, marker.ball, marker.pole, marker.hit, marker.ring, marker.halo]) {
      if (obj) out.push({ obj, x: obj.position.x, z: obj.position.z });
    }
  }
  const light = points.get(id);
  if (light) out.push({ obj: light, x: light.position.x, z: light.position.z });
  const glow = effects.get(id);
  if (glow) {
    for (const obj of [glow.glow, glow.beam]) {
      if (obj) out.push({ obj, x: obj.position.x, z: obj.position.z });
    }
  }
  return out;
}

const STATE_CN: Record<string, string> = {
  brightness: "亮度",
  colorTemp: "色温",
  lockState: "门锁",
  mode: "模式",
  targetTemp: "目标温度",
  fanSpeed: "风速",
  position: "开合度",
  volume: "音量",
  fridgeTemp: "冷藏",
  freezerTemp: "冷冻",
  waterTemp: "水温",
  heaterMode: "加热",
  temperature: "温度",
  humidity: "湿度",
  presence: "有人",
  lux: "照度",
  smoke: "烟雾",
  pm25: "PM2.5",
  battery: "电量",
  remainingTime: "剩余",
  powerConsumption: "功率",
  currentTemp: "室温",
};

type Props = {
  rooms: Room[];
  devices: Device[];
  furniture: Furniture[];
  types: FurnitureType[];
  openings?: Opening[];
  selectedRoom: string | null;
  selectedDevice: string | null;
  selectedFurniture: string | null;
  onSelectRoom: (id: string) => void;
  onSelectDevice: (id: string) => void;
  onSelectFurniture: (id: string) => void;
  onMoveFurniture: (id: string, x: number, y: number) => void | Promise<void>;
  onMoveDevice: (id: string, x: number, y: number, roomId?: string) => void | Promise<void>;
  onRotateFurniture: (id: string, rotation: number) => void | Promise<void>;
  onRotateDevice: (id: string, rotation: number) => void | Promise<void>;
  /** 当前楼层 id：用于按楼层记忆 3D 相机视角 */
  floorId?: string;
  /** 交互被约束拒绝时的提示（如越界、重叠、旋转无效） */
  onNotice?: (text: string, bad?: boolean) => void;
  onExit: () => void;
};

type RoomVisual = {
  mat: THREE.MeshStandardMaterial;
  outlineMat: THREE.LineBasicMaterial;
};

type DebugPart = { obj: THREE.Object3D; x: number; y: number; z: number; followsY: boolean };

type Marker = {
  ball: THREE.Mesh;
  pole: THREE.Mesh;
  hit: THREE.Mesh;
  ring: THREE.Mesh;
  halo: THREE.Mesh;
  roomId: string;
  model?: THREE.Group;
  /** 校准/原地同步用的基准位置（不含调试偏移） */
  debugParts?: DebugPart[];
  debugRotBase?: number;
};

type LampGlow = { glow: THREE.Sprite; beam: THREE.Mesh | null; beamMat: THREE.MeshBasicMaterial | null };
let lampGlowTexture: THREE.Texture | null = null;
function getLampGlowTexture(): THREE.Texture {
  if (lampGlowTexture) return lampGlowTexture;
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.18, "rgba(255,255,255,0.95)");
    g.addColorStop(0.45, "rgba(255,255,255,0.35)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  lampGlowTexture = tex;
  return tex;
}
const LIGHT_POINT_MAX = 16;
const LIGHT_WARM = new THREE.Color(0xffb26b);
const LIGHT_COOL = new THREE.Color(0xeaf3ff);
const NIGHT_SKY = new THREE.Color(0x0b1220);
const SUNSET_SKY = new THREE.Color(0xf29b62);
const DAY_HEMI = new THREE.Color(0xfff8ec);
const NIGHT_HEMI = new THREE.Color(0x5d74a8);
const DAY_GROUND = new THREE.Color(0xa79d8c);
const NIGHT_GROUND = new THREE.Color(0x1b2438);
const SUNSET_COLOR = new THREE.Color(0xff9a5a);
const SUN_NOON_COLOR = new THREE.Color(0xfff3df);
const MOON_COLOR = new THREE.Color(0x9ab6ff);

function currentTimeOfDay(): number {
  const d = new Date();
  return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
}

function formatClock(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  const hh = Math.floor(h);
  const mm = Math.floor((h - hh) * 60);
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function formatClockSeconds(hour: number): string {
  const total = Math.floor((((hour % 24) + 24) % 24) * 3600);
  const hh = Math.floor(total / 3600);
  const mm = Math.floor((total % 3600) / 60);
  const ss = total % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

/** 实时同步开启时每秒刷新显示的时钟（不影响父组件的 3D 渲染与光照计算） */
function LiveClock({ liveSync, timeOfDay }: { liveSync: boolean; timeOfDay: number }) {
  const [now, setNow] = useState(() => currentTimeOfDay());
  useEffect(() => {
    if (!liveSync) return;
    setNow(currentTimeOfDay());
    const id = window.setInterval(() => setNow(currentTimeOfDay()), 1000);
    return () => window.clearInterval(id);
  }, [liveSync]);
  return <b>{liveSync ? formatClockSeconds(now) : formatClock(timeOfDay)}</b>;
}

function daylightState(hour: number) {
  const h = ((hour % 24) + 24) % 24;
  const sunEl = Math.sin(((h - 6) / 12) * Math.PI);
  const raw = Math.min(1, Math.max(0, (sunEl + 0.10) / 0.32));
  const day = raw * raw * (3 - 2 * raw);
  const night = 1 - day;
  const twilight = Math.max(0, 1 - Math.abs(sunEl) / 0.32);
  return { h, sunEl, day, night, twilight };
}

function lightLevel(device: Device): number {
  if (device.type !== "light" || device.state?.online === false || device.state?.power !== true) return 0;
  const raw = Number(device.state?.brightness ?? 0);
  if (!Number.isFinite(raw) || raw <= 0) return 0.8;
  return Math.min(1, Math.max(0, raw / 100));
}

type SunAnchor = { x: number; z: number; span: number };

type SceneLighting = {
  devices: Device[];
  hemi: THREE.HemisphereLight | null;
  sun: THREE.DirectionalLight | null;
  points: Map<string, THREE.PointLight>;
  markers: Map<string, Marker>;
  hour: number;
  scene: THREE.Scene | null;
  sunAnchor: SunAnchor | null;
  dayBg: THREE.Color | null;
  effects: Map<string, LampGlow> | null;
};

// 每秒实时同步时会被反复调用，复用临时 Color 避免持续分配
const scratchLightColor = new THREE.Color();
const scratchBackground = new THREE.Color();

function applySceneLighting(state: SceneLighting) {
  const { devices, hemi, sun, points, markers, hour, scene, sunAnchor, dayBg, effects } = state;
  const lights = devices.filter((d) => d.type === "light");
  let total = 0;
  for (const d of lights) {
    const level = lightLevel(d);
    const shaped = level <= 0 ? 0 : Math.pow(level, 1.6);
    total += shaped;
    const cct = Number(d.state?.colorTemp ?? 4000);
    const mix = Math.min(1, Math.max(0, (cct - 2700) / 3800));
    const lightColor = scratchLightColor.copy(LIGHT_WARM).lerp(LIGHT_COOL, mix);
    const point = points.get(d.id);
    if (point) {
      point.intensity = shaped * LIGHT_POINT_MAX;
      point.visible = level > 0;
      // 未点亮（或亮度映射后为 0）的灯不参与阴影渲染，减少阴影通道开销
      const castShadow = shaped > 0.001;
      if (point.castShadow !== castShadow) point.castShadow = castShadow;
      point.color.copy(lightColor);
    }
    const effect = effects?.get(d.id);
    if (effect) {
      const gm = effect.glow.material as THREE.SpriteMaterial;
      gm.color.copy(lightColor);
      gm.opacity = shaped > 0 ? Math.min(0.95, 0.16 + shaped * 0.85) : 0;
      effect.glow.visible = shaped > 0;
      effect.glow.scale.setScalar(0.45 + shaped * 0.95);
      if (effect.beam && effect.beamMat) {
        effect.beamMat.color.copy(lightColor);
        effect.beamMat.opacity = shaped * 0.12;
        effect.beam.visible = shaped > 0.01;
      }
    }
    const marker = markers.get(d.id);
    if (marker) {
      const material = marker.ball.material as THREE.MeshStandardMaterial;
      material.emissiveIntensity = level > 0 ? 0.12 + Math.pow(level, 1.4) * 1.25 : 0;
    }
  }
  const factor = Math.min(1, total / 3);
  const { h, sunEl, day, night, twilight } = daylightState(hour);
  if (hemi) {
    hemi.color.copy(NIGHT_HEMI).lerp(DAY_HEMI, day);
    if (twilight > 0.01) hemi.color.lerp(SUNSET_SKY, twilight * 0.18);
    hemi.groundColor.copy(NIGHT_GROUND).lerp(DAY_GROUND, day);
    hemi.intensity = 0.14 + day * 1.18 + night * 0.06 + factor * (0.65 + night * 1.25);
  }
  if (sun) {
    if (sunEl > -0.12) {
      const t = (h - 6) / 12;
      const sunHeight = Math.max(0, Math.sin(Math.min(1, Math.max(0, t)) * Math.PI));
      sun.color.copy(SUNSET_COLOR).lerp(SUN_NOON_COLOR, Math.min(1, sunHeight * 1.5));
      sun.intensity = day * (2.0 + factor * 0.65) + twilight * 0.12;
      if (sunAnchor) {
        const angle = Math.PI * Math.min(1, Math.max(0, t));
        sun.position.set(
          sunAnchor.x + Math.cos(angle) * sunAnchor.span * 0.95,
          0.35 + Math.max(0.06, sunHeight) * sunAnchor.span * 1.25,
          sunAnchor.z + sunAnchor.span * 0.35,
        );
      }
    } else {
      const moonEl = Math.min(1, Math.max(0.15, -sunEl));
      sun.color.copy(MOON_COLOR);
      sun.intensity = 0.10 + 0.22 * moonEl + factor * 0.04;
      if (sunAnchor) {
        const angle = Math.PI * 1.35 + (h / 24) * Math.PI * 0.6;
        sun.position.set(
          sunAnchor.x + Math.cos(angle) * sunAnchor.span * 0.8,
          0.4 + moonEl * sunAnchor.span * 0.95,
          sunAnchor.z + Math.sin(angle) * sunAnchor.span * 0.45,
        );
      }
    }
    if (sunAnchor) {
      sun.target.position.set(sunAnchor.x, 0, sunAnchor.z);
      sun.target.updateMatrixWorld();
    }
  }
  if (scene) {
    if (dayBg) {
      scratchBackground.copy(NIGHT_SKY).lerp(dayBg, day);
      if (twilight > 0.01) scratchBackground.lerp(SUNSET_SKY, twilight * 0.35);
      if (scene.background instanceof THREE.Color) {
        scene.background.copy(scratchBackground);
      } else {
        scene.background = scratchBackground.clone();
      }
    }
    scene.environmentIntensity = 0.16 + day * 0.95 + factor * 0.35;
  }
}

const wx = (cm: number) => cm * CM;
const wz = (cm: number) => -cm * CM;
const canRender = (d: Device) => d.capabilities.length > 0 && !SENSOR_TYPES.has(d.type);

function stateSummary(d: Device) {
  const rows: { k: string; v: string }[] = [];
  for (const [k, v] of Object.entries(d.state ?? {})) {
    if (k === "power" || !(k in STATE_CN)) continue;
    if (v === null || v === undefined || typeof v === "object") continue;
    rows.push({ k: STATE_CN[k], v: String(v) });
    if (rows.length >= 4) break;
  }
  return rows;
}

function cssColor(name: string, fallback: number): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (!raw) return fallback;
  const hex = raw.match(/^#([0-9a-fA-F]{6})$/);
  if (hex) return parseInt(hex[1], 16);
  const rgb = raw.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (rgb) return (Number(rgb[1]) << 16) | (Number(rgb[2]) << 8) | Number(rgb[3]);
  return fallback;
}

type Label = {
  el: HTMLDivElement;
  pos: THREE.Vector3;
  roomId: string;
  w: number;
  h: number;
  area: number;
};

export function Scene3D(props: Props) {
  const { rooms, devices, furniture, types, openings = [], selectedRoom, selectedDevice, selectedFurniture, onExit } = props;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const labelsHostRef = useRef<HTMLDivElement | null>(null);
  const resetRef = useRef<() => void>(() => {});
  const presetRef = useRef<((kind: "orbit" | "top") => void) | null>(null);
  const markers = useRef(new Map<string, Marker>());
  const roomVisuals = useRef(new Map<string, RoomVisual>());
  const furnitureMeshes = useRef(new Map<string, THREE.Object3D>());
  const viewRef = useRef<{ position: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const lightPointsRef = useRef(new Map<string, THREE.PointLight>());
  const lightEffectsRef = useRef(new Map<string, LampGlow>());
  const hemiLightRef = useRef<THREE.HemisphereLight | null>(null);
  const sunLightRef = useRef<THREE.DirectionalLight | null>(null);
  const labels = useRef<Label[]>([]);
  const selectedRef = useRef(selectedDevice);
  selectedRef.current = selectedDevice;
  const [draftAngle, setDraftAngle] = useState<number | null>(null);
  // HUD 模式：auto=选中对象时自动展开，open/collapsed 为用户手动指定
  const [hudMode, setHudMode] = useState<"auto" | "open" | "collapsed">("auto");
  const [timeOfDay, setTimeOfDay] = useState<number>(() => currentTimeOfDay());
  const [liveSync, setLiveSync] = useState(true);
  const timeRef = useRef(timeOfDay);
  timeRef.current = timeOfDay;
  // 调试模式：模型显示偏移校准（仅保存在本机 localStorage，不写业务数据）
  const [debugMode, setDebugMode] = useState(false);
  const [debugStep, setDebugStep] = useState(1);
  const [calibration, setCalibration] = useState<CalibrationMap>(() => readCalibration());
  const [copyTip, setCopyTip] = useState("");
  const calibrationRef = useRef(calibration);
  calibrationRef.current = calibration;
  const debugModeRef = useRef(debugMode);
  debugModeRef.current = debugMode;
  const debugRegistryRef = useRef(new Map<string, (off: DebugOffset) => void>());
  const syncTransformsRef = useRef<(() => void) | null>(null);
  const lastBuiltFloorRef = useRef<string | null>(null);
  const latestRef = useRef({ rooms, devices, furniture, types, openings });
  latestRef.current = { rooms, devices, furniture, types, openings };
  const sceneRef = useRef<THREE.Scene | null>(null);
  const sunAnchorRef = useRef<{ x: number; z: number; span: number } | null>(null);
  const dayBgRef = useRef<THREE.Color>(new THREE.Color(0xf6f6f6));
  const callbacks = useRef({
    onSelectRoom: props.onSelectRoom,
    onSelectDevice: props.onSelectDevice,
    onSelectFurniture: props.onSelectFurniture,
    onMoveFurniture: props.onMoveFurniture,
    onMoveDevice: props.onMoveDevice,
    onNotice: props.onNotice,
  });
  callbacks.current = {
    onSelectRoom: props.onSelectRoom,
    onSelectDevice: props.onSelectDevice,
    onSelectFurniture: props.onSelectFurniture,
    onMoveFurniture: props.onMoveFurniture,
    onMoveDevice: props.onMoveDevice,
    onNotice: props.onNotice,
  };

  // 校准偏移的统一提交：内存基线 + localStorage + 实时应用（无需重建场景）
  const setOffsetFor = useCallback((key: string, next: DebugOffset) => {
    const clean = normalizeDebugOffset(next);
    const map: CalibrationMap = { ...calibrationRef.current };
    if (hasDebugOffset(clean)) map[key] = clean; else delete map[key];
    calibrationRef.current = map;
    saveCalibration(map);
    setCalibration(map);
    debugRegistryRef.current.get(key)?.(clean);
  }, []);

  const resetOffsets = useCallback((key?: string) => {
    if (key) {
      setOffsetFor(key, DEBUG_OFFSET_ZERO);
      return;
    }
    calibrationRef.current = {};
    saveCalibration({});
    setCalibration({});
    for (const apply of debugRegistryRef.current.values()) apply(DEBUG_OFFSET_ZERO);
  }, [setOffsetFor]);

  const roomSig = rooms.map((r) =>
    `${r.id}:${r.name}:${r.polygon.map((p) => p.join(",")).join(";")}:` +
    `${(r.walls ?? []).map((w) => w.join(",")).join(";")}`).join("|");
  // 位置/朝向变化不写入签名（由 syncTransforms 原地更新，避免每次拖动/旋转都重建整个场景）；
  // 窗帘的落位依赖最近窗户，仍随坐标变化重建
  const deviceSig = devices.map((d) => `${d.id}:${d.roomId}:${d.type}` +
    (d.type === "curtain" ? `:${d.x ?? ""}:${d.y ?? ""}:${d.rotation ?? ""}` : "")).join("|");
  const furnitureSig = furniture.map((f) =>
    `${f.id}:${f.roomId}:${f.typeId}:${f.deviceId ?? ""}`).join("|");
  const typeSig = types.map((t) => `${t.id}:${t.w}:${t.h}`).join("|");
  const openingSig = openings.map((o) => `${o.id}:${o.roomId}:${o.kind}:${o.x1}:${o.y1}:${o.x2}:${o.y2}:${o.swing}`).join("|");

  useEffect(() => {
    const host = hostRef.current;
    if (!host || rooms.length === 0) return;

    debugRegistryRef.current.clear();
    const registerDebug = (key: string, apply: (off: DebugOffset) => void) => {
      debugRegistryRef.current.set(key, apply);
      apply(normalizeDebugOffset(calibrationRef.current[key]));
    };

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(cssColor("--scene-bg", 0xf6f6f6));
    sceneRef.current = scene;
    dayBgRef.current = new THREE.Color(cssColor("--scene-bg", 0xf6f6f6));

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      host.innerHTML = '<p class="scene3d-fallback">当前浏览器不支持 WebGL，无法显示 3D 视图。</p>';
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    host.appendChild(renderer.domElement);
    // WebGL 上下文丢失：给出明确提示，恢复后继续渲染（不再静默黑屏）
    const contextLostTip = document.createElement("p");
    contextLostTip.className = "scene3d-fallback scene3d-context-tip";
    contextLostTip.textContent = "3D 渲染上下文丢失，正在尝试恢复…";
    contextLostTip.style.display = "none";
    host.appendChild(contextLostTip);
    const onContextLost = (ev: Event) => {
      ev.preventDefault();
      contextLostTip.style.display = "block";
    };
    const onContextRestored = () => {
      contextLostTip.style.display = "none";
    };
    renderer.domElement.addEventListener("webglcontextlost", onContextLost, false);
    renderer.domElement.addEventListener("webglcontextrestored", onContextRestored, false);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnvironment = new RoomEnvironment();
    const envRT = pmrem.fromScene(roomEnvironment, 0.04);
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.6;
    pmrem.dispose();
    const disposeRoomEnv = (roomEnvironment as unknown as { dispose?: () => void }).dispose;
    if (disposeRoomEnv) disposeRoomEnv.call(roomEnvironment);
    let disposed = false;

    const points = rooms.flatMap((r) => r.polygon);
    const xs = points.map((p) => wx(p[0]));
    const zs = points.map((p) => wz(p[1]));
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minZ = Math.min(...zs);
    const maxZ = Math.max(...zs);
    const centerX = (minX + maxX) / 2;
    const centerZ = (minZ + maxZ) / 2;
    const span = Math.max(maxX - minX, maxZ - minZ, 4);

    const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 300);
    const target = new THREE.Vector3(centerX, 0.45, centerZ);
    const dist = span * 1.08 + 1.2;
    const home = target.clone().add(
      new THREE.Vector3(0.78, 1.05, 0.92).normalize().multiplyScalar(dist));
    home.y = Math.max(home.y, span * 0.5);
    camera.position.copy(home);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(target);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 2.2;
    controls.maxDistance = dist * 2;
    controls.maxPolarAngle = Math.PI / 2.12;
    // 视角恢复：同一楼层的数据重建沿用当前相机；切换楼层/刷新则读取该楼层上次保存的视角
    const floorId = props.floorId;
    const sameFloorView = lastBuiltFloorRef.current === floorId ? viewRef.current : null;
    if (sameFloorView) {
      camera.position.copy(sameFloorView.position);
      controls.target.copy(sameFloorView.target);
    } else {
      const stored = pickStoredView(readStoredViews(), floorId);
      if (stored) {
        camera.position.fromArray(stored.position);
        controls.target.fromArray(stored.target);
      }
    }
    lastBuiltFloorRef.current = floorId ?? null;
    controls.update();
    const persistView = () => writeStoredView(floorId, camera.position, controls.target);
    controls.addEventListener("end", persistView);
    // 视角预设：环视（默认）与俯视
    presetRef.current = (kind) => {
      if (kind === "top") {
        // 南侧高角度俯瞰：屏幕方向与 2D 平面图一致（北在上、东在右）
        camera.position.set(
          target.x,
          Math.max(span * 0.85, dist * 0.9),
          target.z + Math.max(2.2, span * 0.42),
        );
      } else {
        camera.position.copy(home);
      }
      controls.target.copy(target);
      controls.update();
      viewRef.current = { position: camera.position.clone(), target: controls.target.clone() };
      persistView();
    };

    const hemi = new THREE.HemisphereLight(
      cssColor("--scene-light", 0xffffff), cssColor("--scene-ground-light", 0xe0e0e0), 1.45);
    hemiLightRef.current = hemi;
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(cssColor("--scene-sun", 0xffffff), 1.7);
    sun.position.set(centerX + span * 0.7, span * 1.1, centerZ + span * 0.6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -span;
    sun.shadow.camera.right = span;
    sun.shadow.camera.top = span;
    sun.shadow.camera.bottom = -span;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.02;
    sun.target.position.set(centerX, 0, centerZ);
    scene.add(sun.target);
    scene.add(sun);
    sunLightRef.current = sun;
    sunAnchorRef.current = { x: centerX, z: centerZ, span };
    lightPointsRef.current.clear();
    lightEffectsRef.current.clear();

    const disposables: (THREE.BufferGeometry | THREE.Material | THREE.Texture)[] = [];
    const pickables: THREE.Object3D[] = [];
    const box = (w: number, h: number, d: number, color: number, outline = true) => {
      const geo = new THREE.BoxGeometry(w, h, d);
      const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.02 });
      disposables.push(geo, mat);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      if (outline) {
        const eg = new THREE.EdgesGeometry(geo);
        const em = new THREE.LineBasicMaterial({
          color: cssColor("--scene-line", 0x2b2b2b), transparent: true, opacity: 0.7,
        });
        disposables.push(eg, em);
        mesh.add(new THREE.LineSegments(eg, em));
      }
      return mesh;
    };

    // 沙盘底板与网格
    const groundGeo = new THREE.PlaneGeometry(span * 3, span * 3);
    const groundMat = new THREE.MeshStandardMaterial({
      color: cssColor("--scene-ground", 0xededed), roughness: 1,
    });
    disposables.push(groundGeo, groundMat);
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(centerX, -0.02, centerZ);
    ground.receiveShadow = true;
    scene.add(ground);

    const grid = new THREE.GridHelper(span * 2, 28,
      cssColor("--scene-line", 0x999999), cssColor("--scene-line", 0x999999));
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.12;
    grid.position.set(centerX, -0.012, centerZ);
    scene.add(grid);
    disposables.push(grid.geometry, grid.material as THREE.Material);

    // 所有房间地板、轮廓与房间标签
    const accent = cssColor("--accent", 0xb4712f);
    const accentSoft = cssColor("--accent-soft", 0xf1e2cf);
    const floorColor = cssColor("--scene-floor", 0xffffff);
    const outlineColor = cssColor("--scene-outline", 0x333333);
    roomVisuals.current.clear();
    if (labelsHostRef.current) labelsHostRef.current.innerHTML = "";
    labels.current = [];
    for (const room of rooms) {
      const shape = new THREE.Shape(
        room.polygon.map((p) => new THREE.Vector2(wx(p[0]), p[1] * CM)));
      const floorGeo = new THREE.ShapeGeometry(shape);
      const floorMat = new THREE.MeshStandardMaterial({
        color: room.id === selectedRoom ? accentSoft : floorColor,
        roughness: 0.62, metalness: 0.04, side: THREE.DoubleSide,
      });
      disposables.push(floorGeo, floorMat);
      const floor = new THREE.Mesh(floorGeo, floorMat);
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = 0.003;
      floor.receiveShadow = true;
      floor.userData.roomId = room.id;
      scene.add(floor);
      pickables.push(floor);

      const outlineGeo = new THREE.BufferGeometry().setFromPoints([
        ...room.polygon.map((p) => new THREE.Vector3(wx(p[0]), 0.012, wz(p[1]))),
        new THREE.Vector3(wx(room.polygon[0][0]), 0.012, wz(room.polygon[0][1])),
      ]);
      const outlineMat = new THREE.LineBasicMaterial({
        color: room.id === selectedRoom ? accent : outlineColor,
        transparent: true, opacity: room.id === selectedRoom ? 0.85 : 0.32,
      });
      disposables.push(outlineGeo, outlineMat);
      scene.add(new THREE.Line(outlineGeo, outlineMat));
      roomVisuals.current.set(room.id, { mat: floorMat, outlineMat });

      const [cx, cy] = centroid(room.polygon);
      const area = Math.abs(room.polygon.reduce((sum, p, i) => {
        const q = room.polygon[(i + 1) % room.polygon.length];
        return sum + p[0] * q[1] - q[0] * p[1];
      }, 0)) / 2;
      const el = document.createElement("div");
      el.className = room.id === selectedRoom ? "scene3d-label active" : "scene3d-label";
      el.textContent = room.name;
      el.dataset.roomId = room.id;
      labelsHostRef.current?.appendChild(el);
      labels.current.push({
        el, pos: new THREE.Vector3(wx(cx), 0.5, wz(cy)), roomId: room.id,
        w: el.offsetWidth || 58, h: el.offsetHeight || 20, area,
      });
    }

    // 墙体：相邻房间的共享墙去重；门窗位置切出真实洞口，避免门只出现在一侧
    const wallColor = cssColor("--scene-wall", 0xdedede);
    const wallOpenings = openings.map((o) => {
      const dx = o.x2 - o.x1;
      const dy = o.y2 - o.y1;
      return { ...o, dx, dy, len: Math.hypot(dx, dy) };
    }).filter((o) => o.len > 0.1 && o.len < 300);
    const seenWalls = new Set<string>();
    // 透视墙：按相机方位淡出挡住视线的墙体（成熟家居 3D 视图的常见做法）
    const fadeWalls: {
      mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial;
      edgeMat: THREE.LineBasicMaterial | null; normal: THREE.Vector3; mid: THREE.Vector3;
    }[] = [];
    for (const room of rooms) {
      const segs: number[][] = room.walls && room.walls.length
        ? room.walls
        : room.polygon.map((p, i) => {
            const q = room.polygon[(i + 1) % room.polygon.length];
            return [p[0], p[1], q[0], q[1]];
          });
      for (const [axCm, ayCm, bxCm, byCm] of segs) {
        const a = `${axCm.toFixed(1)},${ayCm.toFixed(1)}`;
        const b = `${bxCm.toFixed(1)},${byCm.toFixed(1)}`;
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        if (seenWalls.has(key)) continue;
        seenWalls.add(key);
        const lenCm = Math.hypot(bxCm - axCm, byCm - ayCm);
        if (lenCm < 1) continue;
        const ux = (bxCm - axCm) / lenCm;
        const uy = (byCm - ayCm) / lenCm;
        const cuts: { lo: number; hi: number; kind: string }[] = [];
        for (const o of wallOpenings) {
          const c1 = Math.abs((o.x1 - axCm) * uy - (o.y1 - ayCm) * ux);
          const c2 = Math.abs((o.x2 - axCm) * uy - (o.y2 - ayCm) * ux);
          if (c1 > 5 || c2 > 5) continue;
          if (Math.abs((o.dx * ux + o.dy * uy) / o.len) < 0.98) continue;
          const t1 = (o.x1 - axCm) * ux + (o.y1 - ayCm) * uy;
          const t2 = (o.x2 - axCm) * ux + (o.y2 - ayCm) * uy;
          const lo = Math.max(0, Math.min(t1, t2));
          const hi = Math.min(lenCm, Math.max(t1, t2));
          if (hi - lo > 0.1) cuts.push({ lo, hi, kind: o.kind });
        }
        // 计算墙段朝外法线（世界坐标）：相机位于外侧时该墙淡出，保证室内可见
        const segMidX = axCm + ux * (lenCm / 2);
        const segMidY = ayCm + uy * (lenCm / 2);
        const [rcx, rcy] = centroid(room.polygon);
        let npx = -uy;
        let npy = ux;
        if ((rcx - segMidX) * npx + (rcy - segMidY) * npy > 0) {
          npx = -npx;
          npy = -npy;
        }
        const outward = new THREE.Vector3(-npx, 0, npy);
        const addWallPiece = (startCm: number, endCm: number, height: number, baseY = 0) => {
          const pieceLen = (endCm - startCm) * CM;
          if (pieceLen <= 0.005 || height <= 0.005) return;
          const mid = (startCm + endCm) / 2;
          const wall = box(pieceLen, height, WALL_T, wallColor);
          wall.position.set(wx(axCm + ux * mid), baseY + height / 2, wz(ayCm + uy * mid));
          wall.rotation.y = Math.atan2(uy, ux);
          scene.add(wall);
          const edge = wall.children[0] as THREE.LineSegments | undefined;
          fadeWalls.push({
            mesh: wall,
            mat: wall.material as THREE.MeshStandardMaterial,
            edgeMat: (edge?.material as THREE.LineBasicMaterial) ?? null,
            normal: outward,
            mid: wall.position.clone(),
          });
        };
        if (cuts.length === 0) {
          addWallPiece(0, lenCm, WALL_H);
          continue;
        }
        const points = new Set<number>([0, lenCm]);
        for (const c of cuts) {
          points.add(c.lo);
          points.add(c.hi);
        }
        const sorted = [...points].sort((x, y) => x - y);
        for (let i = 0; i < sorted.length - 1; i++) {
          const t0 = sorted[i];
          const t1 = sorted[i + 1];
          if (t1 - t0 < 0.05) continue;
          const mid = (t0 + t1) / 2;
          const covering = cuts.filter((c) => mid >= c.lo && mid <= c.hi);
          if (covering.some((c) => c.kind === "door")) {
            // 门洞：留 2.0–2.4m 过梁
            addWallPiece(t0, t1, WALL_H - DOOR_H, DOOR_H);
            continue;
          }
          if (covering.some((c) => c.kind === "window")) {
            // 窗洞：0.9m 窗台墙 + 2.1–2.4m 过梁
            addWallPiece(t0, t1, WINDOW_SILL, 0);
            addWallPiece(t0, t1, WALL_H - WINDOW_TOP, WINDOW_TOP);
          } else {
            addWallPiece(t0, t1, WALL_H, 0);
          }
        }
      }
    }

    // 门窗内饰
    for (const opening of openings) {
      const opRoom = rooms.find((r) => r.id === opening.roomId);
      if (!opRoom) continue;
      const ax = wx(opening.x1), az = wz(opening.y1);
      const bx = wx(opening.x2), bz = wz(opening.y2);
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.05) continue;
      const midX = (ax + bx) / 2;
      const midZ = (az + bz) / 2;
      const [rcx, rcy] = centroid(opRoom.polygon);
      let nx = wx(rcx) - midX;
      let nz = wz(rcy) - midZ;
      const nl = Math.hypot(nx, nz) || 1;
      nx /= nl;
      nz /= nl;
      const isDoor = opening.kind === "door";
      const holder = new THREE.Group();
      holder.position.set(midX, isDoor ? 0 : WINDOW_SILL, midZ);
      holder.rotation.y = Math.atan2(-(bz - az), bx - ax);
      scene.add(holder);
      void loadPropModel(isDoor ? "door.glb" : "window.glb").then((source) => {
        if (disposed) return;
        const content = source.clone(true);
        content.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.receiveShadow = true;
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          const cloned = mats.map((m) => m.clone());
          mesh.material = Array.isArray(mesh.material) ? cloned : cloned[0];
          let transparent = false;
          for (const m of cloned) {
            const mm = m as THREE.MeshStandardMaterial;
            mm.side = THREE.DoubleSide;
            if (mm.transparent || mm.name.toLowerCase().includes("glass")) {
              transparent = true;
              mm.transparent = true;
              mm.depthWrite = false;
              mm.opacity = Math.min(mm.opacity, 0.38);
              mm.roughness = 0.08;
              mm.metalness = 0.0;
            }
          }
          mesh.castShadow = !transparent;
        });
        const targetH = isDoor ? DOOR_H : WINDOW_TOP - WINDOW_SILL;
        const bounds = new THREE.Box3().setFromObject(content);
        const size = bounds.getSize(new THREE.Vector3());
        const sx = len / (size.x || 1);
        const sy = targetH / (size.y || 1);
        // 深度不超过墙厚，避免门框/窗框从墙体两侧凸出
        const sz = Math.max(0.5, Math.min(sx, (WALL_T * 0.92) / (size.z || 1)));
        content.scale.set(sx, sy, sz);
        bounds.setFromObject(content);
        const center = bounds.getCenter(new THREE.Vector3());
        content.position.x -= center.x;
        content.position.z -= center.z;
        content.position.y -= bounds.min.y;
        holder.add(content);
      }).catch(() => undefined);
    }

    // 全屋家具
    furnitureMeshes.current.clear();
    const typeMap = new Map(types.map((t) => [t.id, t]));
    for (const f of furniture) {
      const t = typeMap.get(f.typeId);
      const w = (t?.w ?? 80) * CM;
      const d = (t?.h ?? 60) * CM;
      const model = furnitureModelFile(t);
      const h = FURNITURE_H[model?.key ?? f.typeId] ?? 0.65;
      const holder = new THREE.Group();
      holder.position.set(wx(f.x) + w / 2, 0, wz(f.y) - d / 2);
      holder.rotation.y = (f.rotation * Math.PI) / 180;
      holder.userData.furnitureId = f.id;
      holder.userData.roomId = f.roomId;
      {
        const dbgBase = {
          x: holder.position.x,
          y: holder.position.y,
          z: holder.position.z,
          rot: holder.rotation.y,
        };
        holder.userData.dbgBase = dbgBase;
        registerDebug(`furniture:${f.id}`, (off) => {
          const b = holder.userData.dbgBase as { x: number; y: number; z: number; rot: number };
          holder.position.set(b.x + off.dx * CM, b.y + off.dz * CM, b.z + off.dy * CM);
          holder.rotation.y = b.rot + (off.rot * Math.PI) / 180;
        });
      }
      const placeholder = box(w, h, d, cssColor("--scene-furniture", 0xebebeb), false);
      placeholder.position.y = h / 2;
      placeholder.userData.furnitureId = f.id;
      placeholder.userData.roomId = f.roomId;
      holder.add(placeholder);
      scene.add(holder);
      pickables.push(holder);
      furnitureMeshes.current.set(f.id, holder);
      if (!model) continue;
      void loadPropModel(model.file).then((source) => {
        if (disposed) return;
        const content = source.clone(true);
        content.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.userData.furnitureId = f.id;
          mesh.userData.roomId = f.roomId;
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          const cloned = mats.map((m) => m.clone());
          mesh.material = Array.isArray(mesh.material) ? cloned : cloned[0];
          for (const m of cloned) {
            const mm = m as THREE.MeshStandardMaterial;
            if (mm.transparent) mm.depthWrite = false;
          }
        });
        const bounds = new THREE.Box3().setFromObject(content);
        const size = bounds.getSize(new THREE.Vector3());
        // 等比缩放：足迹贴合平面图尺寸，高度随比例自然得出且不超过墙高
        const fit = Math.min(
          w / (size.x || 1),
          d / (size.z || 1),
          (WALL_H - 0.06) / (size.y || 1),
        );
        content.scale.setScalar(fit);
        bounds.setFromObject(content);
        const center = bounds.getCenter(new THREE.Vector3());
        content.position.x -= center.x;
        content.position.z -= center.z;
        content.position.y -= bounds.min.y;
        holder.remove(placeholder);
        holder.add(content);
      }).catch(() => undefined);
    }

    // 设备标记：只渲染可控设备；传感器不进入 3D
    markers.current.clear();
    const positions = devicePositions(rooms, devices, furniture, types, openings);

    // 门窗在墙段上的占位区间（米，沿墙参数 t）：壁挂/落地设备贴墙时避开门口与窗洞
    const openingSpans = new Map<string, { kind: string; lo: number; hi: number }[]>();
    const wallKeyOf = (ax: number, ay: number, bx: number, by: number) => {
      const a = `${ax.toFixed(1)},${ay.toFixed(1)}`;
      const b = `${bx.toFixed(1)},${by.toFixed(1)}`;
      return a < b ? `${a}|${b}` : `${b}|${a}`;
    };
    for (const o of openings) {
      const olen = Math.hypot(o.x2 - o.x1, o.y2 - o.y1);
      if (olen < 1) continue;
      for (const room of rooms) {
        const poly = room.polygon;
        let matched = false;
        for (let i = 0; i < poly.length && !matched; i++) {
          const [x1, y1] = poly[i];
          const [x2, y2] = poly[(i + 1) % poly.length];
          const lenCm = Math.hypot(x2 - x1, y2 - y1);
          if (lenCm < 1) continue;
          const ux = (x2 - x1) / lenCm;
          const uy = (y2 - y1) / lenCm;
          const mx = (o.x1 + o.x2) / 2;
          const my = (o.y1 + o.y2) / 2;
          const tMid = (mx - x1) * ux + (my - y1) * uy;
          const perp = Math.abs((mx - x1) * uy - (my - y1) * ux);
          if (perp > 6 || tMid < 0 || tMid > lenCm) continue;
          const oux = (o.x2 - o.x1) / olen;
          const ouy = (o.y2 - o.y1) / olen;
          if (Math.abs(oux * ux + ouy * uy) < 0.98) continue;
          const t1 = (o.x1 - x1) * ux + (o.y1 - y1) * uy;
          const ta = (o.x1 - x1) * ux + (o.y1 - y1) * uy;
          const tb = (o.x2 - x1) * ux + (o.y2 - y1) * uy;
          const lo = Math.max(0, Math.min(ta, tb)) * CM;
          const hi = Math.min(lenCm, Math.max(ta, tb)) * CM;
          const key = wallKeyOf(x1, y1, x2, y2);
          const list = openingSpans.get(key) ?? [];
          list.push({ kind: o.kind, lo, hi });
          openingSpans.set(key, list);
          matched = true;
        }
      }
    }
    const occupiedByWall = new Map<string, { t: number; half: number }[]>();
    // 贴墙设备避让：门始终避开；窗仅在设备竖直区间与其相交时避开；同墙设备保持间距；
    // 最近墙放不下（如冰箱避窗）时按距离尝试其余墙段，拖拽定位的设备不跨墙
    const shiftAnchorIfBlocked = (
      device: Device,
      spec: ModelSpec,
      anchor: { x: number; z: number; rot: number; wallInset?: number },
      room: Room,
    ) => {
      // 手动拖拽定位过的设备（已有 x/y）保持用户落点，不再做贴墙/避窗移动，避免刷新后被悄悄挪走
      const hasXY = typeof device.x === "number" && typeof device.y === "number";
      if (device.type === "curtain" || spec.mount === "center" || hasXY) return anchor;
      const px = anchor.x / CM;
      const py = -anchor.z / CM;
      const vLo = spec.mount === "wall" ? (spec.y ?? 0.8) - spec.size / 2 : 0;
      const vHi = spec.mount === "wall" ? (spec.y ?? 0.8) + spec.size / 2 : spec.size * 0.95;
      const margin = spec.size / 2 + 0.12;
      const half = spec.size / 2;
      const blocked = (v: number, spans: { lo: number; hi: number }[]) =>
        spans.some((sp) => v > sp.lo && v < sp.hi);
      // 墙段按与设备的垂直距离排序，最近的先试
      const poly = room.polygon;
      const walls: {
        x1: number; y1: number; x2: number; y2: number;
        ux: number; uy: number; lenCm: number; t: number;
        dist: number; key: string;
      }[] = [];
      for (let i = 0; i < poly.length; i++) {
        const [x1, y1] = poly[i];
        const [x2, y2] = poly[(i + 1) % poly.length];
        const lenCm = Math.hypot(x2 - x1, y2 - y1);
        if (lenCm < 60) continue;
        const ux = (x2 - x1) / lenCm;
        const uy = (y2 - y1) / lenCm;
        const t = Math.min(Math.max((px - x1) * ux + (py - y1) * uy, 0), lenCm);
        const qx = x1 + ux * t;
        const qy = y1 + uy * t;
        walls.push({
          x1, y1, x2, y2, ux, uy, lenCm, t,
          dist: Math.hypot(px - qx, py - qy),
          key: wallKeyOf(x1, y1, x2, y2),
        });
      }
      walls.sort((a, b) => a.dist - b.dist);
      if (!walls.length || walls[0].dist > 45) return anchor; // 不贴墙的设备不参与
      for (let wi = 0; wi < walls.length; wi++) {
        const seg = walls[wi];
        if (wi > 0 && hasXY) break; // 拖拽定位的设备不跨墙
        const spans: { lo: number; hi: number }[] = [];
        for (const item of openingSpans.get(seg.key) ?? []) {
          const hitsWindow = item.kind === "window"
            && vHi > WINDOW_SILL - 0.05 && vLo < WINDOW_TOP + 0.05;
          if (item.kind === "door" || hitsWindow) {
            spans.push({ lo: item.lo - margin, hi: item.hi + margin });
          }
        }
        for (const o of occupiedByWall.get(seg.key) ?? []) {
          spans.push({ lo: o.t - o.half - margin, hi: o.t + o.half + margin });
        }
        const loLimit = Math.max(0.3, half);
        const hiLimit = Math.max(loLimit, seg.lenCm * CM - 0.3 - half);
        const t0 = Math.min(hiLimit, Math.max(loLimit, seg.t * CM));
        if (!blocked(t0, spans)) {
          if (wi === 0) return anchor; // 当前墙无需调整，保持原布局
          break; // 其他墙第一个位置即可用，但仅在主墙放不下时才会走到这里
        }
        const cands: number[] = [loLimit, hiLimit];
        for (const sp of spans) cands.push(sp.lo, sp.hi);
        cands.sort((a, b) => Math.abs(a - t0) - Math.abs(b - t0));
        let moved: number | null = null;
        for (const c of cands) {
          const cand = Math.min(hiLimit, Math.max(loLimit, c));
          if (!blocked(cand, spans)) {
            moved = cand;
            break;
          }
        }
        if (moved === null) continue; // 这面墙放不下，尝试下一面
        const list = occupiedByWall.get(seg.key) ?? [];
        list.push({ t: moved, half });
        occupiedByWall.set(seg.key, list);
        const tx = seg.x1 + seg.ux * (moved / CM);
        const ty = seg.y1 + seg.uy * (moved / CM);
        if (wi === 0) {
          // 同墙平移：保持与墙的原始距离和朝向
          const offX = px - (seg.x1 + seg.ux * seg.t);
          const offY = py - (seg.y1 + seg.uy * seg.t);
          return { ...anchor, x: wx(tx) + offX * CM, z: wz(ty) - offY * CM };
        }
        // 跨墙：放到新墙内侧并朝向房间中心
        const [rcx, rcy] = centroid(room.polygon);
        let nx = wx(rcx) - wx(tx);
        let nz = wz(rcy) - wz(ty);
        const nl = Math.hypot(nx, nz) || 1;
        nx /= nl;
        nz /= nl;
        const inset = anchor.wallInset
          ?? (spec.mount === "wall" ? 0.18 : Math.max(0.18, Math.min(0.34, spec.size * 0.25)));
        return {
          ...anchor,
          x: wx(tx) + nx * inset,
          z: wz(ty) + nz * inset,
          rot: Math.atan2(nx, nz),
          wallInset: inset,
        };
      }
      return anchor;
    };
    const poleGeo = new THREE.CylinderGeometry(0.018, 0.018, 0.55, 10);
    const ballGeo = new THREE.SphereGeometry(1, 18, 12);
    const ringGeo = new THREE.RingGeometry(0.12, 0.16, 28);
    const haloGeo = new THREE.RingGeometry(0.22, 0.28, 40);
    const hitGeo = new THREE.SphereGeometry(1, 10, 8);
    const poleMat = new THREE.MeshStandardMaterial({
      color: cssColor("--scene-pole", 0xa8a8a8), roughness: 0.8,
    });
    const poleActiveMat = new THREE.MeshStandardMaterial({
      color: cssColor("--scene-pole-active", 0x333333), roughness: 0.6,
    });
    const ringMat = new THREE.MeshBasicMaterial({
      color: accent, side: THREE.DoubleSide, transparent: true, opacity: 0.65,
    });
    const haloMat = new THREE.MeshBasicMaterial({
      color: accent, side: THREE.DoubleSide, transparent: true, opacity: 0.55,
    });
    const hitMat = new THREE.MeshBasicMaterial({
      transparent: true, opacity: 0, depthWrite: false, colorWrite: false,
    });
    disposables.push(poleGeo, ballGeo, ringGeo, haloGeo, hitGeo,
      poleMat, poleActiveMat, ringMat, haloMat, hitMat);

    const attachModel = (
      device: Device,
      kind: string | undefined,
      spec: ModelSpec | undefined,
      anchor: { x: number; z: number; rot: number; wallInset?: number },
      marker: Marker,
      onReady?: () => void,
    ) => {
      if (!spec) {
        // 未知设备类型的通用占位体，避免在 3D 中“消失”
        const holder = new THREE.Group();
        holder.position.set(anchor.x, 0.16, anchor.z);
        const boxMesh = new THREE.Mesh(
          new THREE.BoxGeometry(0.3, 0.3, 0.3),
          new THREE.MeshStandardMaterial({
            color: cssColor("--scene-device-off", 0xdcdcdc), roughness: 0.55, metalness: 0.05,
          }),
        );
        boxMesh.castShadow = true;
        boxMesh.receiveShadow = true;
        holder.add(boxMesh);
        scene.add(holder);
        disposables.push(boxMesh.geometry, boxMesh.material as THREE.Material);
        marker.model = holder;
        onReady?.();
        return;
      }
      const tableTop = furnitureTopY(device, furniture, types);
      const baseY = spec.mount === "table"
        ? (tableTop !== undefined ? tableTop + 0.012 : 0.003)
        : spec.mount === "floor" ? 0.003 : (spec.y ?? 0.8);
      const holder = new THREE.Group();
      holder.position.set(anchor.x, baseY, anchor.z);
      const baseRot = anchor.rot + (spec.turn ?? 0);
      const yaw = (Number(device.rotation ?? 0) * Math.PI) / 180;
      holder.rotation.y = baseRot + yaw;
      holder.userData.baseRotY = baseRot;
      holder.scale.setScalar(device.id === selectedRef.current ? 1.12 : 1);
      scene.add(holder);
      marker.model = holder;

      void loadDeviceModel(spec.file).then((source) => {
        if (disposed) return;
        const content = source.clone(true);
        content.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          if (kind === "curtain") {
            const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            for (const item of materials) {
              const mat = item as THREE.MeshStandardMaterial;
              // 原模型窗帘布是深蓝色，换成与整体米色风格协调的浅布色
              if (mat.name === "Couch_Blue") mat.color.set("#c7bcaa");
            }
          }
        });
        const box = new THREE.Box3().setFromObject(content);
        const size = box.getSize(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z) || 1;
        content.scale.setScalar(spec.size / maxDim);
        box.setFromObject(content);
        const center = box.getCenter(new THREE.Vector3());
        content.position.x = -center.x;
        content.position.z = -center.z;
        if (spec.mount === "floor" || spec.mount === "table") {
          content.position.y = -box.min.y;
          holder.position.y = baseY;
        } else {
          content.position.y = -center.y;
          holder.position.y = spec.y ?? 0.8;
        }
        if (anchor.wallInset !== undefined) {
          const localBox = new THREE.Box3().setFromObject(content);
          const theta = baseRot + yaw;
          const sinDelta = Math.sin(anchor.rot - theta);
          const cosDelta = Math.cos(anchor.rot - theta);
          const scale = holder.scale.x;
          const project = (x: number, z: number) => (x * sinDelta + z * cosDelta) * scale;
          const back = Math.min(
            project(localBox.min.x, localBox.min.z),
            project(localBox.min.x, localBox.max.z),
            project(localBox.max.x, localBox.min.z),
            project(localBox.max.x, localBox.max.z),
          );
          const needed = WALL_T / 2 + 0.012 - back;
          if (needed > anchor.wallInset) {
            const shift = needed - anchor.wallInset;
            holder.position.x += Math.sin(anchor.rot) * shift;
            holder.position.z += Math.cos(anchor.rot) * shift;
          }
        }
        holder.add(content);
        // 模型加载完成后隐藏抽象标记，保留地面环与选中光环
        marker.pole.visible = false;
        marker.ball.visible = false;
        const finalBox = new THREE.Box3().setFromObject(holder);
        const extent = finalBox.getSize(new THREE.Vector3());
        marker.hit.position.set(
          holder.position.x,
          (finalBox.min.y + finalBox.max.y) / 2,
          holder.position.z);
        marker.hit.scale.setScalar(
          Math.min(0.42, Math.max(0.18, Math.max(extent.x, extent.y, extent.z) * 0.55)));
        onReady?.();
      }).catch(() => undefined);
    };

    // 窗帘匹配：找到与窗帘标记点最近的同房间窗户，按窗户尺寸/位置挂帘
    const matchWindowOpening = (room: Room, fx: number, fy: number) => {
      let best: {
        len: number; midX: number; midZ: number; nx: number; nz: number; rot: number;
      } | null = null;
      let bestD = Infinity;
      for (const o of openings) {
        if (o.roomId !== room.id || o.kind !== "window") continue;
        const mx = (o.x1 + o.x2) / 2;
        const my = (o.y1 + o.y2) / 2;
        const dist = Math.hypot(mx - fx, my - fy);
        if (dist >= bestD) continue;
        bestD = dist;
        const midWX = (wx(o.x1) + wx(o.x2)) / 2;
        const midWZ = (wz(o.y1) + wz(o.y2)) / 2;
        const [rcx, rcy] = centroid(room.polygon);
        let nx = wx(rcx) - midWX;
        let nz = wz(rcy) - midWZ;
        const nl = Math.hypot(nx, nz) || 1;
        nx /= nl;
        nz /= nl;
        best = {
          len: Math.hypot(o.x2 - o.x1, o.y2 - o.y1) * CM,
          midX: midWX, midZ: midWZ, nx, nz,
          rot: Math.atan2(-(wz(o.y2) - wz(o.y1)), wx(o.x2) - wx(o.x1)),
        };
      }
      return best;
    };
    const attachCurtainToWindow = (
      device: Device,
      match: NonNullable<ReturnType<typeof matchWindowOpening>>,
      yaw: number,
      marker: Marker,
      onReady?: () => void,
    ) => {
      // 宽度略宽于窗洞并向两侧对称延伸；挂点在窗顶上方；帘底距地 5cm
      const width = Math.min(match.len + 0.12, match.len * 1.35);
      const rodY = Math.min(WINDOW_TOP + 0.15, WALL_H - 0.1);
      const height = rodY - 0.05;
      const holder = new THREE.Group();
      holder.position.set(
        match.midX + match.nx * (WALL_T / 2 + 0.075),
        rodY,
        match.midZ + match.nz * (WALL_T / 2 + 0.075),
      );
      holder.rotation.y = match.rot + yaw;
      holder.scale.setScalar(device.id === selectedRef.current ? 1.06 : 1);
      holder.userData.deviceId = device.id;
      scene.add(holder);
      marker.model = holder;
      void loadPropModel("curtain.glb").then((source) => {
        if (disposed) return;
        const content = source.clone(true);
        content.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.castShadow = true;
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          const cloned = mats.map((m) => m.clone());
          mesh.material = Array.isArray(mesh.material) ? cloned : cloned[0];
          for (const m of cloned) {
            const mm = m as THREE.MeshStandardMaterial;
            if (mm.name.toLowerCase().includes("glass") || mm.transparent) {
              mm.transparent = true;
              mm.opacity = Math.min(mm.opacity ?? 1, 0.35);
              mm.depthWrite = false;
            }
          }
        });
        const bounds = new THREE.Box3().setFromObject(content);
        const size = bounds.getSize(new THREE.Vector3());
        const sx = width / (size.x || 1);
        const sy = height / (size.y || 1);
        const sz = Math.max(0.5, Math.min(1.4, sx, 0.16 / (size.z || 1)));
        content.scale.set(sx, sy, sz);
        bounds.setFromObject(content);
        const center = bounds.getCenter(new THREE.Vector3());
        content.position.x -= center.x;
        content.position.z -= center.z;
        content.position.y -= bounds.max.y; // 顶部对齐挂杆，自然垂到帘底
        holder.add(content);
        marker.pole.visible = false;
        marker.ball.visible = false;
        marker.hit.position.set(holder.position.x, rodY - height / 2, holder.position.z);
        marker.hit.scale.setScalar(Math.min(0.4, Math.max(0.2, width * 0.4)));
        onReady?.();
      }).catch(() => undefined);
    };

    // 设备校准注册：把模型、标记、点光源与光晕/光束作为一个整体平移/旋转
    const registerDeviceDebug = (id: string, marker: Marker, alreadyShifted: boolean) => {
      const key = `device:${id}`;
      const applied = alreadyShifted ? normalizeDebugOffset(calibrationRef.current[key]) : DEBUG_OFFSET_ZERO;
      const baseOf = (obj: THREE.Object3D, followsY: boolean) => ({
        obj,
        x: obj.position.x - applied.dx * CM,
        y: obj.position.y - applied.dz * CM,
        z: obj.position.z - applied.dy * CM,
        followsY,
      });
      const light = lightPointsRef.current.get(id);
      const fx = lightEffectsRef.current.get(id);
      const parts: DebugPart[] = [];
      const model = marker.model;
      for (const obj of [marker.model, marker.ball, marker.pole, marker.ring, marker.halo,
        marker.hit, light, fx?.glow, fx?.beam]) {
        if (!obj) continue;
        // 模型、点光源、光晕/光束与拾取球随安装基准高度变化；地面环/光柱保持地面固定
        const followsY = obj === marker.model || obj === light || obj === fx?.glow
          || obj === fx?.beam || obj === marker.hit;
        parts.push(baseOf(obj, followsY));
      }
      marker.debugParts = parts;
      marker.debugRotBase = model ? model.rotation.y - (applied.rot * Math.PI) / 180 : 0;
      registerDebug(key, (off) => {
        const curParts = marker.debugParts ?? [];
        for (const p of curParts) {
          p.obj.position.set(p.x + off.dx * CM, p.y + off.dz * CM, p.z + off.dy * CM);
        }
        if (marker.model) {
          marker.model.rotation.y = (marker.debugRotBase ?? 0) + (off.rot * Math.PI) / 180;
        }
      });
    };

    for (const d of devices.filter(canRender)) {
      const room = rooms.find((r) => r.id === d.roomId);
      if (!room) continue;
      const basePos = positions.get(d.id) ?? centroid(room.polygon);
      const { kind, spec } = modelFor(d);
      const rawAnchor = resolveDeviceAnchor(d, room, furniture, types, basePos, spec);
      const anchor = spec ? shiftAnchorIfBlocked(d, spec, rawAnchor, room) : rawAnchor;
      const x = anchor.x;
      const z = anchor.z;
      const active = d.id === selectedDevice;
      const offline = d.state?.online === false;
      const on = d.state?.power === true
        || (d.type === "curtain" && Number(d.state?.position ?? 0) > 0);
      const color = offline
        ? cssColor("--offline", 0x999999)
        : on ? accent : cssColor("--scene-device-off", 0xdcdcdc);

      const pole = new THREE.Mesh(poleGeo, active ? poleActiveMat : poleMat);
      pole.position.set(x, active ? 0.47 : 0.275, z);
      pole.scale.y = active ? 1.7 : 1;
      pole.castShadow = true;
      scene.add(pole);

      const ballMat = new THREE.MeshStandardMaterial({
        color, roughness: 0.35, metalness: 0.05,
        emissive: on && !offline ? accent : 0x000000,
        emissiveIntensity: on && !offline ? 0.35 : 0,
      });
      disposables.push(ballMat);
      const ball = new THREE.Mesh(ballGeo, ballMat);
      ball.scale.setScalar(active ? 0.15 : 0.085);
      ball.position.set(x, active ? 0.95 : 0.58, z);
      ball.castShadow = true;
      scene.add(ball);

      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(x, 0.008, z);
      ring.visible = on && !offline;
      scene.add(ring);

      const halo = new THREE.Mesh(haloGeo, haloMat);
      halo.rotation.x = -Math.PI / 2;
      halo.position.set(x, 0.011, z);
      halo.visible = active;
      scene.add(halo);

      const hit = new THREE.Mesh(hitGeo, hitMat);
      hit.scale.setScalar(0.24);
      hit.position.set(x, 0.58, z);
      hit.userData.deviceId = d.id;
      scene.add(hit);
      pickables.push(hit);

      const marker = { ball, pole, hit, ring, halo, roomId: d.roomId };
      markers.current.set(d.id, marker);
      const deviceMarker = markers.current.get(d.id)!;
      const onModelReady = () => registerDeviceDebug(d.id, deviceMarker, true);
      if (d.type === "curtain") {
        const [fx, fy] = positions.get(d.id) ?? centroid(room.polygon);
        const match = matchWindowOpening(room, fx, fy);
        if (match) {
          attachCurtainToWindow(d, match, (Number(d.rotation ?? 0) * Math.PI) / 180,
            deviceMarker, onModelReady);
        } else {
          attachModel(d, kind, spec, anchor, deviceMarker, onModelReady);
        }
      } else {
        attachModel(d, kind, spec, anchor, deviceMarker, onModelReady);
      }
      if (d.type === "light") {
        const marker = markers.current.get(d.id)!;
        const point = new THREE.PointLight(0xffe4c0, 0, 5.5, 2);
        point.position.copy(marker.model?.position ?? marker.ball.position);
        point.castShadow = true;
        point.shadow.mapSize.set(512, 512);
        point.shadow.bias = -0.003;
        point.shadow.camera.near = 0.05;
        point.shadow.camera.far = 7;
        scene.add(point);
        lightPointsRef.current.set(d.id, point);
        const glowMat = new THREE.SpriteMaterial({
          map: getLampGlowTexture(), color: 0xffe4c0, transparent: true, opacity: 0,
          blending: THREE.AdditiveBlending, depthWrite: false,
        });
        const glow = new THREE.Sprite(glowMat);
        glow.position.copy(point.position);
        glow.scale.setScalar(0.5);
        glow.visible = false;
        scene.add(glow);
        disposables.push(glowMat);
        let beam: THREE.Mesh | null = null;
        let beamMat: THREE.MeshBasicMaterial | null = null;
        if (spec?.mount === "center") {
          const beamGeo = new THREE.ConeGeometry(0.95, 2.05, 24, 1, true);
          beamMat = new THREE.MeshBasicMaterial({
            color: 0xffe4c0, transparent: true, opacity: 0,
            blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
          });
          beam = new THREE.Mesh(beamGeo, beamMat);
          beam.position.set(point.position.x, point.position.y - 1.025, point.position.z);
          beam.visible = false;
          scene.add(beam);
          disposables.push(beamGeo, beamMat);
        }
        lightEffectsRef.current.set(d.id, { glow, beam, beamMat });
      }
      registerDeviceDebug(d.id, deviceMarker, false);
    }

    applySceneLighting({
      devices,
      hemi,
      sun,
      points: lightPointsRef.current,
      markers: markers.current,
      hour: timeRef.current,
      scene,
      sunAnchor: sunAnchorRef.current,
      dayBg: dayBgRef.current,
      effects: lightEffectsRef.current,
    });

    // 摆位/旋转原地同步：拖动或旋转提交后只更新受影响对象的变换与校准基准，不再重建整个 Three.js 场景
    const shiftMarkerBase = (id: string, dx: number, dz: number) => {
      const mk = markers.current.get(id);
      if (!mk?.debugParts) return;
      for (const p of mk.debugParts) { p.x += dx; p.z += dz; }
      debugRegistryRef.current.get(`device:${id}`)?.(normalizeDebugOffset(calibrationRef.current[`device:${id}`]));
    };
    syncTransformsRef.current = () => {
      const cur = latestRef.current;
      const fs = cur.furniture;
      const ds = cur.devices;
      const ts = cur.types;
      const rs = cur.rooms;
      const typeMapT = new Map(ts.map((t) => [t.id, t]));
      const posMap = devicePositions(rs, ds, fs, ts, cur.openings);
      const dbgOff = (key: string) => normalizeDebugOffset(calibrationRef.current[key]);
      // 1) 家具：更新基准位置/朝向，并带动未自定义坐标的绑定设备
      for (const f of fs) {
        const holder = furnitureMeshes.current.get(f.id);
        const base = holder?.userData.dbgBase as { x: number; y: number; z: number; rot: number } | undefined;
        if (!holder || !base) continue;
        const t = typeMapT.get(f.typeId);
        const w = (t?.w ?? 80) * CM;
        const d = (t?.h ?? 60) * CM;
        const nx = wx(f.x) + w / 2;
        const nz = wz(f.y) - d / 2;
        const nrot = (f.rotation * Math.PI) / 180;
        if (base.x === nx && base.z === nz && base.rot === nrot) continue;
        const dx = nx - base.x;
        const dz = nz - base.z;
        base.x = nx;
        base.z = nz;
        base.rot = nrot;
        debugRegistryRef.current.get(`furniture:${f.id}`)?.(dbgOff(`furniture:${f.id}`));
        if (f.deviceId && (dx !== 0 || dz !== 0)) {
          const bound = ds.find((item) => item.id === f.deviceId);
          const hasOwnPos = !!bound && typeof bound.x === "number" && typeof bound.y === "number";
          if (bound && !hasOwnPos) shiftMarkerBase(bound.id, dx, dz);
        }
      }
      // 2) 设备：更新锚点/朝向/安装高度（窗帘与换房仍由重建处理）
      for (const dev of ds) {
        if (dev.type === "curtain") continue;
        const marker = markers.current.get(dev.id);
        if (!marker || !marker.debugParts) continue;
        const room = rs.find((r) => r.id === dev.roomId);
        const { spec } = modelFor(dev);
        const hasXY = typeof dev.x === "number" && typeof dev.y === "number";
        const model = marker.model;
        let newRotBase = marker.debugRotBase ?? 0;
        let anchorX: number | null = null;
        let anchorZ: number | null = null;
        let newBaseY: number | null = null;
        if (hasXY && room) {
          const fallback = posMap.get(dev.id) ?? centroid(room.polygon);
          const anchor = resolveDeviceAnchor(dev, room, fs, ts, fallback, spec);
          anchorX = anchor.x;
          anchorZ = anchor.z;
          newRotBase = anchor.rot + (spec?.turn ?? 0) + (Number(dev.rotation ?? 0) * Math.PI) / 180;
          if (spec) {
            const tableTop = furnitureTopY(dev, fs, ts);
            newBaseY = spec.mount === "table"
              ? (tableTop !== undefined ? tableTop + 0.012 : 0.003)
              : spec.mount === "floor" ? 0.003 : (spec.y ?? 0.8);
          } else {
            newBaseY = 0.16;
          }
        } else if (!hasXY) {
          const baseRot = spec ? Number(model?.userData.baseRotY ?? 0) : 0;
          newRotBase = baseRot + (Number(dev.rotation ?? 0) * Math.PI) / 180;
        } else {
          continue;
        }
        let changed = false;
        if (marker.debugRotBase !== newRotBase) {
          marker.debugRotBase = newRotBase;
          changed = true;
        }
        if (hasXY && anchorX !== null && anchorZ !== null) {
          const modelPart = marker.debugParts.find((p) => p.obj === model);
          const oldBaseY = modelPart ? modelPart.y : (newBaseY ?? 0);
          const deltaY = newBaseY !== null ? newBaseY - oldBaseY : 0;
          for (const p of marker.debugParts) {
            if (p.x !== anchorX || p.z !== anchorZ) {
              p.x = anchorX;
              p.z = anchorZ;
              changed = true;
            }
            if (deltaY && p.followsY) {
              p.y += deltaY;
              changed = true;
            }
          }
          if (model) {
            model.userData.baseRotY = spec
              ? newRotBase - (Number(dev.rotation ?? 0) * Math.PI) / 180
              : 0;
          }
        }
        if (changed) {
          debugRegistryRef.current.get(`device:${dev.id}`)?.(dbgOff(`device:${dev.id}`));
        }
      }
    };

        const selectedMarkerRoom = selectedDevice
      ? markers.current.get(selectedDevice)?.roomId ?? null : null;
    for (const label of labels.current) {
      label.el.style.opacity = selectedMarkerRoom === label.roomId ? "0" : "";
    }

    const resize = () => {
      const w = host.clientWidth || 1;
      const h = host.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(host);

    resetRef.current = () => {
      camera.position.copy(home);
      controls.target.copy(target);
      controls.update();
      viewRef.current = { position: camera.position.clone(), target: controls.target.clone() };
      persistView();
    };

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const setPointer = (ev: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
    };
    const pick = (ev: PointerEvent) => {
      setPointer(ev);
      return raycaster.intersectObjects(pickables, true);
    };
    const groundPoint = (ev: PointerEvent) => {
      setPointer(ev);
      const point = new THREE.Vector3();
      return raycaster.ray.intersectPlane(groundPlane, point) ? point : null;
    };
    let downX = 0;
    let downY = 0;
    let drag: DragSession | null = null;
    const onDown = (ev: PointerEvent) => {
      downX = ev.clientX;
      downY = ev.clientY;
      if (ev.button !== 0) return;
      const hit = pick(ev)[0]?.object;
      if (!hit) return;
      const deviceId = hit.userData.deviceId ? String(hit.userData.deviceId) : null;
      const furnitureId = hit.userData.furnitureId ? String(hit.userData.furnitureId) : null;
      if (!deviceId && !furnitureId) return;
      // 调试模式下只做选择与相机操作，不拖动模型（避免误改业务坐标）
      if (debugModeRef.current) return;
      const startPoint = groundPoint(ev);
      if (!startPoint) return;
      if (deviceId) {
        const d = devices.find((item) => item.id === deviceId);
        const room = d ? rooms.find((item) => item.id === d.roomId) : null;
        const marker = markers.current.get(deviceId);
        if (!d || !room || !marker) return;
        const anchorObj = marker.model ?? marker.ball;
        // 校准偏移只影响显示：换算回业务坐标后再作为拖动起点，避免偏移被二次累计
        const dbg = normalizeDebugOffset(calibrationRef.current[`device:${deviceId}`]);
        const originX = anchorObj.position.x / CM - dbg.dx;
        const originY = -anchorObj.position.z / CM - dbg.dy;
        drag = {
          kind: "device", id: deviceId, room,
          startClientX: ev.clientX, startClientY: ev.clientY,
          startPoint, moved: false,
          objects: markerObjects(deviceId, markers.current, lightPointsRef.current, lightEffectsRef.current),
          originX, originY, widthCm: 0, heightCm: 0, rotation: 0,
          lastX: originX, lastY: originY,
        };
        callbacks.current.onSelectDevice(deviceId);
      } else if (furnitureId) {
        const f = furniture.find((item) => item.id === furnitureId);
        const room = f ? rooms.find((item) => item.id === f.roomId) : null;
        const mesh = furnitureMeshes.current.get(furnitureId);
        if (!f || !room || !mesh) return;
        const type = types.find((item) => item.id === f.typeId);
        const objects: DragObject[] = [{ obj: mesh, x: mesh.position.x, z: mesh.position.z }];
        if (f.deviceId) {
          const boundDevice = devices.find((item) => item.id === f.deviceId);
          const hasCustomPos = !!boundDevice &&
            typeof boundDevice.x === "number" && typeof boundDevice.y === "number";
          if (boundDevice && !hasCustomPos) {
            objects.push(...markerObjects(f.deviceId, markers.current, lightPointsRef.current, lightEffectsRef.current));
          }
        }
        drag = {
          kind: "furniture", id: furnitureId, room,
          startClientX: ev.clientX, startClientY: ev.clientY,
          startPoint, moved: false, objects,
          originX: f.x, originY: f.y,
          widthCm: type?.w ?? 80, heightCm: type?.h ?? 60, rotation: f.rotation,
          lastX: f.x, lastY: f.y,
        };
        callbacks.current.onSelectFurniture(furnitureId);
      }
      controls.enabled = false;
      renderer.domElement.style.cursor = "grabbing";
      try { renderer.domElement.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      ev.stopImmediatePropagation();
    };
    const finishPointer = (ev: PointerEvent, commit: boolean) => {
      if (drag) {
        const current = drag;
        drag = null;
        controls.enabled = true;
        renderer.domElement.style.cursor = "grab";
        try { renderer.domElement.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
        if (commit && current.moved) {
          if (current.kind === "furniture") {
            void callbacks.current.onMoveFurniture(current.id, current.lastX, current.lastY);
          } else {
            // 设备落点必须落在某个房间内；落入其他房间时同步更新归属房间
            const targetRoom = latestRef.current.rooms.find(
              (r) => pointInPolygon(current.lastX, current.lastY, r.polygon));
            if (!targetRoom) {
              for (const item of current.objects) {
                item.obj.position.x = item.x;
                item.obj.position.z = item.z;
              }
              callbacks.current.onNotice?.("设备需要放在房间内，已恢复原位", true);
              ev.stopImmediatePropagation();
              return;
            }
            if (targetRoom.id !== current.room.id) {
              void callbacks.current.onMoveDevice(current.id, current.lastX, current.lastY, targetRoom.id);
            } else {
              void callbacks.current.onMoveDevice(current.id, current.lastX, current.lastY);
            }
          }
        } else if (!commit && current.moved) {
          // pointercancel 等中断：不提交，并把画面回滚到拖拽前的位置
          for (const item of current.objects) {
            item.obj.position.x = item.x;
            item.obj.position.z = item.z;
          }
        }
        ev.stopImmediatePropagation();
        return;
      }
      if (!commit || Math.hypot(ev.clientX - downX, ev.clientY - downY) > 6) return;
      const hit = pick(ev)[0]?.object;
      if (!hit) return;
      if (hit.userData.furnitureId) {
        callbacks.current.onSelectFurniture(String(hit.userData.furnitureId));
        return;
      }
      if (hit.userData.deviceId) {
        callbacks.current.onSelectDevice(String(hit.userData.deviceId));
        return;
      }
      if (hit.userData.roomId) callbacks.current.onSelectRoom(String(hit.userData.roomId));
    };
    const onUp = (ev: PointerEvent) => finishPointer(ev, true);
    const onCancel = (ev: PointerEvent) => finishPointer(ev, false);
    const onMove = (ev: PointerEvent) => {
      if (!drag) {
        const hit = pick(ev)[0]?.object;
        const draggable = !!(hit && (hit.userData.deviceId || hit.userData.furnitureId));
        renderer.domElement.style.cursor = draggable ? "grab" : "pointer";
        return;
      }
      if (!drag.moved && Math.hypot(ev.clientX - drag.startClientX, ev.clientY - drag.startClientY) < 4) {
        return;
      }
      const point = groundPoint(ev);
      if (!point) return;
      drag.moved = true;
      const dxCm = (point.x - drag.startPoint.x) / CM;
      const dyCm = -(point.z - drag.startPoint.z) / CM;
      if (drag.kind === "furniture") {
        const nx = Math.max(0, Math.min(1200 - drag.widthCm, Math.round(drag.originX + dxCm)));
        const ny = Math.max(0, Math.min(800 - drag.heightCm, Math.round(drag.originY + dyCm)));
        // 边界与碰撞校验：越出房间或与其他家具穿模时保持上一个合法位置
        const valid = furnitureFitsRoom(drag.room, nx, ny, drag.widthCm, drag.heightCm, drag.rotation)
          && !furnitureOverlapsOthers(nx, ny, drag.widthCm, drag.heightCm, drag.rotation,
            drag.room.id, drag.id, furniture, types);
        if (valid) {
          drag.lastX = nx;
          drag.lastY = ny;
        } else if (!drag.blockedNotified) {
          drag.blockedNotified = true;
          callbacks.current.onNotice?.("家具不能移出房间或与其他家具重叠，已保持上一个合法位置", true);
        }
      } else {
        const nx = Math.max(0, Math.min(1200, Math.round(drag.originX + dxCm)));
        const ny = Math.max(0, Math.min(800, Math.round(drag.originY + dyCm)));
        drag.lastX = nx;
        drag.lastY = ny;
      }
      const dxWorld = (drag.lastX - drag.originX) * CM;
      const dzWorld = -(drag.lastY - drag.originY) * CM;
      for (const item of drag.objects) {
        item.obj.position.x = item.x + dxWorld;
        item.obj.position.z = item.z + dzWorld;
      }
    };
    renderer.domElement.style.cursor = "grab";
    renderer.domElement.addEventListener("pointerdown", onDown, true);
    renderer.domElement.addEventListener("pointerup", onUp, true);
    renderer.domElement.addEventListener("pointercancel", onCancel, true);
    renderer.domElement.addEventListener("pointermove", onMove, true);

    const updateLabels = () => {
      const width = host.clientWidth || 1;
      const height = host.clientHeight || 1;
      const placed: { x1: number; y1: number; x2: number; y2: number }[] = [];
      const sorted = [...labels.current].sort((a, b) => b.area - a.area);
      for (const label of sorted) {
        const v = label.pos.clone().project(camera);
        if (v.z > 1 || label.el.style.opacity === "0") {
          label.el.style.display = "none";
          continue;
        }
        const x = (v.x * 0.5 + 0.5) * width;
        const baseY = (-v.y * 0.5 + 0.5) * height;
        const w = label.w;
        const h = label.h;
        let y = baseY;
        for (let k = 0; k < 6; k++) {
          const x1 = x - w / 2 - 2;
          const x2 = x + w / 2 + 2;
          const y1 = y - h / 2 - 2;
          const y2 = y + h / 2 + 2;
          const hit = placed.some((r) => x1 < r.x2 && x2 > r.x1 && y1 < r.y2 && y2 > r.y1);
          if (!hit) {
            placed.push({ x1, y1, x2, y2 });
            break;
          }
          y = baseY - (k + 1) * (h + 4);
        }
        label.el.style.display = "block";
        label.el.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
      }
    };

    const clock = new THREE.Clock();
    let raf = 0;
    // 视角持久化节流：相机停止变化约 0.4s 后写入一次，保证刷新/重进能恢复
    let lastViewSave = 0;
    let lastSavedPos = camera.position.clone();
    let lastSavedTarget = controls.target.clone();
    const animate = () => {
      raf = requestAnimationFrame(animate);
      const t = clock.getElapsedTime();
      for (const m of markers.current.values()) {
        if (m.halo.visible) m.halo.scale.setScalar(1 + Math.sin(t * 2.4) * 0.08);
      }
      // 透视墙：相机在墙外侧时淡出，保证室内与家具始终可见
      for (const item of fadeWalls) {
        const dx = camera.position.x - item.mid.x;
        const dz = camera.position.z - item.mid.z;
        const faded = dx * item.normal.x + dz * item.normal.z > 0;
        const opacity = faded ? 0.16 : 1;
        if (item.mat.opacity !== opacity) {
          item.mat.opacity = opacity;
          item.mat.depthWrite = !faded;
          item.mesh.castShadow = !faded;
          if (item.edgeMat) item.edgeMat.opacity = faded ? 0.1 : 0.7;
        }
      }
      controls.update();
      const nowMs = performance.now();
      if (nowMs - lastViewSave > 400
        && (lastSavedPos.distanceToSquared(camera.position) > 1e-6
          || lastSavedTarget.distanceToSquared(controls.target) > 1e-6)) {
        lastViewSave = nowMs;
        lastSavedPos.copy(camera.position);
        lastSavedTarget.copy(controls.target);
        persistView();
      }
      updateLabels();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      viewRef.current = {
        position: camera.position.clone(),
        target: controls.target.clone(),
      };
      persistView();
      disposed = true;
      presetRef.current = null;
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.removeEventListener("end", persistView);
      controls.dispose();
      renderer.domElement.removeEventListener("webglcontextlost", onContextLost, false);
      renderer.domElement.removeEventListener("webglcontextrestored", onContextRestored, false);
      renderer.domElement.removeEventListener("pointerdown", onDown, true);
      renderer.domElement.removeEventListener("pointerup", onUp, true);
      renderer.domElement.removeEventListener("pointercancel", onCancel, true);
      renderer.domElement.removeEventListener("pointermove", onMove, true);
      for (const item of disposables) item.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === host) host.removeChild(renderer.domElement);
      markers.current.clear();
      furnitureMeshes.current.clear();
      lightPointsRef.current.clear();
      lightEffectsRef.current.clear();
      hemiLightRef.current = null;
      sunLightRef.current = null;
      scene.environment = null;
      envRT.dispose();
      sceneRef.current = null;
      sunAnchorRef.current = null;
      roomVisuals.current.clear();
      labels.current = [];
      debugRegistryRef.current.clear();
      syncTransformsRef.current = null;
      if (labelsHostRef.current) labelsHostRef.current.innerHTML = "";
    };
    // 仅在房间/家具/设备身份变化时重建；状态与选中由下方 effect 更新
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomSig, deviceSig, furnitureSig, typeSig, openingSig]);

  // 仅摆位/朝向变化时原地同步对象（主构建 effect 不会因这些字段重跑）
  useEffect(() => {
    syncTransformsRef.current?.();
  }, [furniture, devices]);

  // 选中房间/设备时只更新颜色与标记，不重建相机
  useEffect(() => {
    const accent = cssColor("--accent", 0xb4712f);
    const accentSoft = cssColor("--accent-soft", 0xf1e2cf);
    const floorColor = cssColor("--scene-floor", 0xffffff);
    const outlineColor = cssColor("--scene-outline", 0x333333);
    for (const [id, visual] of roomVisuals.current) {
      const active = id === selectedRoom;
      visual.mat.color.set(active ? accentSoft : floorColor);
      visual.mat.emissive.set(active ? accentSoft : 0x000000);
      visual.mat.emissiveIntensity = active ? 0.18 : 0;
      visual.outlineMat.color.set(active ? accent : outlineColor);
      visual.outlineMat.opacity = active ? 0.85 : 0.32;
    }
    const selectedMarkerRoom = selectedDevice
      ? markers.current.get(selectedDevice)?.roomId ?? null : null;
    for (const label of labels.current) {
      label.el.classList.toggle("active", label.roomId === selectedRoom);
      // 选中设备时隐藏同房间标签，避免标签盖住高亮标记
      label.el.style.opacity = selectedMarkerRoom === label.roomId ? "0" : "";
    }
    for (const [id, marker] of markers.current) {
      const active = id === selectedDevice;
      marker.ball.scale.setScalar(active ? 0.15 : 0.085);
      marker.ball.position.y = active ? 0.95 : 0.58;
      marker.pole.scale.y = active ? 1.7 : 1;
      marker.pole.position.y = active ? 0.47 : 0.275;
      marker.halo.visible = active;
      marker.model?.scale.setScalar(active ? 1.12 : 1);
    }
    for (const [id, mesh] of furnitureMeshes.current) {
      const active = id === selectedFurniture;
      mesh.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (!m.isMesh) return;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const item of mats) {
          const material = item as THREE.MeshStandardMaterial;
          if (!material || !("emissive" in material)) continue;
          material.emissive.set(active ? accentSoft : 0x000000);
          material.emissiveIntensity = active ? 0.22 : 0;
        }
      });
    }
  }, [selectedRoom, selectedDevice, selectedFurniture]);

  // 设备开关/离线/灯光亮度变化时更新标记颜色与环境亮度
  useEffect(() => {
    const accent = cssColor("--accent", 0xb4712f);
    const offColor = cssColor("--scene-device-off", 0xdcdcdc);
    const offlineColor = cssColor("--offline", 0x999999);
    for (const d of devices) {
      const marker = markers.current.get(d.id);
      if (!marker) continue;
      const offline = d.state?.online === false;
      const on = d.state?.power === true
        || (d.type === "curtain" && Number(d.state?.position ?? 0) > 0);
      const material = marker.ball.material as THREE.MeshStandardMaterial;
      material.color.set(offline ? offlineColor : on ? accent : offColor);
      material.emissive.set(on && !offline ? accent : 0x000000);
      material.emissiveIntensity = on && !offline ? 0.35 : 0;
      marker.ring.visible = on && !offline;
    }
    applySceneLighting({
      devices,
      hemi: hemiLightRef.current,
      sun: sunLightRef.current,
      points: lightPointsRef.current,
      markers: markers.current,
      hour: timeOfDay,
      scene: sceneRef.current,
      sunAnchor: sunAnchorRef.current,
      dayBg: dayBgRef.current,
      effects: lightEffectsRef.current,
    });
  }, [devices, timeOfDay]);

  // 实时同步当前时间：光照按 30 秒节奏刷新（太阳高度变化很慢，避免每秒重算光照/重渲染），
  // 时钟文本由 LiveClock 每秒独立刷新
  useEffect(() => {
    if (!liveSync) return;
    const sync = () => setTimeOfDay(currentTimeOfDay());
    sync();
    const id = window.setInterval(sync, 30_000);
    return () => window.clearInterval(id);
  }, [liveSync]);

  const selectedRoomData = rooms.find((r) => r.id === selectedRoom) ?? null;
  const selectedDeviceData = devices.find((d) => d.id === selectedDevice) ?? null;
  const summary = selectedDeviceData ? stateSummary(selectedDeviceData) : [];
  const renderable = devices.filter(canRender).length;
  const houseOn = devices.filter((d) => d.state?.power).length;
  const on = selectedDeviceData?.state?.power === true;
  const sensorSelected = !!selectedDeviceData && !canRender(selectedDeviceData);
  const selectedFurnitureData = furniture.find((f) => f.id === selectedFurniture) ?? null;
  const hudExpanded = hudMode === "open"
    || (hudMode === "auto" && (!!selectedDeviceData || !!selectedFurnitureData));
  const hudBrief = selectedDeviceData
    ? `${rooms.find((r) => r.id === selectedDeviceData.roomId)?.name ?? ""} · ${selectedDeviceData.name}`
    : selectedFurnitureData
      ? `${rooms.find((r) => r.id === selectedFurnitureData.roomId)?.name ?? ""} · ${selectedFurnitureData.name}`
      : `${selectedRoomData?.name ?? "全屋"} · ${renderable} 台可控设备 · ${furniture.length} 件家具`;
  const canRotate = !!selectedFurnitureData || (!!selectedDeviceData && canRender(selectedDeviceData));
  const persistedAngle = selectedFurnitureData
    ? selectedFurnitureData.rotation
    : selectedDeviceData && canRender(selectedDeviceData)
      ? Number(selectedDeviceData.rotation ?? 0)
      : 0;
  const displayAngle = normalizeAngle(draftAngle ?? persistedAngle);
  const debugKey = selectedFurniture
    ? `furniture:${selectedFurniture}`
    : selectedDevice ? `device:${selectedDevice}` : null;
  const debugName = selectedFurnitureData?.name ?? selectedDeviceData?.name ?? "";
  const debugNoModel = !!selectedDeviceData && !canRender(selectedDeviceData);
  const debugOffset = debugKey ? calibration[debugKey] ?? DEBUG_OFFSET_ZERO : DEBUG_OFFSET_ZERO;

  const nudgeDebug = (field: keyof DebugOffset, delta: number) => {
    if (!debugKey) return;
    const cur = calibrationRef.current[debugKey] ?? DEBUG_OFFSET_ZERO;
    setOffsetFor(debugKey, { ...cur, [field]: cur[field] + delta });
  };
  const setDebugValue = (field: keyof DebugOffset, value: number) => {
    if (!debugKey || !Number.isFinite(value)) return;
    const cur = calibrationRef.current[debugKey] ?? DEBUG_OFFSET_ZERO;
    setOffsetFor(debugKey, { ...cur, [field]: value });
  };
  const handleCopyCalibration = async () => {
    const text = JSON.stringify(calibrationRef.current, null, 2);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        throw new Error("clipboard unavailable");
      }
      setCopyTip("已复制配置 JSON");
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        if (ok) setCopyTip("已复制配置 JSON");
        else throw new Error("execCommand failed");
      } catch {
        console.info("[3D 校准配置]", text);
        setCopyTip("无法写入剪贴板，已输出到控制台");
      }
    }
    window.setTimeout(() => setCopyTip(""), 2400);
  };

  // 调试模式键盘微调：方向键 X/Y、[ ] 高度、, . 旋转；Esc 退出调试
  useEffect(() => {
    if (!debugMode) return;
    const onKey = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" || target.isContentEditable)) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        setDebugMode(false);
        return;
      }
      if (!debugKey) return;
      const step = debugStep * (ev.shiftKey ? 5 : 1);
      let field: keyof DebugOffset | null = null;
      let delta = 0;
      if (ev.key === "ArrowLeft") { field = "dx"; delta = -step; }
      else if (ev.key === "ArrowRight") { field = "dx"; delta = step; }
      else if (ev.key === "ArrowUp") { field = "dy"; delta = -step; }
      else if (ev.key === "ArrowDown") { field = "dy"; delta = step; }
      else if (ev.key === "[") { field = "dz"; delta = -step; }
      else if (ev.key === "]") { field = "dz"; delta = step; }
      else if (ev.key === ",") { field = "rot"; delta = -step; }
      else if (ev.key === ".") { field = "rot"; delta = step; }
      if (!field) return;
      ev.preventDefault();
      ev.stopPropagation();
      const cur = calibrationRef.current[debugKey] ?? DEBUG_OFFSET_ZERO;
      setOffsetFor(debugKey, { ...cur, [field]: cur[field] + delta });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [debugMode, debugKey, debugStep, setOffsetFor]);

  useEffect(() => {
    setDraftAngle(null);
  }, [selectedFurniture, selectedDevice]);

  const previewSelectedAngle = (raw: number) => {
    if (!Number.isFinite(raw)) return;
    const angle = normalizeAngle(raw);
    setDraftAngle(angle);
    if (selectedFurnitureData) {
      const mesh = furnitureMeshes.current.get(selectedFurnitureData.id);
      const dbgRot = calibrationRef.current[`furniture:${selectedFurnitureData.id}`]?.rot ?? 0;
      if (mesh) mesh.rotation.y = ((angle + dbgRot) * Math.PI) / 180;
    } else if (selectedDeviceData && canRender(selectedDeviceData)) {
      const model = markers.current.get(selectedDeviceData.id)?.model;
      if (model) {
        const base = Number(model.userData.baseRotY ?? 0);
        const dbgRot = calibrationRef.current[`device:${selectedDeviceData.id}`]?.rot ?? 0;
        model.rotation.y = base + ((angle + dbgRot) * Math.PI) / 180;
      }
    }
  };

  const commitAngle = (raw?: number) => {
    if (!canRotate) return;
    const value = raw ?? draftAngle;
    if (value === null || value === undefined) return;
    const angle = normalizeAngle(value);
    setDraftAngle(null);
    if (selectedFurnitureData) {
      const f = selectedFurnitureData;
      const t = types.find((item) => item.id === f.typeId);
      const room = rooms.find((item) => item.id === f.roomId);
      const w = t?.w ?? 80;
      const h = t?.h ?? 60;
      const valid = !!room && furnitureFitsRoom(room, f.x, f.y, w, h, angle)
        && !furnitureOverlapsOthers(f.x, f.y, w, h, angle, f.roomId, f.id, furniture, types);
      if (!valid) {
        // 旋转后会越界或穿模：回退预览，保持原角度，并提示原因
        previewSelectedAngle(persistedAngle);
        props.onNotice?.("旋转后会超出房间或与同房间家具重叠，已保持原角度", true);
        return;
      }
      void props.onRotateFurniture(f.id, angle);
    } else if (selectedDeviceData) {
      void props.onRotateDevice(selectedDeviceData.id, angle);
    }
  };

  const rotateSelected = (delta: number) => {
    if (!canRotate) return;
    const next = normalizeAngle((draftAngle ?? persistedAngle) + delta);
    previewSelectedAngle(next);
    commitAngle(next);
  };

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (debugMode) return;
      const target = ev.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" || target.isContentEditable)) return;
      const key = ev.key.toLowerCase();
      if (key !== "q" && key !== "e") return;
      const step = ev.shiftKey ? 1 : 5;
      const delta = (key === "q" ? -1 : 1) * step;
      if (selectedFurniture) {
        const f = furniture.find((item) => item.id === selectedFurniture);
        if (!f) return;
        const next = normalizeAngle(f.rotation + delta);
        const t = types.find((item) => item.id === f.typeId);
        const room = rooms.find((item) => item.id === f.roomId);
        const w = t?.w ?? 80;
        const h = t?.h ?? 60;
        const valid = !!room && furnitureFitsRoom(room, f.x, f.y, w, h, next)
          && !furnitureOverlapsOthers(f.x, f.y, w, h, next, f.roomId, f.id, furniture, types);
        if (!valid) {
          props.onNotice?.("旋转后会超出房间或与同房间家具重叠，已保持原角度", true);
          return;
        }
        ev.preventDefault();
        void props.onRotateFurniture(f.id, next);
      } else if (selectedDevice) {
        const d = devices.find((item) => item.id === selectedDevice);
        if (!d || !canRender(d)) return;
        ev.preventDefault();
        void props.onRotateDevice(d.id, normalizeAngle(Number(d.rotation ?? 0) + delta));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedFurniture, selectedDevice, furniture, devices, rooms, types, debugMode,
      props.onRotateFurniture, props.onRotateDevice, props.onNotice]);

  return (
    <div className="scene3d">
      <div className="scene3d-host" ref={hostRef} />
      <div className="scene3d-labels" ref={labelsHostRef} />
      <div className="scene3d-hud" data-open={hudExpanded ? "1" : "0"}>
        <div className="hud-row">
          <div className="scene3d-title">
            <b>{selectedDeviceData?.name ?? selectedFurnitureData?.name ?? "全屋 3D 沙盘"}</b>
            <span className={on && !sensorSelected ? "scene3d-state on" : "scene3d-state"}>
              {sensorSelected ? "仅数据" : selectedFurnitureData ? "可旋转" : selectedDeviceData ? (on ? "已开启" : "已关闭") : "可交互"}
            </span>
          </div>
          <button type="button" className="icon-btn hud-toggle" aria-expanded={hudExpanded}
            aria-controls="scene3d-hud-body" title={hudExpanded ? "收起信息面板" : "展开信息面板"}
            onClick={() => setHudMode(hudExpanded ? "collapsed" : "open")}>
            {hudExpanded ? "▾" : "▸"}
          </button>
        </div>
        {hudExpanded ? (
          <div id="scene3d-hud-body">
            <p className="scene3d-room">
              {selectedDeviceData
                ? `${rooms.find((r) => r.id === selectedDeviceData.roomId)?.name ?? ""} · 点击其他房间或设备切换`
                : selectedFurnitureData
                  ? `${rooms.find((r) => r.id === selectedFurnitureData.roomId)?.name ?? ""} · 拖动移动，可用下方滑块/角度精细旋转`
                  : `${selectedRoomData?.name ?? "全屋"} · ${rooms.length} 个空间 · ${renderable} 台可控设备`}
            </p>
            {selectedDeviceData ? (
              sensorSelected ? (
                <p className="scene3d-tip">该设备只提供数据，不生成 3D 实体；可在右侧面板查看数值。</p>
              ) : summary.length > 0 && (
                <div className="scene3d-kv">
                  {summary.map((r) => (
                    <div key={r.k}><span>{r.k}</span><b>{r.v}</b></div>
                  ))}
                </div>
              )
            ) : (
              <div className="scene3d-kv">
                <div><span>全屋开启</span><b>{houseOn} / {devices.length}</b></div>
                <div><span>家具</span><b>{furniture.length} 件</b></div>
                <div><span>3D 设备</span><b>{renderable} 台</b></div>
                <div><span>数据传感器</span><b>{devices.length - renderable} 个</b></div>
              </div>
            )}
            <p className="scene3d-tip">拖动空白旋转视角 · 拖动设备或家具移动 · 选中后 Q/E 每次转 5°（Shift 转 1°）· 右上角「调试」可微调模型偏移 · Esc 退出</p>
            <div className="scene3d-time-row" title="光照时间会实时影响太阳、天空和阴影">
              <span>光照时间</span>
              <input type="range" min={0} max={24} step={0.25} value={Number(timeOfDay.toFixed(2))}
                onChange={(e) => { setLiveSync(false); setTimeOfDay(Number(e.target.value)); }}
                aria-label="光照时间" />
              <LiveClock liveSync={liveSync} timeOfDay={timeOfDay} />
              <button className="icon-btn text" onClick={() => setTimeOfDay(currentTimeOfDay())}
                title="将光照时间设置为当前时间（仅同步一次）">同步当前</button>
              <label className="scene3d-live-sync" title="开启后光照时间每秒跟随系统当前时间刷新">
                <input type="checkbox" checked={liveSync}
                  onChange={(e) => { setLiveSync(e.target.checked); if (e.target.checked) setTimeOfDay(currentTimeOfDay()); }} />
                <span>{liveSync ? "实时同步中" : "实时同步当前时间"}</span>
              </label>
            </div>
          </div>
        ) : (
          <p className="scene3d-brief">{hudBrief}</p>
        )}
      </div>
      <div className="scene3d-actions">
        <button className="icon-btn text" onClick={() => presetRef.current?.("top")}
          title="切换到正俯视角">俯视</button>
        <button className="icon-btn text" onClick={() => resetRef.current()}>环视复位</button>
        <button type="button" className={debugMode ? "icon-btn text active" : "icon-btn text"}
          aria-pressed={debugMode}
          title="调试模式：选中设备或家具后微调其模型显示偏移（仅保存在本机浏览器）"
          onClick={() => setDebugMode((v) => !v)}>{debugMode ? "退出调试" : "调试"}</button>
        <button className="icon-btn text" onClick={onExit}>退出 3D</button>
      </div>
      {debugMode && (
        <div className="scene3d-debug" role="region" aria-label="3D 模型调试校准">
          <div className="dbg-head">
            <b>调试模式 · 模型校准</b>
            <span className="dbg-sub">仅本机保存 · Esc 退出</span>
          </div>
          {debugKey ? (
            debugNoModel ? (
              <p className="dbg-hint">「{debugName}」只提供数据，没有 3D 模型可校准；请选择设备或家具。</p>
            ) : (
              <>
                <p className="dbg-target" title={debugKey}>
                  当前对象：{debugName} <code>{debugKey}</code>
                </p>
                <div className="dbg-steps" role="group" aria-label="调整步长">
                  <span>步长</span>
                  {[0.5, 1, 5, 10].map((v) => (
                    <button key={v} type="button"
                      className={debugStep === v ? "dbg-chip active" : "dbg-chip"}
                      aria-pressed={debugStep === v}
                      onClick={() => setDebugStep(v)}>{v}</button>
                  ))}
                  <span className="dbg-unit">cm / °</span>
                </div>
                {([
                  ["dx", "X 水平", "向东为正（平面图 X 轴）"],
                  ["dy", "Y 水平", "向南为正（平面图 Y 轴）"],
                  ["dz", "Z 高度", "向上为正"],
                  ["rot", "旋转", "顺时针为正（度）"],
                ] as [keyof DebugOffset, string, string][]).map(([field, label, hint]) => (
                  <div className="dbg-row" key={field}>
                    <span className="dbg-label" title={hint}>{label}</span>
                    <button type="button" className="dbg-btn" aria-label={`${label} 减少`}
                      onClick={() => nudgeDebug(field, -debugStep)}>−</button>
                    <input className="dbg-num" type="number" step={debugStep}
                      value={Number(debugOffset[field].toFixed(2))}
                      aria-label={`${label} 偏移`}
                      onChange={(e) => setDebugValue(field, Number(e.target.value))} />
                    <button type="button" className="dbg-btn" aria-label={`${label} 增加`}
                      onClick={() => nudgeDebug(field, debugStep)}>+</button>
                    <span className="dbg-unit">{field === "rot" ? "°" : "cm"}</span>
                  </div>
                ))}
                <p className="dbg-hint">
                  方向键调整 X/Y · [ ] 调整高度 · , . 调整旋转（按住 Shift 为 5 倍步长）；
                  调试模式下模型拖动已禁用，可在空白处拖动旋转视角。
                </p>
                <div className="dbg-actions">
                  <button type="button" className="btn small ghost" onClick={() => resetOffsets(debugKey)}>重置此对象</button>
                  <button type="button" className="btn small ghost" onClick={() => resetOffsets()}>全部重置</button>
                  <button type="button" className="btn small ghost" onClick={() => void handleCopyCalibration()}>复制配置</button>
                  {copyTip && <span className="dbg-tip" role="status">{copyTip}</span>}
                </div>
              </>
            )
          ) : (
            <p className="dbg-hint">
              在 3D 场景中点击设备或家具选中后，用面板按钮 / 方向键微调它的模型显示位置与朝向；
              偏移只影响本机显示，不改变房间、设备与家具的业务坐标。
            </p>
          )}
        </div>
      )}
      {canRotate && !debugMode && (
        <div className="scene3d-rotate" role="group" aria-label="旋转选中对象">
          <button className="icon-btn text" onClick={() => rotateSelected(-5)}
            title="逆时针 5°（Shift+Q 为 1°）">↺ −5°</button>
          <button className="icon-btn text" onClick={() => rotateSelected(5)}
            title="顺时针 5°（Shift+E 为 1°）">+5° ↻</button>
          <label className="scene3d-angle">
            <span>角度</span>
            <input type="number" min={0} max={359} step={1} value={displayAngle}
              onChange={(e) => previewSelectedAngle(Number(e.target.value))}
              onBlur={() => commitAngle()}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  commitAngle();
                  e.currentTarget.blur();
                }
              }}
              aria-label="旋转角度" />
            <span>°</span>
          </label>
          <input className="scene3d-angle-range" type="range" min={0} max={359} step={1}
            value={displayAngle}
            onChange={(e) => previewSelectedAngle(Number(e.target.value))}
            onPointerUp={() => commitAngle()}
            onTouchEnd={() => commitAngle()}
            onKeyUp={() => commitAngle()}
            aria-label="拖动调整旋转角度" />
        </div>
      )}
      <div className="scene3d-legend">
        <span><i className="dot on" /> 开启设备</span>
        <span><i className="dot" /> 关闭设备</span>
        <span><i className="halo" /> 当前选择</span>
        <span className="scene3d-sensor-note">温湿度/人体/烟感仅数据，不渲染</span>
      </div>
    </div>
  );
}
