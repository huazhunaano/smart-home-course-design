import type { Device, OutdoorWeather, Scene, User } from "../types";
import { SceneIcon } from "../components/icons";
import { NlControl } from "../components/NlControl";

type Props = {
  user: User | null;
  scenes: Scene[];
  devices: Device[];
  online: boolean;
  busyScene: string | null;
  outdoor: OutdoorWeather | null;
  onTrigger: (scene: Scene) => void;
  onReload: () => Promise<void>;
  notify: (text: string, bad?: boolean) => void;
};

const SCENE_DESC: Record<string, string> = {
  home: "开灯 · 空调 · 窗帘",
  away: "关灯 · 断电 · 清扫",
  sleep: "关灯 · 窗帘 · 静音",
  night: "夜灯 · 镜前灯",
};

function greetingLine(): string {
  const hour = new Date().getHours();
  if (hour < 6) return "夜深了，早点休息";
  if (hour < 11) return "早上好，今天也元气满满";
  if (hour < 14) return "中午好，记得按时吃饭";
  if (hour < 18) return "下午好，欢迎回家";
  return "晚上好，辛苦了";
}

export function HomePage({ scenes, devices, online, busyScene, outdoor, onTrigger, onReload, notify }: Props) {
  const builtIn = scenes.filter((s) => !s.custom);
  const custom = scenes.filter((s) => s.custom);
  const onCount = devices.filter((d) => d.state?.power === true).length;

  return (
    <div className="home-page">
      <section className="home-hero">
        <span className="home-eyebrow">我的家</span>
        <h1>{greetingLine()}</h1>
        <p>今天也为你守着温度、灯光与安心。</p>
        <div className="home-summary">
          <span className={online ? "home-dot online" : "home-dot"} />
          <span>{online ? "全屋在线" : "正在连接中枢"}</span>
          <i />
          <span>{devices.length} 台设备</span>
          <i />
          <span>{onCount} 台开启</span>
          {outdoor?.available && outdoor.temperature != null && (
            <>
              <i />
              <span className="outdoor-inline"
                title={`${outdoor.located ? "基于当前位置 · " : ""}来源：${outdoor.source}${outdoor.stale ? "（缓存）" : ""}`}>
                室外 {outdoor.city} {outdoor.temperature.toFixed(1)}℃ / 湿度 {outdoor.humidity ?? "--"}%
              </span>
            </>
          )}
        </div>
      </section>

      <section className="home-quick">
        <div className="home-section-head">
          <h2>快捷操作</h2>
          <span>点一下，全屋设备自动联动</span>
        </div>
        <div className="quick-grid">
          {builtIn.map((scene) => (
            <button key={scene.id} className={`quick-card quick-${scene.id}`}
              disabled={!scene.enabled || busyScene === scene.id}
              onClick={() => onTrigger(scene)}>
              <span className="quick-icon"><SceneIcon sceneId={scene.id} size={28} /></span>
              <span className="quick-copy">
                <b>{scene.name}</b>
                <em>{busyScene === scene.id ? "正在执行…" : (SCENE_DESC[scene.id] ?? "一键执行")}</em>
              </span>
              <span className="quick-arrow">→</span>
            </button>
          ))}
        </div>
        {custom.length > 0 && (
          <div className="home-custom">
            <span className="home-custom-label">我的场景</span>
            <div className="home-custom-list">
              {custom.map((scene) => (
                <button key={scene.id} className="home-custom-chip"
                  disabled={!scene.enabled || busyScene === scene.id}
                  onClick={() => onTrigger(scene)}>
                  {scene.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      <NlControl onReload={onReload} notify={notify} />
    </div>
  );
}
