import { useEffect, useRef, useState } from "react";
import { getToken } from "./auth";

export function useRealtime(onMessage: (msg: any) => void, enabled = true): boolean {
  const [online, setOnline] = useState(false);
  const handler = useRef(onMessage);
  handler.current = onMessage;

  useEffect(() => {
    if (!enabled) {
      setOnline(false);
      return;
    }
    let ws: WebSocket | null = null;
    let stopped = false;
    let timer: number | undefined;

    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      // 令牌通过连接建立后的首帧发送，避免出现在 URL 与访问日志中
      ws = new WebSocket(`${proto}://${location.host}/ws/state`);
      ws.onopen = () => {
        const token = getToken();
        ws?.send(JSON.stringify({ type: "auth", token: token ?? "" }));
        setOnline(true);
      };
      ws.onclose = () => {
        setOnline(false);
        if (!stopped) timer = window.setTimeout(connect, 2000);
      };
      ws.onmessage = (e) => {
        try {
          handler.current(JSON.parse(e.data));
        } catch {
          /* ignore malformed frame */
        }
      };
    };

    connect();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      ws?.close();
    };
  }, [enabled]);

  return online;
}
