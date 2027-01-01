import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { Device, Furniture, FurnitureType, Opening, Room } from "../types";
import {
  FURNITURE_DRAG_TYPE, bbox, centroid, devicePositions, furnitureFitsRoom, furnitureOverlapsOthers,
  pointInPolygon,
} from "../layout";
import { DeviceIcon } from "./icons";
import { FurnitureGlyph } from "./FurnitureGlyph";

type Props = {
  rooms: Room[];
  furniture: Furniture[];
  types: FurnitureType[];
  devices: Device[];
  openings?: Opening[];
  selectedRoom: string;
  selectedDevice: string | null;
  selectedFurniture: string | null;
  onSelectRoom: (id: string) => void;
  onSelectDevice: (id: string) => void;
  onSelectFurniture: (id: string) => void;
  onMoveFurniture: (id: string, x: number, y: number) => void;
  onCarveRoom: (parentId: string, name: string, polygon: number[][]) => Promise<boolean>;
  parentRoomId: string;
  onEnter3D: () => void;
  matchedIds?: Set<string> | null;
  searching?: boolean;
  /** 从家具库拖拽落位：typeId、目标房间与已吸附的左上角坐标 */
  onDropFurniture?: (typeId: string, roomId: string, x: number, y: number) => void;
  onDropNotice?: (text: string, bad?: boolean) => void;
};

type Pt = [number, number];

const GRID = 10;
const SNAP_POINT = 14;
const SNAP_EDGE = 8;
const SNAP_FURNITURE = 10;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function wallsOf(room: Room): number[][] {
  return room.walls && room.walls.length
    ? room.walls
    : room.polygon.map((p, i) => {
        const q = room.polygon[(i + 1) % room.polygon.length];
        return [p[0], p[1], q[0], q[1]];
      });
}

/** 平面图门窗：门画门扇与开启弧线，窗画双线窗框。 */
function OpeningGlyph({ item, room }: { item: Opening; room: Room }) {
  const dx = item.x2 - item.x1;
  const dy = item.y2 - item.y1;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const [cx, cy] = centroid(room.polygon);
  let nx = -uy;
  let ny = ux;
  if ((cx - item.x1) * nx + (cy - item.y1) * ny < 0) {
    nx = -nx;
    ny = -ny;
  }
  if (item.kind === "window") {
    const off = 4;
    return (
      <g pointerEvents="none">
        <line x1={item.x1} y1={item.y1} x2={item.x2} y2={item.y2}
          stroke="var(--plan-bg)" strokeWidth={8} strokeLinecap="butt" />
        <line x1={item.x1} y1={item.y1} x2={item.x2} y2={item.y2}
          stroke="var(--window-stroke)" strokeWidth={5} strokeLinecap="butt" />
        <line x1={item.x1} y1={item.y1} x2={item.x2} y2={item.y2}
          stroke="var(--card)" strokeWidth={2} strokeLinecap="butt" />
        <line x1={item.x1 + nx * off} y1={item.y1 + ny * off}
          x2={item.x2 + nx * off} y2={item.y2 + ny * off}
          stroke="var(--window-stroke)" strokeWidth={1.2} opacity={0.75} />
        <line x1={item.x1 - nx * off} y1={item.y1 - ny * off}
          x2={item.x2 - nx * off} y2={item.y2 - ny * off}
          stroke="var(--window-stroke)" strokeWidth={1.2} opacity={0.75} />
      </g>
    );
  }
  const side = item.swing < 0 ? -1 : 1;
  const openX = item.x1 + nx * len * side;
  const openY = item.y1 + ny * len * side;
  return (
    <g pointerEvents="none">
      <line x1={item.x1} y1={item.y1} x2={item.x2} y2={item.y2}
        stroke="var(--plan-bg)" strokeWidth={8} strokeLinecap="butt" />
      <line x1={item.x1} y1={item.y1} x2={openX} y2={openY}
        stroke="var(--door-stroke)" strokeWidth={2.4} strokeLinecap="round" />
      <path
        d={`M ${item.x2} ${item.y2} A ${len} ${len} 0 0 ${side > 0 ? 1 : 0} ${openX} ${openY}`}
        fill="none" stroke="var(--door-stroke)" strokeWidth={1.2} strokeDasharray="4 3" opacity={0.75}
      />
      <circle cx={item.x1} cy={item.y1} r={2.6} fill="var(--door-stroke)" />
    </g>
  );
}

