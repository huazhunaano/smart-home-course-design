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

/**
 * 计算每台设备在平面图上的坐标（cm）。
 * 绑定家具的设备取家具中心；其余按房间内序号做网格排布，并裁剪到房间内部。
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
        continue;
      }
    }
    const bound = furniture.find((f) => f.deviceId === d.id);
    if (bound) {
      const t = typeMap.get(bound.typeId);
      map.set(d.id, [bound.x + (t?.w ?? 60) / 2, bound.y + (t?.h ?? 60) / 2]);
      continue;
    }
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
    map.set(d.id, nearestInside(room.polygon, x, y));
  }
  return map;
}
