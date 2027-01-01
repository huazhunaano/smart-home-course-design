import { useState } from "react";
import { api } from "../api";

type Props = {
  username: string;
  usingDefault: boolean;
  onClose: () => void;
  onChanged: () => void;
};

const MIN_LENGTH = 8;

export function ChangePasswordDialog({ username, usingDefault, onClose, onChanged }: Props) {
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const localProblem = (() => {
    if (!oldPassword) return "请输入当前密码";
    if (newPassword.length < MIN_LENGTH) return `新密码至少 ${MIN_LENGTH} 位`;
    if (!/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword)) return "新密码需要同时包含字母与数字";
    if (newPassword === oldPassword) return "新密码不能与原密码相同";
    if (newPassword !== confirmPassword) return "两次输入的新密码不一致";
    return "";
  })();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (localProblem || busy) return;
    setBusy(true);
    setError("");
    try {
      await api.changePassword(oldPassword, newPassword);
      onChanged();
    } catch (err: any) {
      setError(String(err?.message || err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="modal confirm-dialog" role="dialog" aria-modal="true" aria-label="修改密码"
        onSubmit={submit}>
        <header className="modal-head">
          <div>
            <h2>修改密码</h2>
            <p>账号 {username}。修改后当前登录会失效，需要用新密码重新登录。</p>
          </div>
          <button type="button" className="icon-btn text" onClick={onClose}>关闭</button>
        </header>
        <div className="modal-body">
          {usingDefault && (
            <p className="hint warn-hint">当前仍在使用演示默认口令，建议先修改为个人密码。</p>
          )}
          <label className="login-field">
            <span>当前密码</span>
            <input type="password" value={oldPassword} autoComplete="current-password" autoFocus
              onChange={(e) => setOldPassword(e.target.value)} placeholder="请输入当前密码" />
          </label>
          <label className="login-field">
            <span>新密码</span>
            <input type="password" value={newPassword} autoComplete="new-password"
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={`至少 ${MIN_LENGTH} 位，包含字母与数字`} />
          </label>
          <label className="login-field">
            <span>确认新密码</span>
            <input type="password" value={confirmPassword} autoComplete="new-password"
              onChange={(e) => setConfirmPassword(e.target.value)} placeholder="再次输入新密码" />
          </label>
          {(error || (confirmPassword && localProblem)) && (
            <p className="error">{error || localProblem}</p>
          )}
        </div>
        <footer className="confirm-actions">
          <button type="button" className="btn ghost" onClick={onClose}>取消</button>
          <button type="submit" className="btn" disabled={busy || !!localProblem}>
            {busy ? "正在保存…" : "保存新密码"}
          </button>
        </footer>
      </form>
    </div>
  );
}
