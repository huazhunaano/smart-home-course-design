type Props = { typeId: string; icon?: string; size?: number; className?: string };

/** 家具类型示意图：按服务端下发的 icon 标识渲染俯视简图，未知标识回退通用矩形。 */
export function FurnitureTypeThumb({ typeId, icon, size = 28, className }: Props) {
  const key = icon || typeId;
  const common = { fill: "var(--thumb-fill)", stroke: "var(--thumb-stroke)", strokeWidth: 1.4 };
  const lines = { stroke: "var(--thumb-line)", strokeWidth: 1 };

  return (
    <svg
      width={size}
      height={Math.round(size * 0.69)}
      viewBox="0 0 64 44"
      className={className}
      aria-hidden="true"
    >
      {key === "sofa" && (
        <>
          <rect x="6" y="12" width="52" height="24" rx="4" {...common} />
          <rect x="6" y="12" width="52" height="8" rx="4" fill="var(--thumb-soft)" stroke="var(--thumb-stroke)" strokeWidth="1.2" />
          <line x1="24" y1="20" x2="24" y2="36" {...lines} />
          <line x1="40" y1="20" x2="40" y2="36" {...lines} />
        </>
      )}
      {key === "bed_double" && (
        <>
          <rect x="6" y="6" width="52" height="32" rx="3" {...common} />
          <rect x="10" y="9" width="18" height="10" rx="2" fill="var(--card)" stroke="var(--thumb-line)" />
          <rect x="36" y="9" width="18" height="10" rx="2" fill="var(--card)" stroke="var(--thumb-line)" />
          <line x1="6" y1="24" x2="58" y2="24" {...lines} />
        </>
      )}
      {key === "bed_single" && (
        <>
          <rect x="14" y="6" width="36" height="32" rx="3" {...common} />
          <rect x="18" y="9" width="28" height="10" rx="2" fill="var(--card)" stroke="var(--thumb-line)" />
          <line x1="14" y1="24" x2="50" y2="24" {...lines} />
        </>
      )}
      {key === "wardrobe" && (
        <>
          <rect x="10" y="6" width="44" height="32" rx="2" {...common} />
          <line x1="32" y1="6" x2="32" y2="38" {...lines} />
          <circle cx="28" cy="22" r="1.2" fill="var(--thumb-stroke)" />
          <circle cx="36" cy="22" r="1.2" fill="var(--thumb-stroke)" />
        </>
      )}
      {key === "dining_table" && (
        <>
          <rect x="14" y="12" width="36" height="20" rx="2" {...common} />
          <circle cx="10" cy="15" r="3" fill="var(--card)" stroke="var(--thumb-line)" />
          <circle cx="10" cy="29" r="3" fill="var(--card)" stroke="var(--thumb-line)" />
          <circle cx="54" cy="15" r="3" fill="var(--card)" stroke="var(--thumb-line)" />
          <circle cx="54" cy="29" r="3" fill="var(--card)" stroke="var(--thumb-line)" />
        </>
      )}
      {key === "tv_cabinet" && (
        <>
          <rect x="5" y="20" width="54" height="12" rx="2" {...common} />
          <rect x="18" y="6" width="28" height="11" rx="1" fill="var(--card)" stroke="var(--thumb-line)" />
          <line x1="32" y1="17" x2="32" y2="20" {...lines} />
        </>
      )}
      {key === "desk" && (
        <>
          <rect x="6" y="14" width="52" height="14" rx="2" {...common} />
          <circle cx="32" cy="35" r="5" fill="var(--card)" stroke="var(--thumb-line)" />
        </>
      )}
      {key === "nightstand" && (
        <>
          <rect x="18" y="8" width="28" height="28" rx="2" {...common} />
          <line x1="18" y1="18" x2="46" y2="18" {...lines} />
          <line x1="18" y1="26" x2="46" y2="26" {...lines} />
          <circle cx="32" cy="13" r="1.2" fill="var(--thumb-stroke)" />
          <circle cx="32" cy="22" r="1.2" fill="var(--thumb-stroke)" />
        </>
      )}
      {!["sofa", "bed_double", "bed_single", "wardrobe", "dining_table", "tv_cabinet", "desk", "nightstand"].includes(key) && (
        <>
          <rect x="12" y="8" width="40" height="28" rx="3" {...common} strokeDasharray="4 3" />
          <line x1="12" y1="8" x2="52" y2="36" {...lines} strokeDasharray="3 3" />
          <line x1="52" y1="8" x2="12" y2="36" {...lines} strokeDasharray="3 3" />
        </>
      )}
    </svg>
  );
}