function projectToSegment(px: number, py: number, w: number[]): Pt {
  const dx = w[2] - w[0];
  const dy = w[3] - w[1];
  const len2 = dx * dx + dy * dy;
  if (!len2) return [w[0], w[1]];
  const t = clamp(((px - w[0]) * dx + (py - w[1]) * dy) / len2, 0, 1);
  return [w[0] + t * dx, w[1] + t * dy];
}

function snapPoint(raw: Pt, walls: number[][]): Pt {
  let best: Pt | null = null;
  let bestD = SNAP_POINT;
  for (const w of walls) {
    for (const p of [[w[0], w[1]], [w[2], w[3]]] as Pt[]) {
      const d = dist(raw, p);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
  }
  if (best) return best;

  let edge: Pt | null = null;
  let edgeD = SNAP_EDGE;
  for (const w of walls) {
    const p = projectToSegment(raw[0], raw[1], w);
    const d = dist(raw, p);
    if (d < edgeD) {
      edgeD = d;
      edge = p;
    }
  }
  if (edge) return edge;

  return [Math.round(raw[0] / GRID) * GRID, Math.round(raw[1] / GRID) * GRID];
}

function snapFurniture(x: number, y: number, w: number, h: number,
                      walls: number[][], disable: boolean): Pt {
  if (disable) return [Math.round(x), Math.round(y)];
  let nx = Math.round(x / GRID) * GRID;
  let ny = Math.round(y / GRID) * GRID;
  let bestX = SNAP_FURNITURE;
  let bestY = SNAP_FURNITURE;
  let snapX = nx;
  let snapY = ny;
  for (const wall of walls) {
    const vertical = Math.abs(wall[0] - wall[2]) < 1;
    const horizontal = Math.abs(wall[1] - wall[3]) < 1;
    if (vertical) {
      for (const candidate of [wall[0], wall[0] - w]) {
        const d = Math.abs(candidate - nx);
        if (d < bestX) {
          bestX = d;
          snapX = candidate;
        }
      }
    }
    if (horizontal) {
      for (const candidate of [wall[1], wall[1] - h]) {
        const d = Math.abs(candidate - ny);
        if (d < bestY) {
          bestY = d;
          snapY = candidate;
        }
      }
    }
  }
  return [clamp(snapX, 0, 1200 - w), clamp(snapY, 0, 800 - h)];
}

export function FloorPlan(props: Props) {
  const { rooms, furniture, types, devices, selectedRoom, selectedDevice, selectedFurniture,
    matchedIds, searching } = props;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const finishing = useRef(false);
  const [drag, setDrag] = useState<{
    id: string; x: number; y: number; startX: number; startY: number;
    clientX: number; clientY: number; moved: boolean;
  } | null>(null);
  const blockedNotice = useRef(false);
  const [hover, setHover] = useState<string | null>(null);
  const [hoverFurniture, setHoverFurniture] = useState<string | null>(null);
  const [scale, setScale] = useState(1);
  const [autoFit, setAutoFit] = useState(true);
  const [drawing, setDrawing] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [points, setPoints] = useState<Pt[]>([]);
  const pointsRef = useRef<Pt[]>([]);
  const [roomName, setRoomName] = useState("");
  const [drawParent, setDrawParent] = useState("");
  const typeMap = new Map(types.map((t) => [t.id, t]));
  const parentRoom = rooms.find((r) => r.id === (drawParent || props.parentRoomId)) ?? null;

  const positions = useMemo(
    () => devicePositions(rooms, devices, furniture, types, props.openings ?? []),
    [rooms, devices, furniture, types, props.openings]
  );
  const allWalls = useMemo(() => rooms.flatMap((r) => wallsOf(r)), [rooms]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const fit = () => {
      if (!autoFit) return;
      const width = el.clientWidth;
      const height = el.clientHeight;
      if (!width || !height) return;
      const next = clamp(height / (width * (800 / 1200)), 0.3, 2);
      setScale(+next.toFixed(2));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [autoFit]);

  const hasFurnitureDrag = (e: React.DragEvent) =>
    Array.from(e.dataTransfer.types || []).includes(FURNITURE_DRAG_TYPE);

  const handleDragOver = (e: React.DragEvent<SVGSVGElement>) => {
    if (!props.onDropFurniture || drawing || !hasFurnitureDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!dropActive) setDropActive(true);
  };

  const handleDrop = (e: React.DragEvent<SVGSVGElement>) => {
    setDropActive(false);
    if (!props.onDropFurniture || drawing) return;
    const typeId = e.dataTransfer.getData(FURNITURE_DRAG_TYPE);
    if (!typeId) return;
    e.preventDefault();
    const [mx, my] = toSvg(e.clientX, e.clientY);
    const room = rooms.find((r) => pointInPolygon(mx, my, r.polygon));
    if (!room) {
      props.onDropNotice?.("请把家具拖到房间内", true);
      return;
    }
    const t = typeMap.get(typeId);
    const w = t?.w ?? 80;
    const h = t?.h ?? 60;
    const b = bbox(room.polygon);
    // 先按墙体吸附，再收敛到房间包围盒内，避免明显越界被后端拒绝
    const [sx, sy] = snapFurniture(mx - w / 2, my - h / 2, w, h, wallsOf(room), false);
    const nx = clamp(sx, b.x1, Math.max(b.x1, b.x2 - w));
    const ny = clamp(sy, b.y1, Math.max(b.y1, b.y2 - h));
    props.onDropFurniture(typeId, room.id, Math.round(nx), Math.round(ny));
  };

  const resetView = () => {
    const el = scrollRef.current;
    if (el) {
      const width = el.clientWidth;
      const height = el.clientHeight;
      if (width && height) {
        setScale(+clamp(height / (width * (800 / 1200)), 0.3, 2).toFixed(2));
      }
    }
    setAutoFit(true);
  };

  const onCount = (roomId: string) =>
    devices.filter((d) => d.roomId === roomId && d.state?.power === true).length;

  const toSvg = (clientX: number, clientY: number): Pt => {
    const svg = svgRef.current;
    if (!svg) return [0, 0];
    const r = svg.getBoundingClientRect();
    return [((clientX - r.left) * 1200) / r.width, ((clientY - r.top) * 800) / r.height];
  };

  const furniturePos = (f: Furniture) => (drag && drag.id === f.id ? { ...f, x: drag.x, y: drag.y } : f);

  const startDrawing = () => {
    const parent = rooms.find((r) => r.id === props.parentRoomId);
    if (!parent) return;
    setDrawParent(parent.id);
    setDrawing(true);
    setPoints([]);
    pointsRef.current = [];
    setRoomName(`新房间 ${rooms.length + 1}`);
    setDrag(null);
  };

  const cancelDrawing = () => {
    setDrawing(false);
    setPoints([]);
    pointsRef.current = [];
    setDrawParent("");
    finishing.current = false;
  };

  const finishDrawing = async (raw: Pt[] = pointsRef.current) => {
    if (!drawing || finishing.current) return;
    let cleaned = raw.filter((p, i) => i === 0 || dist(p, raw[i - 1]) > 6);
    if (cleaned.length >= 2 && dist(cleaned[cleaned.length - 1], cleaned[0]) < 6) {
      cleaned = cleaned.slice(0, -1);
    }
    if (cleaned.length < 3) return;
    finishing.current = true;
    setDrawing(false);
    const parentId = drawParent || props.parentRoomId;
    const ok = await props.onCarveRoom(parentId,
                                        roomName.trim() || `新房间 ${rooms.length + 1}`,
                                        cleaned.map((p) => [p[0], p[1]]));
    if (ok) {
      setPoints([]);
      pointsRef.current = [];
      setDrawParent("");
    } else {
      setDrawing(true);
    }
    finishing.current = false;
  };

  const handleSvgClick = (e: ReactMouseEvent<SVGSVGElement>) => {
    if (!drawing) return;
    const [x, y] = toSvg(e.clientX, e.clientY);
    const p = snapPoint([x, y], allWalls);
    if (pointsRef.current.length >= 3 && dist(p, pointsRef.current[0]) < SNAP_POINT) {
      void finishDrawing();
      return;
    }
    setPoints((prev) => {
      const next = [...prev, p];
      pointsRef.current = next;
      return next;
    });
  };

  const handleDoubleClick = (e: ReactMouseEvent<SVGSVGElement>) => {
    if (!drawing) return;
    e.preventDefault();
    void finishDrawing();
  };

  const undoPoint = () => {
    setPoints((prev) => {
      const next = prev.slice(0, -1);
      pointsRef.current = next;
      return next;
    });
  };

  useEffect(() => {
    if (!drawing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        cancelDrawing();
      }
      if ((e.key === "Backspace" || e.key === "Delete") && pointsRef.current.length) {
        e.preventDefault();
        undoPoint();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawing]);

  useEffect(() => {
    const host = wrapRef.current;
    const el = scrollRef.current;
    if (!host || !el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return; // 保留浏览器 Ctrl+滚轮缩放页面
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const ratioX = (el.scrollLeft + px) / Math.max(el.scrollWidth, 1);
      const ratioY = (el.scrollTop + py) / Math.max(el.scrollHeight, 1);
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      setAutoFit(false);
      setScale((prev) => clamp(+(prev * factor).toFixed(2), 0.5, 2));
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          el.scrollLeft = ratioX * el.scrollWidth - px;
          el.scrollTop = ratioY * el.scrollHeight - py;
        });
      });
    };
    host.addEventListener("wheel", onWheel, { passive: false });
    return () => host.removeEventListener("wheel", onWheel);
  }, []);

  return (
    <div className="plan-wrap" ref={wrapRef}>
      <div className="plan-head">
        <span>
          {drawing
            ? `划分房间：在「${parentRoom?.name ?? "当前房间"}」内画闭合区域，至少贴住一段墙；双击或点击首点闭合，Esc 取消`
            : "平面图 · 滚轮缩放 · 点击房间或设备查看"}
        </span>
        <div className="plan-tools">
          {!drawing && (
            <button className="icon-btn text" onClick={startDrawing}
              disabled={!parentRoom}
              title={parentRoom ? `从「${parentRoom.name}」划分出一个新房间` : "请先选择一个房间"}>
              划分房间
            </button>
          )}
          <button className="icon-btn text strong" onClick={props.onEnter3D}
            title="查看全屋 3D 沙盘">
            3D 沙盘
          </button>
          <button className="icon-btn" aria-label="缩小"
            onClick={() => { setAutoFit(false); setScale((s) => Math.max(0.3, +(s - 0.1).toFixed(2))); }}>−</button>
          <span className="zoom">{Math.round(scale * 100)}%</span>
          <button className="icon-btn" aria-label="放大"
            onClick={() => { setAutoFit(false); setScale((s) => Math.min(2, +(s + 0.1).toFixed(2))); }}>+</button>
          <button className="icon-btn text" onClick={resetView}>适应</button>
        </div>
      </div>

      {dropActive && (
        <div className="drop-hint" role="status">松手即可放到房间内的指定位置（自动吸附 10 cm）</div>
      )}

      {drawing && (
        <div className="draw-bar">
          <input value={roomName} onChange={(e) => setRoomName(e.target.value)} placeholder="房间名称" />
          <button className="btn small" disabled={points.length < 3} onClick={() => void finishDrawing()}>完成</button>
          <button className="btn small" disabled={!points.length}
                  onClick={undoPoint}>撤销一步</button>
          <button className="btn small" onClick={cancelDrawing}>取消</button>
          <span className="hint-inline">已落点 {points.length} 个 · 需贴住父房间墙边 · 10 cm 网格吸附</span>
        </div>
      )}

      <div className="plan-scroll" ref={scrollRef}>
        <svg
          ref={svgRef}
          className={`plan${drawing ? " drawing" : ""}${dropActive ? " drop-active" : ""}`}
          viewBox="0 0 1200 800"
          width={`${scale * 100}%`}
          role="img"
          aria-label="户型平面图"
          onClick={handleSvgClick}
          onDoubleClick={handleDoubleClick}
          onDragOver={handleDragOver}
          onDragLeave={() => setDropActive(false)}
          onDrop={handleDrop}
        >
          <rect x="0" y="0" width="1200" height="800" fill="var(--plan-bg)" stroke="var(--plan-border)" strokeWidth="2" />
          {rooms.map((room) => {
            const active = room.id === selectedRoom;
            const pts = room.polygon.map((p) => p.join(",")).join(" ");
            const [cx, cy] = centroid(room.polygon);
            const b = bbox(room.polygon);
            return (
              <g
                key={room.id}
                pointerEvents={drawing ? "none" : "auto"}
                onClick={(e) => {
                  if (drawing) return;
                  e.stopPropagation();
                  props.onSelectRoom(room.id);
                }}
                style={{ cursor: drawing ? "crosshair" : "pointer" }}
              >
                <polygon
                  points={pts}
                  fill={active ? "var(--room-active)" : "var(--room-fill)"}
                  stroke="var(--room-stroke)"
                  strokeWidth={active ? 1.6 : 1}
                />
                <text x={b.x1 + 14} y={b.y1 + 24} className="room-label">
                  {room.name}
                </text>
                <text x={b.x1 + 14} y={b.y1 + 40} className="room-sub">
                  {onCount(room.id)}/{devices.filter((d) => d.roomId === room.id).length} 开启
                </text>
                <text x={cx} y={cy} className="room-watermark">
                  {room.name}
                </text>
              </g>
            );
          })}

          {[...rooms]
            .sort((a, b) => Number(a.id === selectedRoom) - Number(b.id === selectedRoom))
            .map((room) => (
              <g key={`walls-${room.id}`} pointerEvents="none">
                {wallsOf(room).map((w, i) => (
                  <line
                    key={i}
                    x1={w[0]}
                    y1={w[1]}
                    x2={w[2]}
                    y2={w[3]}
                    stroke={room.id === selectedRoom ? "var(--ink)" : "var(--wall)"}
                    strokeWidth={room.id === selectedRoom ? 7 : 5}
                    strokeLinecap="square"
                  />
                ))}
              </g>
            ))}

          {(props.openings ?? []).map((item) => {
            const room = rooms.find((r) => r.id === item.roomId);
            return room ? <OpeningGlyph key={item.id} item={item} room={room} /> : null;
          })}

          {drawing && points.length > 0 && (
            <g pointerEvents="none">
              <polyline
                points={points.map((p) => p.join(",")).join(" ")}
                fill="none"
                stroke="#111"
                strokeWidth={2}
                strokeDasharray="6 4"
              />
              {points.length >= 2 && (
                <line
                  x1={points[points.length - 1][0]}
                  y1={points[points.length - 1][1]}
                  x2={points[0][0]}
                  y2={points[0][1]}
                  stroke="#999"
                  strokeWidth={1.5}
                  strokeDasharray="3 4"
                />
              )}
              {points.map((p, i) => (
                <circle
                  key={i}
                  cx={p[0]}
                  cy={p[1]}
                  r={i === 0 ? 7 : 4}
                  fill={i === 0 ? "#111" : "#fff"}
                  stroke="#111"
                  strokeWidth={2}
                />
              ))}
            </g>
          )}

          {furniture.map((f) => {
            const t = typeMap.get(f.typeId);
            const w = t?.w ?? 80;
            const h = t?.h ?? 60;
            const p = furniturePos(f);
            const cx = p.x + w / 2;
            const cy = p.y + h / 2;
            const active = f.id === selectedFurniture;
            return (
              <g
                key={f.id}
                pointerEvents={drawing ? "none" : "auto"}
                transform={`rotate(${f.rotation} ${cx} ${cy})`}
                onPointerDown={(e) => {
                  if (drawing) return;
                  e.stopPropagation();
                  (e.target as Element).setPointerCapture(e.pointerId);
                  props.onSelectFurniture(f.id);
                  blockedNotice.current = false;
                  setDrag({
                    id: f.id, x: p.x, y: p.y, startX: p.x, startY: p.y,
                    clientX: e.clientX, clientY: e.clientY, moved: false,
                  });
                }}
                onPointerMove={(e) => {
                  if (!drag || drag.id !== f.id) return;
                  if (!drag.moved && Math.hypot(e.clientX - drag.clientX, e.clientY - drag.clientY) < 3) return;
                  const [mx, my] = toSvg(e.clientX, e.clientY);
                  const [nx, ny] = snapFurniture(mx - w / 2, my - h / 2, w, h,
                                                  allWalls, e.altKey);
                  // 与 3D 同一套约束：不得移出所属房间，也不得与同房间其他家具重叠
                  const room = rooms.find((item) => item.id === f.roomId);
                  if (room) {
                    const valid = furnitureFitsRoom(room, nx, ny, w, h, f.rotation)
                      && !furnitureOverlapsOthers(nx, ny, w, h, f.rotation, f.roomId, f.id, furniture, types);
                    if (!valid) {
                      if (!blockedNotice.current) {
                        blockedNotice.current = true;
                        props.onDropNotice?.(`「${f.name}」不能移出房间或与其他家具重叠`, true);
                      }
                      return;
                    }
                  }
                  setDrag((prev) => (prev && prev.id === f.id
                    ? { ...prev, x: nx, y: ny, moved: true } : prev));
                }}
                onPointerUp={() => {
                  if (drag && drag.id === f.id && drag.moved
                    && (drag.x !== drag.startX || drag.y !== drag.startY)) {
                    props.onMoveFurniture(f.id, Math.round(drag.x), Math.round(drag.y));
                  }
                  setDrag(null);
                }}
                onPointerCancel={() => {
                  setDrag((prev) => (prev && prev.id === f.id ? null : prev));
                }}
                style={{ cursor: drawing ? "crosshair" : "grab" }}
                onMouseEnter={() => setHoverFurniture(f.id)}
                onMouseLeave={() => setHoverFurniture(null)}
              >
                <title>{f.name}</title>
                <rect
                  x={p.x}
                  y={p.y}
                  width={w}
                  height={h}
                  rx={8}
                  fill={active ? "var(--furniture-active)" : "var(--furniture-fill)"}
                  stroke={active ? "var(--accent)" : "var(--furniture-stroke)"}
                  strokeWidth={active ? 2.6 : 1.3}
                />
                <g transform={`translate(${p.x}, ${p.y})`}>
                  <FurnitureGlyph icon={t?.icon} typeId={f.typeId} w={w} h={h} active={active} />
                </g>
                {(active || hoverFurniture === f.id) && (
                  <g>
                    <rect x={cx - Math.min(70, Math.max(36, f.name.length * 8))}
                      y={p.y + h + 4} width={Math.min(140, Math.max(72, f.name.length * 16))}
                      height={24} rx={7} fill="var(--tooltip-bg)" opacity={0.96} />
                    <text x={cx} y={p.y + h + 20} textAnchor="middle" className="furniture-label">
                      {f.name}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {devices.map((d) => {
            const [x, y] = positions.get(d.id) ?? [0, 0];
            const on = d.state?.power === true;
            const offline = d.state?.online === false;
            const active = d.id === selectedDevice;
            const showLabel = active || hover === d.id || offline;
            const hit = !searching || !!matchedIds?.has(d.id);
            return (
              <g
                key={d.id}
                opacity={hit ? 1 : 0.28}
                pointerEvents={drawing ? "none" : "auto"}
                onClick={(e) => {
                  if (drawing) return;
                  e.stopPropagation();
                  props.onSelectDevice(d.id);
                }}
                onMouseEnter={() => setHover(d.id)}
                onMouseLeave={() => setHover(null)}
                style={{ cursor: drawing ? "crosshair" : "pointer" }}
              >
                {searching && hit && (
                  <circle cx={x} cy={y} r={26} fill="none" stroke="var(--accent)"
                    strokeWidth="2" strokeDasharray="4 3" />
                )}
                {d.type === "curtain" ? (
                  <g>
                    <rect x={x - 34} y={y - 14} width={68} height={28} rx={9}
                      fill={offline ? "var(--device-offline-bg)" : on ? "var(--accent-soft)" : "var(--card)"}
                      stroke={offline ? "var(--offline)" : active ? "var(--accent-strong)" : on ? "var(--accent)" : "var(--line-strong)"}
                      strokeWidth={active ? 3.4 : 1.6}
                      strokeDasharray={offline ? "3 3" : undefined}
                    />
                    <path
                      d={`M ${x - 24} ${y - 7} q 6 7 0 14 q 6 -7 0 -14 M ${x - 8} ${y - 7} q 6 7 0 14 q 6 -7 0 -14 M ${x + 8} ${y - 7} q 6 7 0 14 q 6 -7 0 -14 M ${x + 24} ${y - 7} q 6 7 0 14 q 6 -7 0 -14`}
                      fill="none" stroke={on ? "var(--accent)" : "var(--sub)"}
                      strokeWidth={1.8} strokeLinecap="round"
                    />
                  </g>
                ) : (
                  <>
                    <circle
                      cx={x}
                      cy={y}
                      r={active ? 22 : 18}
                      fill={offline ? "var(--device-offline-bg)" : on ? "var(--accent)" : "var(--card)"}
                      stroke={offline ? "var(--offline)" : active ? "var(--accent-strong)" : on ? "var(--accent)" : "var(--line-strong)"}
                      strokeWidth={active ? 4 : 1.6}
                      strokeDasharray={offline ? "3 3" : undefined}
                    />
                    <g transform={`translate(${x - 11},${y - 11})`}
                       className={offline ? "glyph offline" : on ? "glyph on" : "glyph"}>
                      <DeviceIcon type={d.type} icon={d.icon} size={22} />
                    </g>
                  </>
                )}
                {offline && (
                  <text x={x} y={y + 32} textAnchor="middle" className="offline-tag">离线</text>
                )}
                {showLabel && (
                  <g>
                    <rect x={x - 60} y={y - 50} width={120} height="22" rx="5" fill="var(--tooltip-bg)" opacity="0.96" />
                    <text x={x} y={y - 34} textAnchor="middle" className="device-tip">
                      {d.name}{offline ? " · 离线" : ""}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      <div className="legend">
        <span><i className="dot on" /> 开启</span>
        <span><i className="dot" /> 关闭</span>
        <span><i className="dot offline" /> 离线</span>
        <span className="hint-inline">拖拽家具吸附 10 cm；按住 Alt 临时关闭</span>
      </div>
    </div>
  );
}
