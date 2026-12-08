import { useState } from "react";
import { api } from "../api";
import { setToken } from "../auth";

type Props = {
  configured: boolean;
  onSuccess: () => void;
};

export function LoginScreen({ configured, onSuccess }: Props) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await api.login(password);
      if (res.token) setToken(res.token);
      onSuccess();
    } catch (err: any) {
      setError(String(err?.message || err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <div className="logo">⌂</div>
        <h1>智能家居控制台</h1>
        <p className="hint">第 18 组 · 请输入演示口令</p>
        {!configured && (
          <p className="error">服务端尚未配置口令，请设置 SMART_HOME_PASSWORD 或 SMART_HOME_PASSWORD_HASH。</p>
        )}
        <input type="password" value={password} autoFocus
          onChange={(e) => setPassword(e.target.value)}
          placeholder="登录口令" disabled={busy || !configured} />
        {error && <p className="error">{error}</p>}
        <button className="btn" type="submit" disabled={busy || !password || !configured}>
          {busy ? "正在登录…" : "登录"}
        </button>
        <p className="hint">令牌保存在 sessionStorage，8 小时后自动过期。</p>
      </form>
    </div>
  );
}
