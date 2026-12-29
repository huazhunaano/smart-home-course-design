import { useState } from "react";
import { api } from "../api";
import type { CustomScene, Device, DeviceType, NlParseResult, Room, Scene } from "../types";
import { SceneIcon } from "../components/icons";
import { SceneWizard } from "../components/SceneWizard";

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
  home: "回家后自动开灯、开空调、打开窗帘",
  away: "离家时关闭灯光、断电并启动清扫",
  sleep: "睡前关灯、合上窗帘、空调静音",
  night: "夜间起夜打开夜灯与镜前灯",
};

export function ScenesPage(props: Props) {
  const { rooms, devices, deviceTypes, scenes, customScenes, onReload, onTrigger, notify } = props;
  const [wizard, setWizard] = useState<{ id: string; scene: CustomScene } | null | "new">(null);
  const [nlText, setNlText] = useState("");
  const [nlBusy, setNlBusy] = useState(false);
  const [nlResult, setNlResult] = useState<NlParseResult | null>(null);

  const customEntries = Object.entries(customScenes);

  const runNl = async (confirmed = false) => {
    const text = nlText.trim();
    if (!text || nlBusy) return;
    setNlBusy(true);
    try {
      const res = await api.nlExecute(text, confirmed);
      setNlResult(res);
      if (res.executed) {
        await onReload();
        notify(res.reply);
      } else if (res.ok && res.needsConfirm) {
        notify("该操作需要二次确认");
      } else if (!res.ok) {
        notify(res.reply, true);
      }
    } catch (e: any) {
      notify(String(e?.message || e), true);
    } finally {
      setNlBusy(false);
    }
  };

  const remove = async (id: string, name: string) => {
    if (!window.confirm(`删除自定义场景「${name}」？`)) return;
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
          <p>内置场景开箱即用；自定义场景用分步向导组合多个设备，不需要理解字段。</p>
        </div>
        <button className="btn" onClick={() => setWizard("new")}>+ 新建自定义场景</button>
      </header>

      <section className="nl-panel">
        <div className="section-head">
          <h2>一句话控制（E3）</h2>
          <span>中文自然语言解析 · 白名单校验 · 危险操作二次确认</span>
        </div>
        <div className="nl-row">
          <input value={nlText} onChange={(e) => { setNlText(e.target.value); }}
            onKeyDown={(e) => { if (e.key === "Enter") void runNl(false); }}
            placeholder="例如：把客厅空调调到 26 度 / 打开客厅灯 / 拉开客厅窗帘" />
          <button className="btn" disabled={nlBusy || !nlText.trim()} onClick={() => void runNl(false)}>
            {nlBusy ? "解析中…" : "发送"}
          </button>
        </div>
        <div className="nl-examples">
          {["把客厅空调调到 26 度", "打开客厅灯", "把客厅灯亮度调到 60%", "拉开主卧窗帘"].map((example) => (
            <button key={example} className="nl-example" onClick={() => setNlText(example)}>{example}</button>
          ))}
        </div>
        {nlResult && (
          <div className={nlResult.ok ? "nl-result" : "nl-result bad"}>
            <div className="nl-reply">
              <b>{nlResult.reply}</b>
              <span>{nlResult.parser === "llm" ? "大模型解析" : "关键词降级解析"}</span>
            </div>
            {nlResult.ok && nlResult.needsConfirm && !nlResult.executed && (
              <div className="nl-confirm">
                <span>该操作涉及门锁解锁或关闭冰箱等危险操作，请确认：</span>
                <button className="btn small" disabled={nlBusy} onClick={() => void runNl(true)}>确认执行</button>
                <button className="btn small ghost" onClick={() => setNlResult(null)}>取消</button>
              </div>
            )}
            {nlResult.commands.length > 0 && (
              <div className="nl-commands">
                {nlResult.commands.map((cmd, i) => (
                  <span key={`${cmd.deviceId}-${cmd.capability}-${i}`}>
                    {cmd.deviceName} · {cmd.capability} → {String(cmd.value)}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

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
