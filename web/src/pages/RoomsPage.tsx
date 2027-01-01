import { Component, Suspense, lazy, useMemo, useState, type ReactNode } from "react";
import type {
  Device, DeviceType, EnvSample, Floor, Furniture, FurnitureType, Opening, OutdoorWeather, Room,
} from "../types";
import { DevicePanel } from "../components/DevicePanel";
import { EnvChart } from "../components/EnvChart";
import { FloorPlan } from "../components/FloorPlan";
import { AddDialog } from "../components/AddDialog";
import { promptAction } from "../components/ConfirmDialog";

const Scene3D = lazy(() => import("../components/Scene3D").then((m) => ({ default: m.Scene3D })));

/** 3D 懒加载/运行时异常兜底：避免整页白屏，可重试或返回 2D */
class Scene3DBoundary extends Component<
  { onExit: () => void; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error("Scene3D 渲染失败", error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="scene3d">
        <div className="scene3d-error" role="alert">
          <b>3D 沙盘加载失败</b>
          <span>可能是网络中断或浏览器图形环境异常，可重试或先回到 2D 平面图。</span>
          <span>
            <button className="btn small" onClick={() => this.setState({ failed: false })}>重试</button>
            {" "}
            <button className="btn small ghost" onClick={this.props.onExit}>返回 2D</button>
          </span>
        </div>
      </div>
    );
  }
}

type Props = {
  allRooms: Room[];
  devices: Device[];
  furniture: Furniture[];
  types: FurnitureType[];
  deviceTypes: DeviceType[];
  openings: Opening[];
  floors: Floor[];
  selectedFloor: string;
  selectedRoom: string;
  selectedDevice: string | null;
  selectedFurniture: string | null;
  view3d: boolean;
  env: { temperature: number; humidity: number } | null;
  envHistory: EnvSample[];
  outdoor: OutdoorWeather | null;
  theme: string;
  online: boolean;
  isAdmin: boolean;
  pending: boolean;
  error: string | null;
  canRetry: boolean;
  query: string;
  typeFilter: string;
  searching: boolean;
  matchedIds: Set<string>;
  onSelectFloor: (id: string) => void;
  onAddFloor: (name: string) => void;
  onDeleteFloor: (id: string) => void;
  onSelectRoom: (id: string) => void;
  onSelectDevice: (id: string | null) => void;
  onSelectFurniture: (id: string | null) => void;
  onToggle3D: () => void;
  onEnter3D: () => void;
  onDeleteRoom: () => void;
  onApplyTemplate: () => void;
  onCarveRoom: (parentId: string, name: string, polygon: number[][]) => Promise<boolean>;
  onMoveFurniture: (id: string, x: number, y: number) => void;
  onMoveDevice: (id: string, x: number, y: number, roomId?: string) => void;
  onRotateDevice: (id: string, rotation: number) => void;
  onSetFurnitureRotation: (id: string, rotation: number) => void;
  onBindFurniture: (id: string, deviceId: string | null) => void;
  onUpdateFurniture: (id: string, patch: { name: string; roomId: string }) => void;
  onRotateFurniture: (id: string) => void;
  onDeleteFurniture: (id: string) => void;
  onAddFurniture: (typeId: string, roomId: string) => Promise<void>;
  onDropFurniture: (typeId: string, roomId: string, x: number, y: number) => Promise<void>;
  onAddDevice: (type: string, name: string, roomId: string) => Promise<void>;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  notify: (text: string, bad?: boolean) => void;
  onCommand: (deviceId: string, capability: string, value: unknown, requestId?: string) => Promise<void>;
  onRetry: () => void;
  onReconnect: (deviceId: string) => void;
  onSimulateSensor: (deviceId: string, patch: Record<string, unknown>) => Promise<void>;
  setQuery: (value: string) => void;
  setTypeFilter: (value: string) => void;
};

