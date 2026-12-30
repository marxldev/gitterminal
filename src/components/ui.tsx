import { create } from "zustand";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";

// ---------------------------------------------------------------- toasts

export interface Toast {
  id: number;
  kind: "info" | "success" | "error";
  title: string;
  detail?: string;
}

interface ToastState {
  toasts: Toast[];
  push: (t: Omit<Toast, "id">) => void;
  dismiss: (id: number) => void;
}

let toastId = 0;
export const useToasts = create<ToastState>((set) => ({
  toasts: [],
  push: (t) => {
    const id = ++toastId;
    set((s) => ({ toasts: [...s.toasts.slice(-4), { ...t, id }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })), t.kind === "error" ? 9000 : 3500);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })),
}));

export const toast = {
  info: (title: string, detail?: string) => useToasts.getState().push({ kind: "info", title, detail }),
  success: (title: string, detail?: string) => useToasts.getState().push({ kind: "success", title, detail }),
  error: (title: string, detail?: string) => useToasts.getState().push({ kind: "error", title, detail }),
};

export function Toasts() {
  const { toasts, dismiss } = useToasts();
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          <div className="toast-body">
            <div className="toast-title">{t.title}</div>
            {t.detail && <pre className="toast-detail">{t.detail}</pre>}
          </div>
          <button className="icon-btn" onClick={() => dismiss(t.id)} aria-label="Dismiss">
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- dialogs (confirm / prompt)

type DialogReq =
  | {
      type: "confirm";
      title: string;
      message?: ReactNode;
      confirmLabel?: string;
      danger?: boolean;
      resolve: (v: boolean) => void;
    }
  | {
      type: "prompt";
      title: string;
      message?: ReactNode;
      placeholder?: string;
      initial?: string;
      confirmLabel?: string;
      checkbox?: string;
      allowEmpty?: boolean;
      resolve: (v: { value: string; checked: boolean } | null) => void;
    };

const useDialogStore = create<{ req: DialogReq | null; set: (r: DialogReq | null) => void }>((set) => ({
  req: null,
  set: (req) => set({ req }),
}));

export function confirmDialog(opts: {
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => useDialogStore.getState().set({ type: "confirm", ...opts, resolve }));
}

export function promptDialog(opts: {
  title: string;
  message?: ReactNode;
  placeholder?: string;
  initial?: string;
  confirmLabel?: string;
  checkbox?: string;
  allowEmpty?: boolean;
}): Promise<{ value: string; checked: boolean } | null> {
  return new Promise((resolve) => useDialogStore.getState().set({ type: "prompt", ...opts, resolve }));
}

export function DialogHost() {
  const { req, set } = useDialogStore();
  const [value, setValue] = useState("");
  const [checked, setChecked] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (req?.type === "prompt") {
      setValue(req.initial ?? "");
      setChecked(false);
      setTimeout(() => inputRef.current?.select(), 0);
    }
  }, [req]);

  if (!req) return null;
  const close = (ok: boolean) => {
    if (req.type === "confirm") req.resolve(ok);
    else req.resolve(ok ? { value, checked } : null);
    set(null);
  };
  return (
    <Modal onClose={() => close(false)} width={420}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (req.type === "prompt" && !value.trim() && !req.allowEmpty) return;
          close(true);
        }}
      >
        <div className="modal-title">{req.title}</div>
        {req.message && <div className="modal-message">{req.message}</div>}
        {req.type === "prompt" && (
          <>
            <input
              ref={inputRef}
              className="input"
              autoFocus
              value={value}
              placeholder={req.placeholder}
              onChange={(e) => setValue(e.target.value)}
            />
            {req.checkbox && (
              <label className="check">
                <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
                {req.checkbox}
              </label>
            )}
          </>
        )}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={() => close(false)}>
            Cancel
          </button>
          <button
            type="submit"
            autoFocus={req.type === "confirm"}
            className={`btn ${req.type === "confirm" && req.danger ? "btn-danger" : "btn-primary"}`}
          >
            {req.confirmLabel ?? (req.type === "confirm" ? "Confirm" : "OK")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- modal

export function Modal({
  children,
  onClose,
  width = 520,
  className = "",
}: {
  children: ReactNode;
  onClose: () => void;
  width?: number;
  className?: string;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${className}`} style={{ width }}>
        {children}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- context menu

export interface MenuItem {
  label?: string;
  icon?: ReactNode;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  onClick?: () => void;
}

const useMenuStore = create<{
  menu: { x: number; y: number; items: MenuItem[] } | null;
  set: (m: { x: number; y: number; items: MenuItem[] } | null) => void;
}>((set) => ({ menu: null, set: (menu) => set({ menu }) }));

export function openMenu(e: { clientX: number; clientY: number; preventDefault: () => void }, items: MenuItem[]) {
  e.preventDefault();
  useMenuStore.getState().set({ x: e.clientX, y: e.clientY, items });
}

export function ContextMenuHost() {
  const { menu, set } = useMenuStore();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });

  useEffect(() => {
    if (!menu) return;
    const el = ref.current;
    const w = el?.offsetWidth ?? 200;
    const h = el?.offsetHeight ?? 200;
    setPos({
      x: Math.min(menu.x, window.innerWidth - w - 6),
      y: Math.min(menu.y, window.innerHeight - h - 6),
    });
    const close = () => set(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu, set]);

  if (!menu) return null;
  return (
    <div
      ref={ref}
      className="context-menu"
      style={{ left: pos.x, top: pos.y }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {menu.items.map((it, i) =>
        it.separator ? (
          <div key={i} className="menu-sep" />
        ) : (
          <button
            key={i}
            className={`menu-item ${it.danger ? "danger" : ""}`}
            disabled={it.disabled}
            onClick={() => {
              set(null);
              it.onClick?.();
            }}
          >
            <span className="menu-icon">{it.icon}</span>
            <span className="menu-label">{it.label}</span>
            {it.hint && <span className="menu-hint">{it.hint}</span>}
          </button>
        ),
      )}
    </div>
  );
}

// ---------------------------------------------------------------- misc

export function Resizer({ onDrag, side = "right" }: { onDrag: (dx: number) => void; side?: "left" | "right" }) {
  return (
    <div
      className={`resizer resizer-${side}`}
      onMouseDown={(e) => {
        e.preventDefault();
        let last = e.clientX;
        const move = (ev: MouseEvent) => {
          onDrag(ev.clientX - last);
          last = ev.clientX;
        };
        const up = () => {
          window.removeEventListener("mousemove", move);
          window.removeEventListener("mouseup", up);
          document.body.classList.remove("resizing");
        };
        document.body.classList.add("resizing");
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
      }}
    />
  );
}

export function Spinner({ size = 12 }: { size?: number }) {
  return <span className="spinner" style={{ width: size, height: size }} />;
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon">{icon}</div>}
      <div className="empty-title">{title}</div>
      {children && <div className="empty-body">{children}</div>}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}
