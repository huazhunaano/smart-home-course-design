import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { Device, Furniture, FurnitureType, Room } from "../types";
import { bbox, centroid, devicePositions, pointInPolygon } from "../layout";

const CM = 0.01; // 平面图单位 cm → 3D 米
const WALL_H = 1.2;
const WALL_T = 0.1;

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
  "light-ceiling": { file: "light-ceiling.glb", size: 0.5, mount: "center", y: 1.12 },
  "light-wall": { file: "light-wall.glb", size: 0.34, mount: "wall", y: 1.0 },
  "light-table": { file: "light-table.glb", size: 0.42, mount: "table", y: 0.52 },
  "light-night": { file: "light-wall.glb", size: 0.3, mount: "wall", y: 0.8 },
  ac: { file: "ac.glb", size: 0.95, mount: "wall", y: 1.02 },
  curtain: { file: "curtain.glb", size: 1.05, mount: "wall", y: 0.56 },
  tv: { file: "tv.glb", size: 0.92, mount: "table", y: 0.5 },
  speaker: { file: "speaker.glb", size: 0.34, mount: "floor" },
  purifier: { file: "purifier.glb", size: 0.62, mount: "floor" },
  robot: { file: "robot.glb", size: 0.35, mount: "floor" },
  hood: { file: "hood.glb", size: 0.8, mount: "wall", y: 1.0 },
  dishwasher: { file: "dishwasher.glb", size: 0.85, mount: "floor" },
  ricecooker: { file: "ricecooker.glb", size: 0.32, mount: "table", y: 0.72 },
  fridge: { file: "fridge.glb", size: 1.85, mount: "floor" },
  socket: { file: "socket.glb", size: 0.14, mount: "wall", y: 0.35 },
  waterheater: { file: "waterheater.glb", size: 0.82, mount: "floor" },
  washer: { file: "washer.glb", size: 0.9, mount: "floor" },
  lock: { file: "lock.glb", size: 0.26, mount: "wall", y: 1.0 },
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

const FURNITURE_H: Record<string, number> = {
  sofa: 0.75,
  bed_double: 0.45,
  bed_single: 0.45,
  wardrobe: 1.9,
  dining_table: 0.72,
  tv_cabinet: 0.45,
  desk: 0.72,
  nightstand: 0.5,
};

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
  const hint = DEVICE_LAYOUT[device.id];
  let [px, py] = hintPoint(hint, room, furniture, types, fallback);
  if (typeof device.x === "number" && typeof device.y === "number") {
    px = device.x;
    py = device.y;
  }
  if (!spec) return { x: wx(px), z: wz(py), rot: 0 };
  const wallHugging = spec.mount === "wall" || (spec.mount === "floor" && hint?.kind === "wall");
  if (wallHugging) {
    const inset = spec.mount === "floor"
      ? Math.max(0.18, Math.min(0.34, spec.size * 0.25))
      : 0.18;
    return { ...wallAnchor(room, px, py, inset), wallInset: inset };
  }
  return { x: wx(px), z: wz(py), rot: 0 };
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
  return FURNITURE_H[bound.typeId];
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
};

