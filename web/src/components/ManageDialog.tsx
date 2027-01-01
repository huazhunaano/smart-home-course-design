import { useMemo, useState } from "react";
import { api } from "../api";
import type { Device, DeviceType, Floor, Furniture, FurnitureType, Room } from "../types";
import { FurnitureTypeThumb } from "./FurnitureTypeThumb";
import { confirmAction } from "./ConfirmDialog";

const ICON_OPTIONS: { key: string; label: string }[] = [
  { key: "generic", label: "通用矩形" },
  { key: "sofa", label: "沙发" },
  { key: "bed_double", label: "双人床" },
  { key: "bed_single", label: "单人床" },
  { key: "wardrobe", label: "衣柜" },
  { key: "dining_table", label: "餐桌" },
  { key: "tv_cabinet", label: "电视柜" },
  { key: "desk", label: "桌/台" },
  { key: "nightstand", label: "床头柜" },
];

type Props = {
  rooms: Room[];
  devices: Device[];
  furniture: Furniture[];
  furnitureTypes: FurnitureType[];
  deviceTypes: DeviceType[];
  floors?: Floor[];
  onClose: () => void;
  onChanged: () => Promise<void>;
  notify: (text: string, bad?: boolean) => void;
};

type Tab = "rooms" | "devices" | "types" | "data";

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

