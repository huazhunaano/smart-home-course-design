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
        <span className="login-eyebrow">第 18 组 · 智能家居</span>
        <h1>欢迎回家</h1>
        <p className="hint">登录后即可查看房间、控制设备与执行场景；首次登录建议在右上角「修改密码」更换默认口令</p>
        {!configured && (
          <p className="error">服务端尚未创建登录账号，请先初始化数据库。</p>
        )}
        <label className="login-field">
          <span>账号</span>
          <input type="text" value={username} autoFocus autoComplete="username"
            onChange={(e) => setUsername(e.target.value)}
            placeholder="请输入账号" disabled={busy || !configured} />
        </label>
        <label className="login-field">
          <span>密码</span>
          <input type="password" value={password} autoComplete="current-password"
            onChange={(e) => setPassword(e.target.value)}
            placeholder="请输入密码" disabled={busy || !configured} />
        </label>
        {error && <p className="error">{error}</p>}
        <button className="btn login-submit" type="submit"
          disabled={busy || !username.trim() || !password || !configured}>
          {busy ? "正在登录…" : "进入我的家"}
        </button>
        <div className="login-demo">
          <span>演示账号</span>
          <button type="button" onClick={() => { setUsername("root"); setPassword("123456"); }}>
            管理员 root / 123456
          </button>
          <button type="button" onClick={() => { setUsername("user"); setPassword("123456"); }}>
            普通用户 user / 123456
          </button>
        </div>
      </form>
    </div>
  );
}
