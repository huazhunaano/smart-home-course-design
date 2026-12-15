import { useState } from "react";
import { api } from "../api";
import { setToken } from "../auth";

type Props = {
  configured: boolean;
  onSuccess: () => void;
};

export function LoginScreen({ configured, onSuccess }: Props) {
  const [username, setUsername] = useState("root");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await api.login(username.trim(), password);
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
        <p className="hint">第 18 组 · 请使用账号密码登录</p>
        {!configured && (
          <p className="error">服务端尚未创建登录账号，请先初始化数据库。</p>
        )}
        <input type="text" value={username} autoFocus autoComplete="username"
          onChange={(e) => setUsername(e.target.value)}
          placeholder="账号" disabled={busy || !configured} />
        <input type="password" value={password} autoComplete="current-password"
          onChange={(e) => setPassword(e.target.value)}
          placeholder="密码" disabled={busy || !configured} />
        {error && <p className="error">{error}</p>}
        <button className="btn" type="submit"
          disabled={busy || !username.trim() || !password || !configured}>
          {busy ? "正在登录…" : "登录"}
        </button>
        <p className="hint">演示账号 root，密码 123456；令牌保存在 sessionStorage，8 小时后自动过期。</p>
      </form>
    </div>
  );
}
