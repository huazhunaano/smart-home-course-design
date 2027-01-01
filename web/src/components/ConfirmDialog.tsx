import { useEffect, useRef, useState } from "react";

type ConfirmOptions = {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
};

type PromptOptions = {
  title?: string;
  label?: string;
  message?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmText?: string;
  validate?: (value: string) => string | null;
};

type Pending =
  | { kind: "confirm"; opts: ConfirmOptions; resolve: (value: boolean) => void }
  | { kind: "prompt"; opts: PromptOptions; resolve: (value: string | null) => void };

let pending: Pending | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function clearPending() {
  pending = null;
  emit();
}

/** 统一的确认弹窗：替代原生 window.confirm，支持标题、危险操作样式与无障碍语义。 */
export function confirmAction(options: ConfirmOptions | string): Promise<boolean> {
  if (pending) {
    if (pending.kind === "confirm") pending.resolve(false);
    else pending.resolve(null);
  }
  return new Promise<boolean>((resolve) => {
    pending = {
      kind: "confirm",
      opts: typeof options === "string" ? { message: options } : options,
      resolve,
    };
    emit();
  });
}

/** 统一的输入弹窗：替代原生 window.prompt。 */
export function promptAction(options: PromptOptions): Promise<string | null> {
  if (pending) {
    if (pending.kind === "confirm") pending.resolve(false);
    else pending.resolve(null);
  }
  return new Promise<string | null>((resolve) => {
    pending = { kind: "prompt", opts: options, resolve };
    emit();
  });
}

/** 挂在 App 根部，渲染当前等待用户处理的确认 / 输入弹窗。 */
export function DialogHost() {
  const [item, setItem] = useState<Pending | null>(pending);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => subscribe(() => {
    setError("");
    if (pending?.kind === "prompt") setValue(pending.opts.defaultValue ?? "");
    setItem(pending);
  }), []);

  useEffect(() => {
    if (item?.kind === "prompt") {
      const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
      return () => window.clearTimeout(timer);
    }
  }, [item]);

  if (!item) return null;

  const close = (result: boolean | string | null) => {
    const current = item;
    pending = null;
    emit();
    if (current.kind === "confirm") current.resolve(Boolean(result));
    else current.resolve(typeof result === "string" ? result : null);
  };

  const submit = () => {
    if (item.kind === "confirm") {
      close(true);
      return;
    }
    const opts = item.opts;
    const next = value.trim();
    const problem = opts.validate?.(next) ?? (next ? null : "请输入内容");
    if (problem) {
      setError(problem);
      return;
    }
    close(next);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close(null);
    }
    if (e.key === "Enter" && item.kind === "prompt") {
      e.preventDefault();
      submit();
    }
  };

  if (item.kind === "confirm") {
    const opts = item.opts;
    return (
      <div className="modal-mask confirm-mask"
        onMouseDown={(e) => e.target === e.currentTarget && close(false)}>
        <div className="modal confirm-dialog" role="alertdialog" aria-modal="true"
          aria-label={opts.title ?? "确认操作"} onKeyDown={onKeyDown}>
          <header className="modal-head">
            <div>
              <h2>{opts.title ?? "请确认"}</h2>
            </div>
          </header>
          <div className="modal-body">
            <p className="confirm-message">{opts.message}</p>
          </div>
          <footer className="confirm-actions">
            <button type="button" className="btn ghost" onClick={() => close(false)}>
              {opts.cancelText ?? "取消"}
            </button>
            <button type="button" className={opts.danger ? "btn danger" : "btn"} autoFocus
              onClick={() => close(true)}>
              {opts.confirmText ?? "确定"}
            </button>
          </footer>
        </div>
      </div>
    );
  }

  const opts = item.opts;
  return (
    <div className="modal-mask confirm-mask"
      onMouseDown={(e) => e.target === e.currentTarget && close(null)}>
      <div className="modal confirm-dialog" role="dialog" aria-modal="true"
        aria-label={opts.title ?? "输入"} onKeyDown={onKeyDown}>
        <header className="modal-head">
          <div><h2>{opts.title ?? "请输入"}</h2></div>
        </header>
        <div className="modal-body">
          {opts.message && <p className="confirm-message">{opts.message}</p>}
          <label className="prompt-field">
            {opts.label && <span>{opts.label}</span>}
            <input ref={inputRef} value={value} onChange={(e) => { setValue(e.target.value); setError(""); }}
              placeholder={opts.placeholder} maxLength={40} />
          </label>
          {error && <p className="error">{error}</p>}
        </div>
        <footer className="confirm-actions">
          <button type="button" className="btn ghost" onClick={() => close(null)}>取消</button>
          <button type="button" className="btn" onClick={submit}>
            {opts.confirmText ?? "确定"}
          </button>
        </footer>
      </div>
    </div>
  );
}
