import { useEffect, useRef, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useStore, type Tab } from "./store";

/** Segmented control */
export function Seg<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
}) {
  return (
    <span className="seg" aria-label={label} role="group">
      {options.map(([v, l]) => (
        <button key={v} aria-pressed={v === value} onClick={() => onChange(v)}>
          {l}
        </button>
      ))}
    </span>
  );
}

/** CSS custom property helper: style={vars({ "--c": "red" })} */
export const vars = (v: Record<string, string | number>) => v as CSSProperties;

export function Tag({ c, children }: { c: string; children: ReactNode }) {
  return (
    <span className="tag" style={vars({ "--c": c })}>
      {children}
    </span>
  );
}

/** In-app link to a tab or a marker */
export function Go({ tab, sel, className, style, children }: { tab: Tab; sel?: string; className?: string; style?: CSSProperties; children: ReactNode }) {
  const { go } = useStore();
  const href = tab === "triage" ? "/" : tab === "bloodwork" && sel ? `/bloodwork/${sel}` : "/" + tab;
  return (
    <a
      href={href}
      className={className}
      style={style}
      onClick={(e) => {
        e.preventDefault();
        go(tab, sel);
        scrollTo(0, 0);
      }}
    >
      {children}
    </a>
  );
}

/** Close a popover on Escape, a click outside it, or when focus moves out of it. Escape puts focus back on the button. */
export function useDismiss(open: boolean, wrap: RefObject<HTMLElement>, btn: RefObject<HTMLElement>, close: () => void) {
  const cb = useRef(close);
  cb.current = close;
  useEffect(() => {
    if (!open) return;
    const click = (e: Event) => {
      if (!e.composedPath().includes(wrap.current as EventTarget)) cb.current();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      cb.current();
      btn.current?.focus();
    };
    document.addEventListener("click", click);
    document.addEventListener("focusin", click);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("click", click);
      document.removeEventListener("focusin", click);
      document.removeEventListener("keydown", key);
    };
  }, [open, wrap, btn]);
}

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = matchMedia(query);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    () => matchMedia(query).matches,
  );
}

/** scrollIntoView that doesn't animate for people who asked for less motion */
export function reveal(id: string, block: ScrollLogicalPosition = "nearest") {
  const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  document.getElementById(id)?.scrollIntoView({ behavior, block });
}

/** Empty state: an unloaded bar, what's missing, and the way to fill it */
export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="panel emptybox">
      <svg viewBox="0 0 120 56" width="120" height="56" aria-hidden="true">
        <rect x="2" y="26" width="116" height="4" rx="2" fill="currentColor" />
        <rect x="33" y="20" width="4" height="16" rx="1.5" fill="currentColor" />
        <rect x="83" y="20" width="4" height="16" rx="1.5" fill="currentColor" />
        <g fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 3">
          <rect x="20" y="4" width="10" height="48" rx="3" />
          <rect x="90" y="4" width="10" height="48" rx="3" />
          <rect x="9" y="12" width="8" height="32" rx="3" />
          <rect x="103" y="12" width="8" height="32" rx="3" />
        </g>
      </svg>
      <div>
        <h2>{title}</h2>
        {children && <p>{children}</p>}
        {action && <div className="btnrow">{action}</div>}
      </div>
    </div>
  );
}

export const uniq = <T,>(a: T[]) => [...new Set(a)];