function furnitureCorners(x: number, y: number, w: number, h: number, rotation: number): [number, number][] {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const rad = (rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const out: [number, number][] = [];
  for (const [px, py] of [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] as [number, number][]) {
    out.push([
      cx + (px - cx) * cos - (py - cy) * sin,
      cy + (px - cx) * sin + (py - cy) * cos,
    ]);
  }
  return out;
}

function furnitureFitsRoom(room: Room, x: number, y: number, w: number, h: number, rotation: number): boolean {
  const corners = furnitureCorners(x, y, w, h, rotation);
  if (!corners.every(([px, py]) => pointInPolygon(px, py, room.polygon))) return false;
  const cx = corners.reduce((sum, point) => sum + point[0], 0) / 4;
  const cy = corners.reduce((sum, point) => sum + point[1], 0) / 4;
  return pointInPolygon(cx, cy, room.polygon);
}

function normalizeAngle(value: number): number {
  return ((Math.round(value) % 360) + 360) % 360;
}

function markerObjects(
  id: string,
  markers: Map<string, Marker>,
  points: Map<string, THREE.PointLight>,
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
  selectedRoom: string | null;
  selectedDevice: string | null;
  selectedFurniture: string | null;
  onSelectRoom: (id: string) => void;
  onSelectDevice: (id: string) => void;
  onSelectFurniture: (id: string) => void;
  onMoveFurniture: (id: string, x: number, y: number) => void | Promise<void>;
  onMoveDevice: (id: string, x: number, y: number) => void | Promise<void>;
  onRotateFurniture: (id: string, rotation: number) => void | Promise<void>;
  onRotateDevice: (id: string, rotation: number) => void | Promise<void>;
  onExit: () => void;
};

type RoomVisual = {
  mat: THREE.MeshStandardMaterial;
  outlineMat: THREE.LineBasicMaterial;
};

type Marker = {
  ball: THREE.Mesh;
  pole: THREE.Mesh;
  hit: THREE.Mesh;
  ring: THREE.Mesh;
  halo: THREE.Mesh;
  roomId: string;
  model?: THREE.Group;
};

const LIGHT_BASE_HEMI = 0.95;
const LIGHT_BASE_SUN = 1.05;
const LIGHT_BOOST = 1.1;
const LIGHT_POINT_MAX = 4.5;

function lightLevel(device: Device): number {
  if (device.type !== "light" || device.state?.online === false || device.state?.power !== true) return 0;
  const raw = Number(device.state?.brightness ?? 0);
  if (!Number.isFinite(raw)) return 0;
  return Math.min(1, Math.max(0, raw / 100));
}

function applySceneLighting(
  devices: Device[],
  hemi: THREE.HemisphereLight | null,
  sun: THREE.DirectionalLight | null,
  points: Map<string, THREE.PointLight>,
  markers: Map<string, Marker>,
) {
  const lights = devices.filter((d) => d.type === "light");
  let total = 0;
  for (const d of lights) {
    const level = lightLevel(d);
    total += level;
    const point = points.get(d.id);
    if (point) {
      point.intensity = level * LIGHT_POINT_MAX;
      point.visible = level > 0;
    }
    const marker = markers.get(d.id);
    if (marker) {
      const material = marker.ball.material as THREE.MeshStandardMaterial;
      material.emissiveIntensity = level > 0 ? 0.18 + level * 0.72 : 0;
    }
  }
  const factor = Math.min(1, total / 3);
  if (hemi) hemi.intensity = LIGHT_BASE_HEMI + factor * LIGHT_BOOST;
  if (sun) sun.intensity = LIGHT_BASE_SUN + factor * LIGHT_BOOST;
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
  const { rooms, devices, furniture, types, selectedRoom, selectedDevice, selectedFurniture, onExit } = props;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const labelsHostRef = useRef<HTMLDivElement | null>(null);
  const resetRef = useRef<() => void>(() => {});
  const markers = useRef(new Map<string, Marker>());
  const roomVisuals = useRef(new Map<string, RoomVisual>());
  const furnitureMeshes = useRef(new Map<string, THREE.Mesh>());
  const viewRef = useRef<{ position: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const lightPointsRef = useRef(new Map<string, THREE.PointLight>());
  const hemiLightRef = useRef<THREE.HemisphereLight | null>(null);
  const sunLightRef = useRef<THREE.DirectionalLight | null>(null);
  const labels = useRef<Label[]>([]);
  const selectedRef = useRef(selectedDevice);
  selectedRef.current = selectedDevice;
  const [draftAngle, setDraftAngle] = useState<number | null>(null);
  const callbacks = useRef({
    onSelectRoom: props.onSelectRoom,
    onSelectDevice: props.onSelectDevice,
    onSelectFurniture: props.onSelectFurniture,
    onMoveFurniture: props.onMoveFurniture,
    onMoveDevice: props.onMoveDevice,
  });
  callbacks.current = {
    onSelectRoom: props.onSelectRoom,
    onSelectDevice: props.onSelectDevice,
    onSelectFurniture: props.onSelectFurniture,
    onMoveFurniture: props.onMoveFurniture,
    onMoveDevice: props.onMoveDevice,
  };

  const roomSig = rooms.map((r) =>
    `${r.id}:${r.name}:${r.polygon.map((p) => p.join(",")).join(";")}:` +
    `${(r.walls ?? []).map((w) => w.join(",")).join(";")}`).join("|");
  const deviceSig = devices.map((d) => `${d.id}:${d.roomId}:${d.type}:${d.x ?? ""}:${d.y ?? ""}:${d.rotation ?? ""}`).join("|");
  const furnitureSig = furniture.map((f) =>
    `${f.id}:${f.roomId}:${f.typeId}:${f.x}:${f.y}:${f.rotation}:${f.deviceId ?? ""}`).join("|");
  const typeSig = types.map((t) => `${t.id}:${t.w}:${t.h}`).join("|");

  useEffect(() => {
    const host = hostRef.current;
    if (!host || rooms.length === 0) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(cssColor("--scene-bg", 0xf6f6f6));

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
    host.appendChild(renderer.domElement);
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
    const savedView = viewRef.current;
    if (savedView) {
      camera.position.copy(savedView.position);
      controls.target.copy(savedView.target);
    }
    controls.update();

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
    scene.add(sun);
    sunLightRef.current = sun;
    lightPointsRef.current.clear();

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
        roughness: 0.95, side: THREE.DoubleSide,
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

    // 墙体：相邻房间的共享墙去重，避免双层墙面闪烁
    const seenWalls = new Set<string>();
    for (const room of rooms) {
      const segs: number[][] = room.walls && room.walls.length
        ? room.walls
        : room.polygon.map((p, i) => {
            const q = room.polygon[(i + 1) % room.polygon.length];
            return [p[0], p[1], q[0], q[1]];
          });
      for (const [axCm, azCm, bxCm, bzCm] of segs) {
        const a = `${axCm.toFixed(1)},${azCm.toFixed(1)}`;
        const b = `${bxCm.toFixed(1)},${bzCm.toFixed(1)}`;
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        if (seenWalls.has(key)) continue;
        seenWalls.add(key);
        const ax = wx(axCm), az = wz(azCm);
        const bx = wx(bxCm), bz = wz(bzCm);
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 0.01) continue;
        const wall = box(len, WALL_H, WALL_T, cssColor("--scene-wall", 0xdedede));
        wall.position.set((ax + bx) / 2, WALL_H / 2, (az + bz) / 2);
        wall.rotation.y = Math.atan2(-(bz - az), bx - ax);
        scene.add(wall);
      }
    }

    // 全屋家具
    furnitureMeshes.current.clear();
    const typeMap = new Map(types.map((t) => [t.id, t]));
    for (const f of furniture) {
      const t = typeMap.get(f.typeId);
      const w = (t?.w ?? 80) * CM;
      const d = (t?.h ?? 60) * CM;
      const h = FURNITURE_H[f.typeId] ?? 0.65;
      const mesh = box(w, h, d, cssColor("--scene-furniture", 0xebebeb));
      mesh.position.set(wx(f.x) + w / 2, h / 2, wz(f.y) - d / 2);
      mesh.rotation.y = (f.rotation * Math.PI) / 180;
      mesh.userData.furnitureId = f.id;
      mesh.userData.roomId = f.roomId;
      scene.add(mesh);
      pickables.push(mesh);
      furnitureMeshes.current.set(f.id, mesh);
    }

    // 设备标记：只渲染可控设备；传感器不进入 3D
    markers.current.clear();
    const positions = devicePositions(rooms, devices, furniture, types);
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
    ) => {
      if (!spec) {
        // 未知设备类型的通用占位体，避免在 3D 中“消失”
        const holder = new THREE.Group();
        holder.position.set(anchor.x, 0.16, anchor.z);
        const box = new THREE.Mesh(
          new THREE.BoxGeometry(0.3, 0.3, 0.3),
          new THREE.MeshStandardMaterial({
            color: cssColor("--scene-device-off", 0xdcdcdc), roughness: 0.55, metalness: 0.05,
          }),
        );
        box.castShadow = true;
        box.receiveShadow = true;
        holder.add(box);
        scene.add(holder);
        disposables.push(box.geometry, box.material as THREE.Material);
        marker.model = holder;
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
      }).catch(() => undefined);
    };

    for (const d of devices.filter(canRender)) {
      const room = rooms.find((r) => r.id === d.roomId);
      if (!room) continue;
      const basePos = positions.get(d.id) ?? centroid(room.polygon);
      const { kind, spec } = modelFor(d);
      const anchor = resolveDeviceAnchor(d, room, furniture, types, basePos, spec);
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

      markers.current.set(d.id, { ball, pole, hit, ring, halo, roomId: d.roomId });
      attachModel(d, kind, spec, anchor, markers.current.get(d.id)!);
      if (d.type === "light") {
        const marker = markers.current.get(d.id)!;
        const point = new THREE.PointLight(0xffe4c0, 0, 5.5, 2);
        point.position.copy(marker.model?.position ?? marker.ball.position);
        scene.add(point);
        lightPointsRef.current.set(d.id, point);
      }
    }

    applySceneLighting(devices, hemi, sun, lightPointsRef.current, markers.current);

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
      return raycaster.intersectObjects(pickables, false);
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
      const startPoint = groundPoint(ev);
      if (!startPoint) return;
      if (deviceId) {
        const d = devices.find((item) => item.id === deviceId);
        const room = d ? rooms.find((item) => item.id === d.roomId) : null;
        const marker = markers.current.get(deviceId);
        if (!d || !room || !marker) return;
        const anchorObj = marker.model ?? marker.ball;
        const originX = anchorObj.position.x / CM;
        const originY = -anchorObj.position.z / CM;
        drag = {
          kind: "device", id: deviceId, room,
          startClientX: ev.clientX, startClientY: ev.clientY,
          startPoint, moved: false,
          objects: markerObjects(deviceId, markers.current, lightPointsRef.current),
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
            objects.push(...markerObjects(f.deviceId, markers.current, lightPointsRef.current));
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
            void callbacks.current.onMoveDevice(current.id, current.lastX, current.lastY);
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
        const nx = Math.round(drag.originX + dxCm);
        const ny = Math.round(drag.originY + dyCm);
        if (!furnitureFitsRoom(drag.room, nx, ny, drag.widthCm, drag.heightCm, drag.rotation)) return;
        drag.lastX = nx;
        drag.lastY = ny;
      } else {
        const b = bbox(drag.room.polygon);
        let nx = Math.round((drag.originX + dxCm) / 10) * 10;
        let ny = Math.round((drag.originY + dyCm) / 10) * 10;
        nx = Math.min(Math.max(nx, b.x1), b.x2);
        ny = Math.min(Math.max(ny, b.y1), b.y2);
        if (!pointInPolygon(nx, ny, drag.room.polygon)) return;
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
    const animate = () => {
      raf = requestAnimationFrame(animate);
      const t = clock.getElapsedTime();
      for (const m of markers.current.values()) {
        if (m.halo.visible) m.halo.scale.setScalar(1 + Math.sin(t * 2.4) * 0.08);
      }
      controls.update();
      updateLabels();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      viewRef.current = {
        position: camera.position.clone(),
        target: controls.target.clone(),
      };
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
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
      hemiLightRef.current = null;
      sunLightRef.current = null;
      roomVisuals.current.clear();
      labels.current = [];
      if (labelsHostRef.current) labelsHostRef.current.innerHTML = "";
    };
    // 仅在房间/家具/设备身份变化时重建；状态与选中由下方 effect 更新
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomSig, deviceSig, furnitureSig, typeSig]);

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
      const material = mesh.material as THREE.MeshStandardMaterial;
      const active = id === selectedFurniture;
      material.emissive.set(active ? accentSoft : 0x000000);
      material.emissiveIntensity = active ? 0.22 : 0;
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
    applySceneLighting(devices, hemiLightRef.current, sunLightRef.current, lightPointsRef.current, markers.current);
  }, [devices]);

  const selectedRoomData = rooms.find((r) => r.id === selectedRoom) ?? null;
  const selectedDeviceData = devices.find((d) => d.id === selectedDevice) ?? null;
  const summary = selectedDeviceData ? stateSummary(selectedDeviceData) : [];
  const renderable = devices.filter(canRender).length;
  const houseOn = devices.filter((d) => d.state?.power).length;
  const on = selectedDeviceData?.state?.power === true;
  const sensorSelected = !!selectedDeviceData && !canRender(selectedDeviceData);
  const selectedFurnitureData = furniture.find((f) => f.id === selectedFurniture) ?? null;
  const canRotate = !!selectedFurnitureData || (!!selectedDeviceData && canRender(selectedDeviceData));
  const persistedAngle = selectedFurnitureData
    ? selectedFurnitureData.rotation
    : selectedDeviceData && canRender(selectedDeviceData)
      ? Number(selectedDeviceData.rotation ?? 0)
      : 0;
  const displayAngle = normalizeAngle(draftAngle ?? persistedAngle);

  useEffect(() => {
    setDraftAngle(null);
  }, [selectedFurniture, selectedDevice]);

  const previewSelectedAngle = (raw: number) => {
    if (!Number.isFinite(raw)) return;
    const angle = normalizeAngle(raw);
    setDraftAngle(angle);
    if (selectedFurnitureData) {
      const mesh = furnitureMeshes.current.get(selectedFurnitureData.id);
      if (mesh) mesh.rotation.y = (angle * Math.PI) / 180;
    } else if (selectedDeviceData && canRender(selectedDeviceData)) {
      const model = markers.current.get(selectedDeviceData.id)?.model;
      if (model) {
        const base = Number(model.userData.baseRotY ?? 0);
        model.rotation.y = base + (angle * Math.PI) / 180;
      }
    }
  };

  const furnitureAngleFits = (item: Furniture, angle: number) => {
    const room = rooms.find((r) => r.id === item.roomId);
    const type = types.find((t) => t.id === item.typeId);
    if (!room) return false;
    return furnitureFitsRoom(room, item.x, item.y, type?.w ?? 80, type?.h ?? 60, angle);
  };

  const commitAngle = (raw?: number) => {
    if (!canRotate) return;
    const value = raw ?? draftAngle;
    if (value === null || value === undefined) return;
    const angle = normalizeAngle(value);
    setDraftAngle(null);
    if (selectedFurnitureData) {
      if (!furnitureAngleFits(selectedFurnitureData, angle)) {
        const mesh = furnitureMeshes.current.get(selectedFurnitureData.id);
        if (mesh) mesh.rotation.y = (selectedFurnitureData.rotation * Math.PI) / 180;
        return;
      }
      void props.onRotateFurniture(selectedFurnitureData.id, angle);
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
        const room = rooms.find((r) => r.id === f.roomId);
        const type = types.find((t) => t.id === f.typeId);
        if (!room || !furnitureFitsRoom(room, f.x, f.y, type?.w ?? 80, type?.h ?? 60, next)) return;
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
  }, [selectedFurniture, selectedDevice, furniture, devices, rooms, types,
      props.onRotateFurniture, props.onRotateDevice]);

  return (
    <div className="scene3d">
      <div className="scene3d-host" ref={hostRef} />
      <div className="scene3d-labels" ref={labelsHostRef} />
      <div className="scene3d-hud">
        <div className="scene3d-title">
          <b>{selectedDeviceData?.name ?? selectedFurnitureData?.name ?? "全屋 3D 沙盘"}</b>
          <span className={on && !sensorSelected ? "scene3d-state on" : "scene3d-state"}>
            {sensorSelected ? "仅数据" : selectedFurnitureData ? "可旋转" : selectedDeviceData ? (on ? "已开启" : "已关闭") : "可交互"}
          </span>
        </div>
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
        <p className="scene3d-tip">拖动空白旋转视角 · 拖动设备或家具移动 · 选中后 Q/E 每次转 5°（Shift 转 1°）· 可用角度滑块精细旋转 · Esc 退出</p>
      </div>
      <div className="scene3d-actions">
        <button className="icon-btn text" onClick={() => resetRef.current()}>视角复位</button>
        <button className="icon-btn text" onClick={onExit}>退出 3D</button>
      </div>
      {canRotate && (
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
