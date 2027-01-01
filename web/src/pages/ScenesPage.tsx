import { useState } from "react";
import { api } from "../api";
import type { CustomScene, Device, DeviceType, Room, Scene } from "../types";
import { SceneIcon } from "../components/icons";
import { SceneWizard } from "../components/SceneWizard";
import { confirmAction } from "../components/ConfirmDialog";

type Props = {
  rooms: Room[];
  devices: Device[];
  deviceTypes: DeviceType[];
  scenes: Scene[];
  customScenes: Record<string, CustomScene>;
  onReload: () => Promise<void>;
  onTrigger: (scene: Scene) => void;
  notify: (text: string, bad?: boolean) => void;
};

const SCENE_DESC: Record<string, string> = {
  home: "回家后自动开灯、开空调、启动电饭煲与热水器",
  away: "离家时关闭灯光、断电并启动清扫",
  sleep: "睡前关灯、空调静音、关闭电视",
  night: "夜间起夜打开夜灯与镜前灯",
};

export function ScenesPage(props: Props) {
  const { rooms, devices, deviceTypes, scenes, customScenes, onReload, onTrigger, notify } = props;
  const [wizard, setWizard] = useState<{ id: string; scene: CustomScene } | null | "new">(null);

  const customEntries = Object.entries(customScenes);

  const remove = async (id: string, name: string) => {
    const ok = await confirmAction({
      title: "删除自定义场景",
      message: `删除自定义场景「${name}」？`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteCustomScene(id);
      await onReload();
      notify(`已删除场景「${name}」`);
    } catch (e: any) {
      notify(String(e?.message || e), true);
    }
  };

  const describe = (scene: CustomScene) => {
    const names = scene.actions.map((a) => {
      const d = devices.find((x) => x.id === a.deviceId);
      return d?.name ?? a.deviceId;
    });
    return `${scene.actions.length} 项设置 · ${Array.from(new Set(names)).slice(0, 3).join("、")}`;
  };

  return (
    <div className="page scenes-page">
      <header className="page-head">
        <div>
          <span className="eyebrow">场景</span>
          <h1>快捷与自定义场景</h1>
        </div>
        <button className="btn" onClick={() => setWizard("new")}>+ 新建自定义场景</button>
      </header>

      <section className="scenes-section">
        <div className="section-head">
          <h2>内置场景</h2>
          <span>覆盖回家、离家、睡眠与起夜</span>
        </div>
        <div className="scene-page-grid">
          {scenes.filter((s) => !s.custom).map((scene) => (
            <article key={scene.id} className="scene-page-card">
              <span className="scene-page-icon"><SceneIcon sceneId={scene.id} size={24} /></span>
              <div className="scene-page-copy">
                <b>{scene.name}</b>
                <p>{SCENE_DESC[scene.id] ?? "一键执行"}</p>
              </div>
              <button className="btn small" disabled={!scene.enabled} onClick={() => onTrigger(scene)}>执行</button>
            </article>
          ))}
        </div>
      </section>

      <section className="scenes-section">
        <div className="section-head">
          <h2>我的自定义场景</h2>
          <span>{customEntries.length} 个</span>
        </div>
        {customEntries.length === 0 ? (
          <div className="empty-state">
            <b>还没有自定义场景</b>
            <span>点击右上角“新建自定义场景”，按步骤选择房间、设备和设置。</span>
          </div>
        ) : (
          <div className="scene-page-grid">
            {customEntries.map(([id, scene]) => (
              <article key={id} className="scene-page-card custom">
                <span className="scene-page-icon"><SceneIcon sceneId={id} size={24} /></span>
                <div className="scene-page-copy">
                  <b>{scene.name}</b>
                  <p>{describe(scene)}</p>
                </div>
                <div className="scene-page-actions">
                  <button className="btn small" onClick={() => onTrigger({
                    id, name: scene.name, enabled: scene.enabled !== false, custom: true,
                  })}>执行</button>
                  <button className="btn small ghost" onClick={() => setWizard({ id, scene })}>编辑</button>
                  <button className="btn small danger" onClick={() => void remove(id, scene.name)}>删除</button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {wizard && (
        <SceneWizard
          rooms={rooms}
          devices={devices}
          deviceTypes={deviceTypes}
          editing={wizard === "new" ? null : wizard}
          onClose={() => setWizard(null)}
          onSaved={onReload}
          notify={notify}
        />
      )}
    </div>
  );
}
