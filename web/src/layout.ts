import type { Device, Furniture, FurnitureType, Opening, Room } from "./types";

/** 家具库拖拽到平面图时使用的自定义 MIME 类型 */
export const FURNITURE_DRAG_TYPE = "application/x-smarthome-furniture";

/** 点是否在多边形内（边界算在内） */
export function pointInPolygon(x: number, y: number, poly: number[][]): boolean {
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const cross = (xj - xi) * (y - yi) - (yj - yi) * (x - xi);
    if (Math.abs(cross) < 1e-6
      && x >= Math.min(xi, xj) - 1e-6 && x <= Math.max(xi, xj) + 1e-6
      && y >= Math.min(yi, yj) - 1e-6 && y <= Math.max(yi, yj) + 1e-6) {
      return true;
    }
  }
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    if ((yi > y) !== (yj > y)) {
      const t = (y - yi) / (yj - yi);
      if (x < xi + t * (xj - xi)) inside = !inside;
    }
  }
  return inside;
}

/** 房间多边形包围盒（cm） */
export function bbox(poly: number[][]) {
  const xs = poly.map((p) => p[0]);
  const ys = poly.map((p) => p[1]);
  return { x1: Math.min(...xs), x2: Math.max(...xs), y1: Math.min(...ys), y2: Math.max(...ys) };
}

/**
 * 房间内部代表点：优先面积质心，质心落在凹房间外时用扫描线取最宽区间中点。
 * 用于房间标签与设备默认排布。
 */
export function centroid(poly: number[][]): [number, number] {
  const n = poly.length || 1;
  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[(i + 1) % n];
    const cross = xi * yj - xj * yi;
    twiceArea += cross;
    cx += (xi + xj) * cross;
    cy += (yi + yj) * cross;
  }
  if (Math.abs(twiceArea) > 1e-6) {
    const ax = cx / (3 * twiceArea);
    const ay = cy / (3 * twiceArea);
    if (pointInPolygon(ax, ay, poly)) return [ax, ay];
  }
  const b = bbox(poly);
  const y = (b.y1 + b.y2) / 2;
  const xs: number[] = [];
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y)) {
      xs.push(xi + ((y - yi) * (xj - xi)) / (yj - yi));
    }
  }
  xs.sort((a, b2) => a - b2);
  let best = -1;
  let bestWidth = 0;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const width = xs[i + 1] - xs[i];
    if (width > bestWidth) {
      bestWidth = width;
      best = i;
    }
  }
  if (best >= 0) return [(xs[best] + xs[best + 1]) / 2, y];
  return [
    poly.reduce((s, p) => s + p[0], 0) / n,
    poly.reduce((s, p) => s + p[1], 0) / n,
  ];
}

function clamp(v: number, lo: number, hi: number) {
  return Math.min(Math.max(v, lo), hi);
}

/** 把点收到房间内部；用于凹房间（如扣出衣帽间后的父房间） */
function nearestInside(poly: number[][], x: number, y: number): [number, number] {
  if (pointInPolygon(x, y, poly)) return [x, y];
  const b = bbox(poly);
  const step = 20;
  for (let r = 1; r <= 15; r++) {
    for (const [dx, dy] of [
      [r * step, 0], [-r * step, 0], [0, r * step], [0, -r * step],
      [r * step, r * step], [-r * step, r * step],
      [r * step, -r * step], [-r * step, -r * step],
    ]) {
      const nx = clamp(x + dx, b.x1 + 10, b.x2 - 10);
      const ny = clamp(y + dy, b.y1 + 10, b.y2 - 10);
      if (pointInPolygon(nx, ny, poly)) return [nx, ny];
    }
  }
  return centroid(poly);
}

const ICON_CLEAR = 44; // 设备图标最小间距（cm），图标直径约 36
const DOOR_CLEAR = 55; // 与门图元（含开门弧线）保持的距离（cm）
const WINDOW_CLEAR = 30; // 与窗图元保持的距离（cm）

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (!len2) return Math.hypot(px - x1, py - y1);
  const t = Math.min(Math.max(((px - x1) * dx + (py - y1) * dy) / len2, 0), 1);
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/**
 * 计算每台设备在平面图上的坐标（cm）。
 * 绑定家具的设备取家具中心；窗帘落在窗户中点；其余按房间内序号做网格排布并裁剪到房间内部。
 * 网格落点若与其他图标重叠或压住门/窗图元，按螺旋顺序搜索替代位，避免图标重叠与遮挡门洞。
 */