export function ManageDialog(props: Props) {
  const { rooms, devices, furniture, furnitureTypes, deviceTypes, onClose, onChanged, notify } = props;
  const [tab, setTab] = useState<Tab>("rooms");
  const [busy, setBusy] = useState(false);

  const [roomName, setRoomName] = useState("");
  const [roomFloor, setRoomFloor] = useState(props.floors?.[0]?.id ?? "F1");
  const [shape, setShape] = useState({ x: 20, y: 660, w: 360, h: 130 });

  const [devRoom, setDevRoom] = useState(rooms[0]?.id ?? "");
  const [devType, setDevType] = useState(deviceTypes[0]?.type ?? "light");
  const [devName, setDevName] = useState("");
  const [filterRoom, setFilterRoom] = useState("all");

  const [typeName, setTypeName] = useState("");
  const [typeW, setTypeW] = useState(120);
  const [typeH, setTypeH] = useState(60);
  const [typeIcon, setTypeIcon] = useState("generic");
  const [csvKind, setCsvKind] = useState<"furniture" | "devices">("furniture");

  const roomMap = useMemo(() => new Map(rooms.map((r) => [r.id, r])), [rooms]);
  const typeMap = useMemo(() => new Map(deviceTypes.map((t) => [t.type, t])), [deviceTypes]);
  const usage = useMemo(() => {
    const map = new Map<string, number>();
    for (const f of furniture) map.set(f.typeId, (map.get(f.typeId) ?? 0) + 1);
    return map;
  }, [furniture]);

  const run = async (task: () => Promise<unknown>, ok: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await task();
      await onChanged();
      notify(ok);
    } catch (e: any) {
      notify(String(e?.message || e), true);
    } finally {
      setBusy(false);
    }
  };

  const addRoom = async () => {
    const name = roomName.trim();
    if (!name) {
      notify("请填写房间名称", true);
      return;
    }
    if (![shape.x, shape.y, shape.w, shape.h].every((n) => Number.isFinite(n))) {
      notify("请填写有效的坐标与尺寸", true);
      return;
    }
    const x = clamp(Math.round(shape.x), 0, 1140);
    const y = clamp(Math.round(shape.y), 0, 740);
    const w = clamp(Math.round(shape.w), 60, 1200 - x);
    const h = clamp(Math.round(shape.h), 60, 800 - y);
    const polygon = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
    await run(() => api.addRoom({ name, polygon, floorId: roomFloor }), `已新增房间「${name}」`);
    setRoomName("");
  };

  const downloadCsv = async (kind: "furniture" | "devices") => {
    try {
      const text = await api.exportCsv(kind);
      const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${kind}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      notify(String(e?.message || e), true);
    }
  };

  const renameRoom = (room: Room, value: string) => {
    const name = value.trim();
    if (!name || name === room.name) return;
    run(() => api.updateRoom(room.id, { name }), `已重命名为「${name}」`);
  };

  const removeRoom = async (room: Room) => {
    const ok = await confirmAction({
      title: "删除房间",
      message: `删除房间「${room.name}」？房间内不能有设备或家具。`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    await run(() => api.deleteRoom(room.id), `已删除房间「${room.name}」`);
  };

  const addDevice = async () => {
    if (!devRoom) {
      notify("请先创建房间", true);
      return;
    }
    await run(
      () => api.addDevice({ roomId: devRoom, type: devType, name: devName.trim() || undefined }),
      `已新增${typeMap.get(devType)?.name ?? devType}`
    );
    setDevName("");
  };

  const renameDevice = (device: Device, value: string) => {
    const name = value.trim();
    if (!name || name === device.name) return;
    run(() => api.updateDevice(device.id, { name }), `已重命名为「${name}」`);
  };

  const moveDevice = async (device: Device, roomId: string) => {
    if (!roomId || roomId === device.roomId || busy) return;
    setBusy(true);
    try {
      const moved = await api.updateDevice(device.id, { roomId });
      await onChanged();
      const unbound = moved.unboundFurniture?.length ?? 0;
      notify(`已移动「${device.name}」到「${roomMap.get(roomId)?.name ?? roomId}」`
        + (unbound ? `，解绑 ${unbound} 件家具` : ""));
    } catch (e: any) {
      notify(String(e?.message || e), true);
    } finally {
      setBusy(false);
    }
  };

  const removeDevice = async (device: Device) => {
    const ok = await confirmAction({
      title: "删除设备",
      message: `删除设备「${device.name}」？其状态历史会一并删除。`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    await run(() => api.deleteDevice(device.id), `已删除设备「${device.name}」`);
  };

  const addFurnitureType = async () => {
    const name = typeName.trim();
    if (!name) {
      notify("请填写类型名称", true);
      return;
    }
    if (!Number.isFinite(typeW) || !Number.isFinite(typeH)) {
      notify("请填写有效的尺寸", true);
      return;
    }
    await run(
      () => api.addFurnitureType({ name, w: Math.round(typeW), h: Math.round(typeH), icon: typeIcon }),
      `已新增家具类型「${name}」`
    );
    setTypeName("");
  };

  const renameFurnitureType = (item: FurnitureType, value: string) => {
    const name = value.trim();
    if (!name || name === item.name) return;
    run(() => api.updateFurnitureType(item.id, { name }), `已重命名为「${name}」`);
  };

  const resizeFurnitureType = (item: FurnitureType, key: "w" | "h", value: string) => {
    const next = Math.round(Number(value));
    if (!Number.isFinite(next) || next === item[key]) return;
    run(
      () => api.updateFurnitureType(item.id, { [key]: next }),
      `已更新「${item.name}」尺寸`
    );
  };

  const changeFurnitureTypeIcon = (item: FurnitureType, icon: string) => {
    if (icon === item.icon) return;
    run(() => api.updateFurnitureType(item.id, { icon }), `已更新「${item.name}」图标`);
  };

  const removeFurnitureType = async (item: FurnitureType) => {
    const ok = await confirmAction({
      title: "删除家具类型",
      message: `删除家具类型「${item.name}」？`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    await run(() => api.deleteFurnitureType(item.id), `已删除类型「${item.name}」`);
  };

  const describeError = (e: any) => {
    const details = Array.isArray(e?.details) ? e.details.slice(0, 3) : [];
    const suffix = details.length
      ? `；${details.map((d: any) => `第 ${d.row} 行 ${d.field}: ${d.message}`).join("；")}`
      : "";
    return `${String(e?.message || e)}${suffix}`;
  };

  const downloadJson = async () => {
    try {
      const snapshot = await api.exportSnapshot();
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "smarthome-export.json";
      link.click();
      URL.revokeObjectURL(url);
      notify("已导出 JSON 快照");
    } catch (e: any) {
      notify(describeError(e), true);
    }
  };

  const importJson = async (file: File) => {
    try {
      const data = JSON.parse(await file.text());
      const ok = await confirmAction({
        title: "导入 JSON 快照",
        message: "导入会按 ID 覆盖现有房间、设备、家具与类型，是否继续？",
        confirmText: "覆盖导入",
        danger: true,
      });
      if (!ok) return;
      const counts = await api.importSnapshot(data);
      await onChanged();
      notify(`导入完成：房间 ${counts.rooms ?? 0}、设备 ${counts.devices ?? 0}、家具 ${counts.furniture ?? 0}`);
    } catch (e: any) {
      notify(describeError(e), true);
    }
  };

  const importCsv = async (file: File) => {
    try {
      const counts = await api.importCsv(csvKind, await file.text());
      await onChanged();
      notify(`CSV 导入完成：${csvKind === "furniture" ? "家具" : "设备"} ${counts[csvKind] ?? 0} 条`);
    } catch (e: any) {
      notify(describeError(e), true);
    }
  };

  const shownDevices = filterRoom === "all" ? devices : devices.filter((d) => d.roomId === filterRoom);

  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="空间管理">
        <header className="modal-head">
          <div>
            <h2>空间管理</h2>
            <p>房间与墙体、设备实例、家具类型</p>
          </div>
          <button className="icon-btn text" onClick={onClose}>关闭</button>
        </header>

        <nav className="modal-tabs">
          <button className={tab === "rooms" ? "active" : ""} onClick={() => setTab("rooms")}>
            房间与墙体
          </button>
          <button className={tab === "devices" ? "active" : ""} onClick={() => setTab("devices")}>
            设备实例
          </button>
          <button className={tab === "types" ? "active" : ""} onClick={() => setTab("types")}>
            家具类型
          </button>
          <button className={tab === "data" ? "active" : ""} onClick={() => setTab("data")}>
            导入导出
          </button>
        </nav>

        <div className="modal-body">
          {tab === "rooms" && (
            <>
              <div className="manage-form">
                <label>
                  名称
                  <input value={roomName} onChange={(e) => setRoomName(e.target.value)} placeholder="如：书房" />
                </label>
                <label>
                  X
                  <input type="number" value={shape.x} onChange={(e) => setShape({ ...shape, x: Number(e.target.value) })} />
                </label>
                <label>
                  Y
                  <input type="number" value={shape.y} onChange={(e) => setShape({ ...shape, y: Number(e.target.value) })} />
                </label>
                <label>
                  宽
                  <input type="number" value={shape.w} onChange={(e) => setShape({ ...shape, w: Number(e.target.value) })} />
                </label>
                <label>
                  深
                  <input type="number" value={shape.h} onChange={(e) => setShape({ ...shape, h: Number(e.target.value) })} />
                </label>
                {props.floors && props.floors.length > 0 && (
                  <label>
                    楼层
                    <select value={roomFloor} onChange={(e) => setRoomFloor(e.target.value)}>
                      {props.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                    </select>
                  </label>
                )}
                <button className="btn" disabled={busy} onClick={addRoom}>新增矩形房间</button>
              </div>
              <p className="hint">新增房间按矩形生成，墙体默认沿四条边生成；坐标单位为厘米，画布 1200 × 800。</p>

              <div className="manage-list">
                {rooms.map((room) => {
                  const deviceCount = devices.filter((d) => d.roomId === room.id).length;
                  const furnitureCount = furniture.filter((f) => f.roomId === room.id).length;
                  return (
                    <div className="manage-row" key={room.id}>
                      <span className="manage-id">{room.id}</span>
                      <input defaultValue={room.name} onBlur={(e) => renameRoom(room, e.target.value)} />
                      <span className="manage-meta">{deviceCount} 台设备 · {furnitureCount} 件家具</span>
                      <button className="btn small danger" disabled={busy} onClick={() => void removeRoom(room)}>删除</button>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {tab === "devices" && (
            <>
              <div className="manage-form">
                <label>
                  房间
                  <select value={devRoom} onChange={(e) => setDevRoom(e.target.value)}>
                    {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </label>
                <label>
                  类型
                  <select value={devType} onChange={(e) => setDevType(e.target.value)}>
                    {deviceTypes.map((t) => <option key={t.type} value={t.type}>{t.name}</option>)}
                  </select>
                </label>
                <label>
                  名称
                  <input value={devName} onChange={(e) => setDevName(e.target.value)} placeholder="留空则用类型名" />
                </label>
                <button className="btn" disabled={busy} onClick={addDevice}>新增设备</button>
              </div>
              <p className="hint">新设备自动套用该类型的能力集与初始状态，注册后即可在平面图控制。</p>

              <div className="manage-filter">
                <label>
                  筛选房间
                  <select value={filterRoom} onChange={(e) => setFilterRoom(e.target.value)}>
                    <option value="all">全部房间</option>
                    {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </label>
                <span className="manage-meta">共 {shownDevices.length} 台</span>
              </div>

              <div className="manage-list">
                {shownDevices.map((device) => (
                  <div className="manage-row" key={device.id}>
                    <span className="manage-id">{device.id}</span>
                    <input defaultValue={device.name} onBlur={(e) => renameDevice(device, e.target.value)} />
                    <select value={device.roomId} onChange={(e) => moveDevice(device, e.target.value)}>
                      {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </select>
                    <span className="manage-meta">{typeMap.get(device.type)?.name ?? device.type}</span>
                    <button className="btn small danger" disabled={busy} onClick={() => void removeDevice(device)}>删除</button>
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === "data" && (
            <>
              <h3 className="settings-title">JSON 全量快照</h3>
              <p className="hint">包含房间、墙体、家具类型、设备、家具与设备状态；导入按 ID 覆盖，校验失败不会修改数据库。</p>
              <div className="furniture-actions">
                <button className="btn" onClick={downloadJson}>导出 JSON</button>
                <label className="btn file-btn">
                  导入 JSON
                  <input type="file" accept=".json,application/json"
                    onChange={(e) => e.target.files?.[0] && void importJson(e.target.files[0])} />
                </label>
              </div>

              <h3 className="settings-title">CSV 表格</h3>
              <p className="hint">固定表头；家具为 id,roomId,typeId,name,x,y,rotation,deviceId，设备为 id,roomId,name,type,driver。</p>
              <div className="furniture-actions">
                <button className="btn" onClick={() => void downloadCsv("furniture")}>导出家具 CSV</button>
                <button className="btn" onClick={() => void downloadCsv("devices")}>导出设备 CSV</button>
              </div>
              <div className="manage-form">
                <label>
                  导入类型
                  <select value={csvKind} onChange={(e) => setCsvKind(e.target.value as "furniture" | "devices")}>
                    <option value="furniture">家具</option>
                    <option value="devices">设备</option>
                  </select>
                </label>
                <label className="btn file-btn">
                  选择 CSV 导入
                  <input type="file" accept=".csv,text/csv"
                    onChange={(e) => e.target.files?.[0] && importCsv(e.target.files[0])} />
                </label>
              </div>
            </>
          )}

          {tab === "types" && (
            <>
              <div className="manage-form">
                <label>
                  名称
                  <input value={typeName} onChange={(e) => setTypeName(e.target.value)} placeholder="如：书柜" />
                </label>
                <label>
                  宽
                  <input type="number" value={typeW} onChange={(e) => setTypeW(Number(e.target.value))} />
                </label>
                <label>
                  深
                  <input type="number" value={typeH} onChange={(e) => setTypeH(Number(e.target.value))} />
                </label>
                <label>
                  示意图
                  <select value={typeIcon} onChange={(e) => setTypeIcon(e.target.value)}>
                    {ICON_OPTIONS.map((item) => (
                      <option key={item.key} value={item.key}>{item.label}</option>
                    ))}
                  </select>
                </label>
                <button className="btn" disabled={busy} onClick={addFurnitureType}>新增类型</button>
              </div>
              <p className="hint">
                尺寸单位为厘米，范围 10–600；示意图标识决定 2D 俯视图与 3D 沙盘样式，未知标识回退通用矩形；
                仍被家具引用的类型不能删除。
              </p>

              <div className="manage-list">
                {furnitureTypes.map((item) => (
                  <div className="manage-row" key={item.id}>
                    <FurnitureTypeThumb icon={item.icon} typeId={item.id} size={24} />
                    <span className="manage-id">{item.id}</span>
                    <select className="icon-select" value={ICON_OPTIONS.some((x) => x.key === item.icon) ? item.icon : "generic"}
                      aria-label={`${item.name} 示意图`}
                      onChange={(e) => changeFurnitureTypeIcon(item, e.target.value)}>
                      {ICON_OPTIONS.map((opt) => (
                        <option key={opt.key} value={opt.key}>{opt.label}</option>
                      ))}
                    </select>
                    <input defaultValue={item.name} onBlur={(e) => renameFurnitureType(item, e.target.value)} />
                    <input className="num" type="number" defaultValue={item.w}
                      onBlur={(e) => resizeFurnitureType(item, "w", e.target.value)} />
                    <input className="num" type="number" defaultValue={item.h}
                      onBlur={(e) => resizeFurnitureType(item, "h", e.target.value)} />
                    <span className="manage-meta">{usage.get(item.id) ?? 0} 件使用中</span>
                    <button className="btn small danger" disabled={busy || (usage.get(item.id) ?? 0) > 0}
                      title={(usage.get(item.id) ?? 0) > 0 ? "仍被家具引用，不能删除" : "删除类型"}
                      onClick={() => void removeFurnitureType(item)}>删除</button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
