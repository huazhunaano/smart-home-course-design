import type { EnvSample } from "../types";

type Props = { samples: EnvSample[]; roomName: string };

const W = 620;
const H = 120;
const PAD = 22;

export function EnvChart({ samples, roomName }: Props) {
  if (samples.length < 2) {
    return (
      <div className="env-chart">
        <div className="env-chart-head">
          <b>环境趋势</b>
          <span>{roomName} · 近 1 小时</span>
        </div>
        <div className="env-chart-empty">采样不足，至少需要 2 条温湿度记录</div>
      </div>
    );
  }

  const temps = samples.map((s) => s.temperature);
  const hums = samples.map((s) => s.humidity);
  const tMin = Math.min(...temps);
  const tMax = Math.max(...temps);
  const tSpan = Math.max(0.5, tMax - tMin);
  const hMin = Math.min(...hums);
  const hMax = Math.max(...hums);
  const hSpan = Math.max(1, hMax - hMin);

  const x = (i: number) => PAD + (i * (W - PAD * 2)) / (samples.length - 1);
  const yTemp = (v: number) => H - PAD - ((v - tMin) / tSpan) * (H - PAD * 2);
  const yHum = (v: number) => H - PAD - ((v - hMin) / hSpan) * (H - PAD * 2);

  const tempLine = samples.map((s, i) => `${x(i)},${yTemp(s.temperature)}`).join(" ");
  const humLine = samples.map((s, i) => `${x(i)},${yHum(s.humidity)}`).join(" ");
  const latest = samples[samples.length - 1];

  return (
    <div className="env-chart">
      <div className="env-chart-head">
        <b>环境趋势</b>
        <span>
          {roomName} · 近 1 小时 · {latest.temperature.toFixed(1)}℃ / 湿度 {latest.humidity.toFixed(0)}%
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="env-chart-svg" role="img" aria-label="温湿度趋势">
        <defs>
          <linearGradient id="envTempFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.24" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <line x1={PAD} y1={H - PAD} x2={W - PAD} y2={H - PAD} stroke="var(--line-strong)" />
        <line x1={PAD} y1={PAD} x2={PAD} y2={H - PAD} stroke="var(--line-strong)" />
        <polygon points={`${PAD},${H - PAD} ${tempLine} ${W - PAD},${H - PAD}`}
          fill="url(#envTempFill)" />
        <polyline points={tempLine} fill="none" stroke="var(--accent)" strokeWidth="2.2" />
        <polyline points={humLine} fill="none" stroke="var(--sub)" strokeWidth="1.8"
          strokeDasharray="5 4" />
        {samples.map((s, i) => (
          <g key={`${s.ts}-${i}`}>
            <circle cx={x(i)} cy={yTemp(s.temperature)} r="2.4" fill="var(--accent)" />
            <circle cx={x(i)} cy={yHum(s.humidity)} r="2" fill="var(--sub)" />
          </g>
        ))}
        <text x={PAD + 4} y={PAD - 6} className="env-chart-label">
          温度 {tMin.toFixed(1)}–{tMax.toFixed(1)}℃
        </text>
        <text x={W - PAD} y={PAD - 6} textAnchor="end" className="env-chart-label">
          湿度 {hMin.toFixed(0)}–{hMax.toFixed(0)}%
        </text>
      </svg>
      <div className="env-chart-legend">
        <span><i className="line solid" />温度</span>
        <span><i className="line dashed" />湿度</span>
        <span className="hint-inline">演示采样 · 共 {samples.length} 条</span>
      </div>
    </div>
  );
}