export function devicePositions(
  rooms: Room[],
  devices: Device[],
  furniture: Furniture[],
  types: FurnitureType[],
  openings?: Opening[],
): Map<string, [number, number]> {
  const typeMap = new Map(types.map((t) => [t.id, t]));
  const map = new Map<string, [number, number]>();
  const counts = new Map<string, number>();
  const placedByRoom = new Map<string, [number, number][]>();
  const pushPlaced = (roomId: string, p: [number, number]) => {
    const list = placedByRoom.get(roomId) ?? [];
    list.push(p);
    placedByRoom.set(roomId, list);
  };
  // 网格落点冲突检测：图标间距 + 门/窗图元避让
  const conflicts = (room: Room, x: number, y: number): boolean => {
    for (const p of placedByRoom.get(room.id) ?? []) {
      if (Math.hypot(p[0] - x, p[1] - y) < ICON_CLEAR) return true;
    }
    if (openings) {
      for (const o of openings) {
        const dist = distToSegment(x, y, o.x1, o.y1, o.x2, o.y2);
        if (o.kind === "door" && dist < DOOR_CLEAR) return true;
        if (o.kind === "window" && dist < WINDOW_CLEAR) return true;
      }
    }
    return false;
  };
  for (const d of devices) {
    if (typeof d.x === "number" && typeof d.y === "number") {
      map.set(d.id, [d.x, d.y]);
      continue;
    }
    // 窗帘：默认吸附到本房间窗户中点（2D 标记与 3D 挂帘位置一致）
    if (d.type === "curtain") {
      const wins = (openings ?? []).filter((o) => o.roomId === d.roomId && o.kind === "window");
      const room = rooms.find((r) => r.id === d.roomId);
      if (room && wins.length) {
        const [rcx, rcy] = centroid(room.polygon);
        let best: [number, number] = [rcx, rcy];
        let bestD = Infinity;
        for (const o of wins) {
          const mx = (o.x1 + o.x2) / 2;
          const my = (o.y1 + o.y2) / 2;
          const dist = Math.hypot(mx - rcx, my - rcy);
          if (dist < bestD) {
            bestD = dist;
            best = [mx, my];
          }
        }
        map.set(d.id, best);
        pushPlaced(d.roomId, best);
      }
      continue;
    }
    const bound = furniture.find((f) => f.deviceId === d.id);
    if (bound) {
      const t = typeMap.get(bound.typeId);
      const p: [number, number] = [bound.x + (t?.w ?? 60) / 2, bound.y + (t?.h ?? 60) / 2];
      map.set(d.id, p);
      pushPlaced(d.roomId, p);
    }
  }
  // 第二遍：网格排布（保持原有槽位顺序），冲突时螺旋搜索替代位
  for (const d of devices) {
    if (map.has(d.id)) continue;
    const room = rooms.find((r) => r.id === d.roomId);
    if (!room) continue;
    const i = counts.get(d.roomId) ?? 0;
    counts.set(d.roomId, i + 1);
    const [cx, cy] = centroid(room.polygon);
    const b = bbox(room.polygon);
    const col = i % 3;
    const row = Math.floor(i / 3);
    const x = Math.min(Math.max(cx - 52 + col * 52, b.x1 + 18), b.x2 - 18);
    const y = Math.min(Math.max(cy + 34 + row * 44, b.y1 + 24), b.y2 - 14);
    let final = nearestInside(room.polygon, x, y);
    if (conflicts(room, final[0], final[1])) {
      outer: for (const r of [34, 50, 68, 85, 102, 120, 140]) {
        for (let a = 0; a < 8; a++) {
          const ang = (Math.PI / 4) * a;
          const cx2 = final[0] + Math.cos(ang) * r;
          const cy2 = final[1] + Math.sin(ang) * r;
          if (!pointInPolygon(cx2, cy2, room.polygon)) continue;
          if (conflicts(room, cx2, cy2)) continue;
          final = [cx2, cy2];
          break outer;
        }
      }
    }
    map.set(d.id, final);
    pushPlaced(d.roomId, final);
  }
  return map;
}

/** 家具旋转后的四角（平面图坐标 cm） */
export function furnitureCorners(x: number, y: number, w: number, h: number, rotation: number): [number, number][] {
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

/** 家具旋转后是否完全落在房间多边形内 */
export function furnitureFitsRoom(
  room: Pick<Room, "polygon">, x: number, y: number, w: number, h: number, rotation: number,
): boolean {
  const corners = furnitureCorners(x, y, w, h, rotation);
  if (!corners.every(([px, py]) => pointInPolygon(px, py, room.polygon))) return false;
  const cx = corners.reduce((sum, point) => sum + point[0], 0) / 4;
  const cy = corners.reduce((sum, point) => sum + point[1], 0) / 4;
  return pointInPolygon(cx, cy, room.polygon);
}

/** 家具旋转后的轴对齐包围盒（cm） */
export function furnitureAabb(x: number, y: number, w: number, h: number, rotation: number) {
  const corners = furnitureCorners(x, y, w, h, rotation);
  const xs = corners.map((p) => p[0]);
  const ys = corners.map((p) => p[1]);
  return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) };
}

/** 与同房间其他家具的包围盒是否重叠（2cm 容差，允许贴合） */
export function furnitureOverlapsOthers(
  x: number, y: number, w: number, h: number, rotation: number,
  roomId: string, excludeId: string, furniture: Furniture[], types: FurnitureType[],
): boolean {
  const a = furnitureAabb(x, y, w, h, rotation);
  for (const item of furniture) {
    if (item.id === excludeId || item.roomId !== roomId) continue;
    const t = types.find((tp) => tp.id === item.typeId);
    const b = furnitureAabb(item.x, item.y, t?.w ?? 80, t?.h ?? 60, item.rotation);
    if (Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1) > 2
      && Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1) > 2) {
      return true;
    }
  }
  return false;
}
