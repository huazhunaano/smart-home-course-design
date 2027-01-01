type Props = { typeId: string; icon?: string; w: number; h: number; active?: boolean };

/**
 * 平面图中的家具具体图形：按 typeId 绘制床、沙发、衣柜、餐桌、书桌等，
 * 避免只用矩形占位。坐标位于 0..w / 0..h，外层负责旋转与拖拽。
 */
export function FurnitureGlyph({ typeId, icon, w, h, active }: Props) {
  const key = icon || typeId;
  const stroke = active ? "var(--accent)" : "var(--furniture-stroke)";
  const fill = active ? "var(--furniture-active)" : "var(--furniture-fill)";
  const soft = "var(--furniture-soft, #f3ede3)";
  const line = { fill, stroke, strokeWidth: 1.5, strokeLinejoin: "round" as const };
  const detail = { fill: "none", stroke, strokeWidth: 1.2, strokeLinecap: "round" as const };
  const muted = { fill: soft, stroke, strokeWidth: 1.2 };

  if (key === "sofa") {
    return (
      <g pointerEvents="none">
        <rect x={2} y={4} width={w - 4} height={h - 8} rx={10} {...line} />
        <rect x={8} y={0} width={w - 16} height={Math.max(14, h * 0.3)} rx={8} {...muted} />
        <rect x={0} y={10} width={14} height={h - 20} rx={7} {...muted} />
        <rect x={w - 14} y={10} width={14} height={h - 20} rx={7} {...muted} />
        <line x1={w * 0.36} y1={h * 0.42} x2={w * 0.36} y2={h - 12} {...detail} />
        <line x1={w * 0.64} y1={h * 0.42} x2={w * 0.64} y2={h - 12} {...detail} />
      </g>
    );
  }

  if (key === "bed_double" || typeId === "bed_single") {
    const double = typeId === "bed_double";
    const pillows = double ? [w * 0.26, w * 0.74] : [w * 0.5];
    const pillowW = double ? w * 0.34 : w * 0.56;
    return (
      <g pointerEvents="none">
        <rect x={2} y={2} width={w - 4} height={h - 4} rx={8} {...line} />
        <rect x={8} y={10} width={w - 16} height={h * 0.82} rx={6} {...muted} />
        <rect x={6} y={0} width={w - 12} height={12} rx={5} {...line} />
        {pillows.map((cx) => (
          <rect key={cx} x={cx - pillowW / 2} y={18} width={pillowW} height={Math.min(34, h * 0.16)}
            rx={7} fill="var(--card, #fff)" stroke={stroke} strokeWidth={1.1} />
        ))}
        <path
          d={`M 12 ${h * 0.46} H ${w - 12} V ${h - 12} Q ${w - 12} ${h - 8} ${w - 16} ${h - 8} H 16 Q 12 ${h - 8} 12 ${h - 12} Z`}
          {...muted}
        />
        <path d={`M 16 ${h * 0.58} Q ${w * 0.5} ${h * 0.5} ${w - 16} ${h * 0.58}`} {...detail} />
      </g>
    );
  }

  if (key === "wardrobe") {
    return (
      <g pointerEvents="none">
        <rect x={2} y={2} width={w - 4} height={h - 4} rx={6} {...line} />
        <line x1={w / 2} y1={4} x2={w / 2} y2={h - 4} {...detail} />
        <line x1={w * 0.25} y1={h * 0.5} x2={w * 0.25} y2={h * 0.72} {...detail} />
        <line x1={w * 0.75} y1={h * 0.5} x2={w * 0.75} y2={h * 0.72} {...detail} />
        <rect x={8} y={h * 0.16} width={w - 16} height={4} rx={2} fill={soft} />
      </g>
    );
  }

  if (key === "dining_table") {
    const chair = Math.min(18, w * 0.14);
    return (
      <g pointerEvents="none">
        <rect x={chair} y={chair} width={w - chair * 2} height={h - chair * 2} rx={10} {...line} />
        <rect x={chair + 6} y={chair + 6} width={w - chair * 2 - 12} height={h - chair * 2 - 12}
          rx={6} {...muted} />
        <rect x={w * 0.32} y={2} width={w * 0.36} height={chair - 2} rx={6} {...muted} />
        <rect x={w * 0.32} y={h - chair} width={w * 0.36} height={chair - 2} rx={6} {...muted} />
        <rect x={2} y={h * 0.34} width={chair - 2} height={h * 0.32} rx={6} {...muted} />
        <rect x={w - chair} y={h * 0.34} width={chair - 2} height={h * 0.32} rx={6} {...muted} />
      </g>
    );
  }

  if (key === "tv_cabinet") {
    return (
      <g pointerEvents="none">
        <rect x={2} y={h * 0.32} width={w - 4} height={h * 0.62} rx={6} {...line} />
        <line x1={w * 0.5} y1={h * 0.36} x2={w * 0.5} y2={h - 6} {...detail} />
        <rect x={w * 0.16} y={2} width={w * 0.68} height={h * 0.36} rx={5}
          fill="var(--card, #fff)" stroke={stroke} strokeWidth={1.5} />
        <rect x={w * 0.2} y={6} width={w * 0.6} height={h * 0.24} rx={3} fill={soft} />
      </g>
    );
  }

  if (key === "desk") {
    return (
      <g pointerEvents="none">
        <rect x={2} y={h * 0.42} width={w - 4} height={h * 0.52} rx={6} {...line} />
        <rect x={w * 0.28} y={4} width={w * 0.44} height={h * 0.34} rx={4}
          fill="var(--card, #fff)" stroke={stroke} strokeWidth={1.4} />
        <line x1={w * 0.5} y1={h * 0.38} x2={w * 0.5} y2={h * 0.46} {...detail} />
        <line x1={w * 0.42} y1={h * 0.46} x2={w * 0.58} y2={h * 0.46} {...detail} />
        <rect x={w * 0.36} y={h * 0.62} width={w * 0.28} height={h * 0.2} rx={3} fill={soft} />
      </g>
    );
  }

  if (key === "nightstand") {
    return (
      <g pointerEvents="none">
        <rect x={2} y={h * 0.32} width={w - 4} height={h * 0.64} rx={6} {...line} />
        <line x1={6} y1={h * 0.58} x2={w - 6} y2={h * 0.58} {...detail} />
        <circle cx={w / 2} cy={h * 0.18} r={Math.min(w, h) * 0.16} {...muted} />
        <line x1={w / 2} y1={h * 0.02} x2={w / 2} y2={h * 0.18} {...detail} />
      </g>
    );
  }

  return (
    <g pointerEvents="none">
      <rect x={2} y={2} width={w - 4} height={h - 4} rx={8} {...line} />
      <rect x={10} y={10} width={w - 20} height={h - 20} rx={5} {...muted} />
    </g>
  );
}