export function RoomsPage(props: Props) {
  const {
    allRooms, devices, furniture, types, deviceTypes, openings, floors,
    selectedFloor, selectedRoom, selectedDevice, selectedFurniture, view3d,
    env, envHistory, outdoor, theme, online, isAdmin,
    pending, error, canRetry, query, typeFilter, searching, matchedIds,
  } = props;
  const [addOpen, setAddOpen] = useState(false);

  const floorRooms = useMemo(
    () => allRooms.filter((r) => (r.floorId ?? "F1") === selectedFloor),
    [allRooms, selectedFloor]);
  const floorRoomIds = useMemo(() => new Set(floorRooms.map((r) => r.id)), [floorRooms]);
  const floorDevices = useMemo(
    () => devices.filter((d) => floorRoomIds.has(d.roomId)), [devices, floorRoomIds]);
  const floorFurniture = useMemo(
    () => furniture.filter((f) => floorRoomIds.has(f.roomId)), [furniture, floorRoomIds]);
  const floorOpenings = useMemo(
    () => openings.filter((o) => floorRoomIds.has(o.roomId)), [openings, floorRoomIds]);

  const roomDevices = useMemo(
    () => devices.filter((d) => d.roomId === selectedRoom), [devices, selectedRoom]);
  const roomFurniture = useMemo(
    () => furniture.filter((f) => f.roomId === selectedRoom), [furniture, selectedRoom]);
  const selectedRoomData = allRooms.find((r) => r.id === selectedRoom) ?? null;
  const currentDevice = devices.find((d) => d.id === selectedDevice) ?? null;
  const currentFurniture = furniture.find((f) => f.id === selectedFurniture) ?? null;
  const roomOn = roomDevices.filter((d) => d.state?.power === true).length;
  const allOn = devices.filter((d) => d.state?.power === true).length;
  const onlineCount = devices.filter((d) => d.state?.online !== false).length;
  const matchedDevices = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return devices.filter((d) =>
      (!typeFilter || d.type === typeFilter)
      && (!keyword || d.name.toLowerCase().includes(keyword) || d.id.toLowerCase().includes(keyword)));
  }, [devices, typeFilter, query]);

  const selectRoom = (id: string) => {
    props.onSelectRoom(id);
    props.onSelectDevice(null);
    props.onSelectFurniture(null);
  };

  const currentFloor = floors.find((f) => f.id === selectedFloor);

  return (
    <div className="page rooms-page">
      <header className="rooms-head">
        <div className="rooms-head-left">
          <div>
            <span className="eyebrow">空间</span>
            <h1>{selectedRoomData?.name ?? "房间"}</h1>
          </div>
          <div className="floor-switcher" role="tablist" aria-label="楼层切换">
            {floors.map((floor) => (
              <button key={floor.id} role="tab" aria-selected={floor.id === selectedFloor}
                className={floor.id === selectedFloor ? "floor-tab active" : "floor-tab"}
                onClick={() => props.onSelectFloor(floor.id)}>
                {floor.name}
              </button>
            ))}
            {isAdmin && (
              <>
                <button className="floor-add" title="新增楼层"
                  onClick={async () => {
                    const name = await promptAction({
                      title: "新增楼层",
                      label: "楼层名称",
                      placeholder: "例如：三层",
                      confirmText: "创建",
                    });
                    if (name?.trim()) props.onAddFloor(name.trim());
                  }}>+ 楼层</button>
                <button className="floor-add danger" title="仅空楼层可删除"
                  onClick={() => props.onDeleteFloor(selectedFloor)}>删除楼层</button>
              </>
            )}
          </div>
        </div>
        <div className="rooms-head-actions">
          <div className="searchbar">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="11" cy="11" r="6.5" />
              <path d="m16 16 4 4" />
            </svg>
            <input value={query} onChange={(e) => props.setQuery(e.target.value)}
              placeholder="搜索设备" />
            {(query || typeFilter) && (
              <button className="search-clear" aria-label="清空筛选"
                onClick={() => { props.setQuery(""); props.setTypeFilter(""); }}>×</button>
            )}
            <select value={typeFilter} onChange={(e) => props.setTypeFilter(e.target.value)} aria-label="设备类别">
              <option value="">全部类别</option>
              {deviceTypes.map((t) => <option key={t.type} value={t.type}>{t.name}</option>)}
            </select>
          </div>
          <button className="btn" onClick={() => setAddOpen(true)}>+ 添加</button>
          <button className="btn ghost" onClick={props.onToggle3D}>
            {view3d ? "返回 2D" : "3D 沙盘"}
          </button>
          {(props.canUndo || props.canRedo) && (
            <>
              <button className="btn ghost" disabled={!props.canUndo} onClick={props.onUndo}
                title="撤销上一次家具/设备摆位或旋转（Ctrl+Z）">撤销</button>
              <button className="btn ghost" disabled={!props.canRedo} onClick={props.onRedo}
                title="重做（Ctrl+Shift+Z / Ctrl+Y）">重做</button>
            </>
          )}
        </div>
      </header>

      {searching && (
        <div className="search-results">
          <span>找到 {matchedDevices.length} 台设备</span>
          {matchedDevices.slice(0, 8).map((d) => (
            <button key={d.id} className="search-chip" onClick={() => {
              props.onSelectRoom(d.roomId);
              props.onSelectDevice(d.id);
              props.onSelectFurniture(null);
              props.setQuery("");
              props.setTypeFilter("");
            }}>
              {d.name}
              <em>{allRooms.find((r) => r.id === d.roomId)?.name ?? d.roomId}</em>
            </button>
          ))}
        </div>
      )}

      <nav className="room-tabs" aria-label="房间切换">
        {floorRooms.map((room) => {
          const total = devices.filter((d) => d.roomId === room.id).length;
          const on = devices.filter((d) => d.roomId === room.id && d.state?.power).length;
          const offline = devices.filter((d) => d.roomId === room.id && d.state?.online === false).length;
          return (
            <button key={room.id} className={room.id === selectedRoom ? "room-tab active" : "room-tab"}
              onClick={() => selectRoom(room.id)}>
              <span className={offline ? "room-dot offline" : on ? "room-dot on" : "room-dot"} />
              <span className="room-tab-name">{room.name}</span>
              <em>{on}/{total}</em>
            </button>
          );
        })}
      </nav>

      <div className="rooms-layout">
        <main className="stage">
          <section className="room-hero">
            <div className="room-hero-main">
              <span className="eyebrow">{currentFloor?.name ?? "一层"} · {selectedRoomData?.id ?? "--"}</span>
              <h2>{selectedRoomData?.name ?? "未选择房间"}</h2>
              <p>
                {roomOn}/{roomDevices.length} 台设备开启 · {roomFurniture.length} 件家具
                {roomDevices.filter((d) => d.state?.online === false).length
                  ? ` · ${roomDevices.filter((d) => d.state?.online === false).length} 台离线` : ""}
              </p>
            </div>
            <div className="room-hero-env">
              <div><span>室内温度</span><b>{env ? env.temperature.toFixed(1) : "--"}<small>℃</small></b></div>
              <div><span>室内湿度</span><b>{env ? env.humidity.toFixed(0) : "--"}<small>%</small></b></div>
              <div className="outdoor-env" title={outdoor ? `${outdoor.located ? "基于当前位置 · " : ""}来源：${outdoor.source}${outdoor.stale ? "（缓存）" : ""}` : undefined}>
                <span>室外 · {outdoor?.city ?? "天气"}</span>
                <b>{outdoor?.available && outdoor.temperature != null ? outdoor.temperature.toFixed(1) : "--"}<small>℃</small></b>
                <em>{outdoor?.available ? `湿度 ${outdoor.humidity ?? "--"}%${outdoor.stale ? " · 缓存" : ""}` : "暂无天气数据"}</em>
              </div>
            </div>
            <div className="room-hero-actions">
              <button className="btn small" onClick={() => setAddOpen(true)}>+ 添加</button>
              <button className="btn small ghost" onClick={props.onToggle3D}>
                {view3d ? "返回 2D" : "3D 沙盘"}
              </button>
              {isAdmin && (
                <button className="btn small ghost" onClick={props.onApplyTemplate}
                  title="用更贴近真实住宅的模板替换房间轮廓、门窗与家具（保留设备）">
                  应用真实户型
                </button>
              )}
              <button className="btn small danger" onClick={props.onDeleteRoom}
                title="房间内不能有设备或家具">删除房间</button>
            </div>
          </section>

          <div className="plan-area">
            {floorRooms.length === 0 ? (
              <div className="empty-state plan-empty">
                <b>当前楼层暂无房间</b>
                <span>管理员可在“空间管理”添加房间，或在“运行配置 → 演示数据”切回完整演示数据。</span>
              </div>
            ) : view3d ? (
              <Scene3DBoundary onExit={props.onToggle3D}>
                <Suspense fallback={<div className="scene3d scene3d-loading">正在载入 3D 沙盘…</div>}>
                  <Scene3D
                  key={theme}
                  rooms={floorRooms}
                  devices={floorDevices}
                  furniture={floorFurniture}
                  types={types}
                  openings={floorOpenings}
                  floorId={props.selectedFloor}
                  onNotice={props.notify}
                  selectedRoom={selectedRoom}
                  selectedDevice={selectedDevice}
                  selectedFurniture={selectedFurniture}
                  onSelectRoom={selectRoom}
                  onSelectDevice={(id) => {
                    props.onSelectDevice(id);
                    props.onSelectFurniture(null);
                    const d = devices.find((x) => x.id === id);
                    if (d) props.onSelectRoom(d.roomId);
                  }}
                  onSelectFurniture={(id) => {
                    props.onSelectFurniture(id);
                    props.onSelectDevice(null);
                    const f = furniture.find((x) => x.id === id);
                    if (f) props.onSelectRoom(f.roomId);
                  }}
                  onMoveFurniture={props.onMoveFurniture}
                  onMoveDevice={props.onMoveDevice}
                  onRotateFurniture={props.onSetFurnitureRotation}
                  onRotateDevice={props.onRotateDevice}
                  onExit={props.onToggle3D}
                  />
                </Suspense>
              </Scene3DBoundary>
            ) : (
              <FloorPlan
                rooms={floorRooms}
                furniture={floorFurniture}
                types={types}
                devices={floorDevices}
                openings={floorOpenings}
                selectedRoom={selectedRoom}
                selectedDevice={selectedDevice}
                selectedFurniture={selectedFurniture}
                onSelectRoom={selectRoom}
                onSelectDevice={(id) => {
                  props.onSelectDevice(id);
                  props.onSelectFurniture(null);
                  const d = devices.find((x) => x.id === id);
                  if (d) props.onSelectRoom(d.roomId);
                }}
                onSelectFurniture={(id) => {
                  props.onSelectFurniture(id);
                  props.onSelectDevice(null);
                  const f = furniture.find((x) => x.id === id);
                  if (f) props.onSelectRoom(f.roomId);
                }}
                onMoveFurniture={props.onMoveFurniture}
                onCarveRoom={props.onCarveRoom}
                parentRoomId={selectedRoom}
                onEnter3D={props.onEnter3D}
                matchedIds={matchedIds}
                searching={searching}
                onDropFurniture={props.onDropFurniture}
                onDropNotice={props.notify}
              />
            )}
          </div>

        </main>

        <aside className="inspector open">
          <div className="inspector-head">
            <div>
              <b>房间面板</b>
              <span>{currentDevice?.name ?? currentFurniture?.name ?? selectedRoomData?.name ?? "本房间"}</span>
            </div>
          </div>
          <div className="inspector-scroll">
            <div className="side-metrics">
              <div className="metrics">
                <div className="metric">
                  <span>本房间开启</span>
                  <b>{roomOn}<small> / {roomDevices.length}</small></b>
                  <em>{selectedRoomData?.name}</em>
                </div>
                <div className="metric">
                  <span>全屋开启</span>
                  <b>{allOn}<small> / {devices.length}</small></b>
                  <em>实时同步中</em>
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
            <DevicePanel
              device={currentDevice}
              roomDevices={roomDevices}
              roomFurniture={roomFurniture}
              rooms={allRooms}
              furniture={currentFurniture}
              onSelect={(id) => {
                if (!id) { props.onSelectDevice(null); return; }
                props.onSelectDevice(id);
                props.onSelectFurniture(null);
                const d = devices.find((x) => x.id === id);
                if (d) props.onSelectRoom(d.roomId);
              }}
              onCommand={props.onCommand}
              onRetry={props.onRetry}
              onReconnect={props.onReconnect}
              onSimulateSensor={props.onSimulateSensor}
              canRetry={canRetry}
              onBindFurniture={props.onBindFurniture}
              onUpdateFurniture={props.onUpdateFurniture}
              onRotateFurniture={props.onRotateFurniture}
              onDeleteFurniture={props.onDeleteFurniture}
              pending={pending}
              error={error}
            />
            <div className="side-env">
              <EnvChart samples={envHistory} roomName={selectedRoomData?.name ?? selectedRoom} />
            </div>
          </div>
        </aside>
      </div>

      {addOpen && (
        <AddDialog
          rooms={allRooms}
          furnitureTypes={types}
          deviceTypes={deviceTypes}
          defaultRoomId={selectedRoom}
          onClose={() => setAddOpen(false)}
          onAddFurniture={props.onAddFurniture}
          onAddDevice={props.onAddDevice}
          onDragFurnitureStart={() => setAddOpen(false)}
        />
      )}
    </div>
  );
}
