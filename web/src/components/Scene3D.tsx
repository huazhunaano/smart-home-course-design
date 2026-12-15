import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { Device, Furniture, FurnitureType, Room } from "../types";
import { centroid, devicePositions } from "../layout";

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
  "light.elder": "light-table",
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
function wallAnchor(room: Room, xCm: number, yCm: number) {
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
  return { x: bestX + nx * 0.18, z: bestZ + nz * 0.18, rot: Math.atan2(nx, nz) };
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
  onSelectRoom: (id: string) => void;
  onSelectDevice: (id: string) => void;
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
  const { rooms, devices, furniture, types, selectedRoom, selectedDevice, onExit } = props;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const labelsHostRef = useRef<HTMLDivElement | null>(null);
  const resetRef = useRef<() => void>(() => {});
  const markers = useRef(new Map<string, Marker>());
  const roomVisuals = useRef(new Map<string, RoomVisual>());
  const labels = useRef<Label[]>([]);
  const selectedRef = useRef(selectedDevice);
  selectedRef.current = selectedDevice;
  const callbacks = useRef({ onSelectRoom: props.onSelectRoom, onSelectDevice: props.onSelectDevice });
  callbacks.current = { onSelectRoom: props.onSelectRoom, onSelectDevice: props.onSelectDevice };

  const roomSig = rooms.map((r) =>
    `${r.id}:${r.name}:${r.polygon.map((p) => p.join(",")).join(";")}:` +
    `${(r.walls ?? []).map((w) => w.join(",")).join(";")}`).join("|");
  const deviceSig = devices.map((d) => `${d.id}:${d.roomId}:${d.type}`).join("|");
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
    controls.update();

    scene.add(new THREE.HemisphereLight(
      cssColor("--scene-light", 0xffffff), cssColor("--scene-ground-light", 0xe0e0e0), 1.45));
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
    const typeMap = new Map(types.map((t) => [t.id, t]));
    for (const f of furniture) {
      const t = typeMap.get(f.typeId);
      const w = (t?.w ?? 80) * CM;
      const d = (t?.h ?? 60) * CM;
      const h = FURNITURE_H[f.typeId] ?? 0.65;
      const mesh = box(w, h, d, cssColor("--scene-furniture", 0xebebeb));
      mesh.position.set(wx(f.x) + w / 2, h / 2, wz(f.y) - d / 2);
      mesh.rotation.y = (-f.rotation * Math.PI) / 180;
      scene.add(mesh);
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

    const attachModel = (device: Device, room: Room, pxCm: number, pyCm: number, marker: Marker) => {
      const kind = MODEL_BY_DEVICE[device.id] ?? MODEL_BY_TYPE[device.type];
      const spec = kind ? MODEL_SPECS[kind] : undefined;
      if (!spec) return;
      const anchor = spec.mount === "wall"
        ? wallAnchor(room, pxCm, pyCm)
        : { x: wx(pxCm), z: wz(pyCm), rot: 0 };
      const holder = new THREE.Group();
      holder.position.set(anchor.x, spec.y ?? 0.003, anchor.z);
      holder.rotation.y = anchor.rot + (spec.turn ?? 0);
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
          holder.position.y = spec.mount === "table" ? (spec.y ?? 0.5) : 0.003;
        } else {
          content.position.y = -center.y;
          holder.position.y = spec.y ?? 0.8;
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
      const [cx, cy] = positions.get(d.id) ?? centroid(room.polygon);
      const x = wx(cx);
      const z = wz(cy);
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
      attachModel(d, room, cx, cy, markers.current.get(d.id)!);
    }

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
    };

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const pick = (ev: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      return raycaster.intersectObjects(pickables, false);
    };
    let downX = 0;
    let downY = 0;
    const onDown = (ev: PointerEvent) => { downX = ev.clientX; downY = ev.clientY; };
    const onUp = (ev: PointerEvent) => {
      if (Math.hypot(ev.clientX - downX, ev.clientY - downY) > 6) return;
      const hit = pick(ev)[0]?.object;
      if (!hit) return;
      if (hit.userData.deviceId) {
        callbacks.current.onSelectDevice(String(hit.userData.deviceId));
        return;
      }
      if (hit.userData.roomId) callbacks.current.onSelectRoom(String(hit.userData.roomId));
    };
    const onMove = (ev: PointerEvent) => {
      renderer.domElement.style.cursor = pick(ev).length ? "pointer" : "grab";
    };
    renderer.domElement.style.cursor = "grab";
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);
    renderer.domElement.addEventListener("pointermove", onMove);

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
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      renderer.domElement.removeEventListener("pointerup", onUp);
      renderer.domElement.removeEventListener("pointermove", onMove);
      for (const item of disposables) item.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === host) host.removeChild(renderer.domElement);
      markers.current.clear();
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
  }, [selectedRoom, selectedDevice]);

  // 设备开关/离线变化时更新标记颜色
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
  }, [devices]);

  const selectedRoomData = rooms.find((r) => r.id === selectedRoom) ?? null;
  const selectedDeviceData = devices.find((d) => d.id === selectedDevice) ?? null;
  const summary = selectedDeviceData ? stateSummary(selectedDeviceData) : [];
  const renderable = devices.filter(canRender).length;
  const houseOn = devices.filter((d) => d.state?.power).length;
  const on = selectedDeviceData?.state?.power === true;
  const sensorSelected = !!selectedDeviceData && !canRender(selectedDeviceData);

  return (
    <div className="scene3d">
      <div className="scene3d-host" ref={hostRef} />
      <div className="scene3d-labels" ref={labelsHostRef} />
      <div className="scene3d-hud">
        <div className="scene3d-title">
          <b>{selectedDeviceData?.name ?? "全屋 3D 沙盘"}</b>
          <span className={on && !sensorSelected ? "scene3d-state on" : "scene3d-state"}>
            {sensorSelected ? "仅数据" : selectedDeviceData ? (on ? "已开启" : "已关闭") : "可交互"}
          </span>
        </div>
        <p className="scene3d-room">
          {selectedDeviceData
            ? `${rooms.find((r) => r.id === selectedDeviceData.roomId)?.name ?? ""} · 点击其他房间或设备切换`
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
        <p className="scene3d-tip">拖动旋转 · 滚轮缩放 · 点击房间或设备查看 · Esc 退出</p>
      </div>
      <div className="scene3d-actions">
        <button className="icon-btn text" onClick={() => resetRef.current()}>视角复位</button>
        <button className="icon-btn text" onClick={onExit}>退出 3D</button>
      </div>
      <div className="scene3d-legend">
        <span><i className="dot on" /> 开启设备</span>
        <span><i className="dot" /> 关闭设备</span>
        <span><i className="halo" /> 当前选择</span>
        <span className="scene3d-sensor-note">温湿度/人体/烟感仅数据，不渲染</span>
      </div>
    </div>
  );
}
