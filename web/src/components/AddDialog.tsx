import { useState } from "react";
import type { DeviceType, FurnitureType, Room } from "../types";
import { DeviceIcon } from "./icons";
import { FurnitureTypeThumb } from "./FurnitureTypeThumb";
import { FURNITURE_DRAG_TYPE } from "../layout";

type Category = "all" | "furniture" | "device";

type Props = {
  rooms: Room[];
  furnitureTypes: FurnitureType[];
  deviceTypes: DeviceType[];
  defaultRoomId: string;
  onClose: () => void;
  onAddFurniture: (typeId: string, roomId: string) => Promise<void>;
  onAddDevice: (type: string, name: string, roomId: string) => Promise<void>;
  /** 拖拽家具卡片时关闭弹窗，让平面图露出来作为落点 */
  onDragFurnitureStart?: (typeId: string) => void;
};

export function AddDialog(props: Props) {
  const { rooms, furnitureTypes, deviceTypes, defaultRoomId, onClose } = props;
  const [category, setCategory] = useState<Category>("all");
  const [roomId, setRoomId] = useState(defaultRoomId || rooms[0]?.id || "");
  const [deviceType, setDeviceType] = useState(deviceTypes[0]?.type ?? "");
  const [deviceName, setDeviceName] = useState("");
  const [busy, setBusy] = useState(false);

  const selectedRoom = rooms.find((r) => r.id === roomId);
  const selectedDeviceType = deviceTypes.find((t) => t.type === deviceType);

  const addFurniture = async (typeId: string) => {
    if (!roomId || busy) return;
    setBusy(true);
    try {
      await props.onAddFurniture(typeId, roomId);
    } finally {
      setBusy(false);
    }
  };

  const addDevice = async () => {
    if (!roomId || !deviceType || busy) return;
    setBusy(true);
    try {
      await props.onAddDevice(deviceType, deviceName.trim(), roomId);
      setDeviceName("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal add-modal" role="dialog" aria-modal="true" aria-label="添加家具或设备">
        <header className="modal-head">
          <div>
            <h2>添加到房间</h2>
            <p>家具可直接拖到平面图指定位置，或点击添加到房间中心；设备点选后添加</p>
          </div>
          <button className="icon-btn text" onClick={onClose}>关闭</button>
        </header>

        <div className="modal-body">
          <div className="add-toolbar">
            <label className="add-room">
              <span>目标房间</span>
              <select value={roomId} onChange={(e) => setRoomId(e.target.value)}>
                {rooms.map((room) => (
                  <option key={room.id} value={room.id}>{room.name}</option>
                ))}
              </select>
            </label>
            <div className="segmented" role="tablist" aria-label="添加分类">
              {([
                ["all", "全部"],
                ["furniture", "家具"],
                ["device", "设备"],
              ] as [Category, string][]).map(([key, label]) => (
                <button key={key} role="tab" aria-selected={category === key}
                  className={category === key ? "segmented-item active" : "segmented-item"}
                  onClick={() => setCategory(key)}>
                  {label}
                </button>
              ))}
            </div>
          </div>

          {(category === "all" || category === "furniture") && (
            <section className="add-section">
              <div className="add-section-head">
                <h3>家具</h3>
                <span>添加到「{selectedRoom?.name ?? "未选择房间"}」</span>
              </div>
              <div className="add-grid">
                {furnitureTypes.map((type) => (
                  <button key={type.id} className="add-card" disabled={!roomId || busy}
                    draggable={!!roomId && !busy}
                    title="拖到平面图指定位置，或点击添加到房间中心"
                    onDragStart={(e) => {
                      if (!roomId) return;
                      e.dataTransfer.setData(FURNITURE_DRAG_TYPE, type.id);
                      e.dataTransfer.effectAllowed = "copy";
                      // 延后一帧关闭弹窗，保证浏览器已捕获拖拽图像
                      window.setTimeout(() => props.onDragFurnitureStart?.(type.id), 0);
                    }}
                    onClick={() => void addFurniture(type.id)}>
                    <FurnitureTypeThumb icon={type.icon ?? type.id} typeId={type.id} size={38} />
                    <span className="add-card-name">{type.name}</span>
                    <span className="add-card-meta">{type.w} × {type.h} cm</span>
                    <span className="add-card-action">拖拽 / 添加</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {(category === "all" || category === "device") && (
            <section className="add-section">
              <div className="add-section-head">
                <h3>设备</h3>
                <span>新设备会套用类型能力与初始状态</span>
              </div>
              <div className="add-device-grid">
                {deviceTypes.map((type) => (
                  <button key={type.type}
                    className={deviceType === type.type ? "add-card device selected" : "add-card device"}
                    onClick={() => setDeviceType(type.type)}>
                    <span className="add-device-icon"><DeviceIcon type={type.type} icon={type.icon} size={22} /></span>
                    <span className="add-card-name">{type.name}</span>
                  </button>
                ))}
              </div>
              <div className="add-device-form">
                <label>
                  <span>设备名称（可选）</span>
                  <input value={deviceName} maxLength={40} onChange={(e) => setDeviceName(e.target.value)}
                    placeholder={selectedDeviceType ? `${selectedDeviceType.name}（自动命名）` : "设备名称"} />
                </label>
                <button className="btn" disabled={!roomId || !deviceType || busy} onClick={() => void addDevice()}>
                  {busy ? "添加中…" : `添加${selectedDeviceType?.name ?? "设备"}`}
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
