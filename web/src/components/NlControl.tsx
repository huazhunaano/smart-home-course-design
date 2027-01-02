import { useState } from "react";
import { api } from "../api";
import type { NlParseResult } from "../types";

type Props = {
  onReload: () => Promise<void>;
  notify: (text: string, bad?: boolean) => void;
};

export function NlControl({ onReload, notify }: Props) {
  const [nlText, setNlText] = useState("");
  const [nlBusy, setNlBusy] = useState(false);
  const [nlResult, setNlResult] = useState<NlParseResult | null>(null);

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

  return (
    <section className="nl-panel">
      <div className="section-head">
        <h2>一句话控制</h2>
      </div>
      <div className="nl-row">
        <input value={nlText} onChange={(e) => { setNlText(e.target.value); }}
          onKeyDown={(e) => { if (e.key === "Enter") void runNl(false); }}
          placeholder="例如：把客厅空调调到 26 度 / 打开客厅灯 / 打开客厅灯并把客厅空调调到 26 度" />
        <button className="btn" disabled={nlBusy || !nlText.trim()} onClick={() => void runNl(false)}>
          {nlBusy ? "解析中…" : "发送"}
        </button>
      </div>
      <div className="nl-examples">
        {["把客厅空调调到 26 度", "打开客厅灯", "把客厅灯亮度调到 60%",
          "把客厅空调调高两度", "打开客厅灯并把客厅空调调到 26 度"].map((example) => (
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
  );
}
