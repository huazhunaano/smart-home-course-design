import { useEffect, useState } from "react";

export function PerfMeter() {
  const [fps, setFps] = useState(0);
  const [firstPaint, setFirstPaint] = useState<number | null>(null);
  const [dcl, setDcl] = useState<number | null>(null);

  useEffect(() => {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (nav) {
      setDcl(Math.round(nav.domContentLoadedEventEnd));
      setFirstPaint(Math.round(nav.responseEnd));
    }
    const paint = performance.getEntriesByType("paint")
      .find((entry) => entry.name === "first-contentful-paint");
    if (paint) setFirstPaint(Math.round(paint.startTime));
  }, []);

  useEffect(() => {
    let frames = 0;
    let last = performance.now();
    let raf = 0;
    const loop = (now: number) => {
      frames += 1;
      if (now - last >= 1000) {
        setFps(Math.round((frames * 1000) / (now - last)));
        frames = 0;
        last = now;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="perf-meter" title="URL 加 ?perf=1 显示">
      <span>FPS <b>{fps}</b></span>
      <span>首屏 <b>{firstPaint ?? "—"}</b> ms</span>
      <span>DCL <b>{dcl ?? "—"}</b> ms</span>
    </div>
  );
}
