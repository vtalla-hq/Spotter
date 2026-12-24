import { useRef, useState } from "react";
import { useStore, type Tab } from "./store";
import { Seg, useDismiss } from "./bits";
import { useAccount } from "./account";
import { useOpenDialog } from "../App";

const NAV: [Tab, string][] = [
  ["triage", "Triage"],
  ["health", "Health"],
  ["bloodwork", "Bloodwork"],
  ["progress", "Progress"],
  ["ask", "Ask"],
  ["sources", "Sources"],
];

/**
 * One row on desktop. On smaller screens the five main tabs always fit, ER
 * signs stays one tap away, and sex, units, theme and account move into a
 * menu whose button shows the current setting.
 */
export function Header() {
  const { s, set, route, go } = useStore();
  const A = useAccount();
  const openDialog = useOpenDialog();
  const [menu, setMenu] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useDismiss(menu, wrap, btn, () => setMenu(false));
  const [dark, setDark] = useState(() => document.documentElement.getAttribute("data-theme") === "dark");
  const toggleTheme = () => {
    const cur = dark ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", cur);
    document.querySelector<HTMLMetaElement>("meta[name=theme-color]")!.content = dark ? "#f6f6f3" : "#0d0e0c";
    setDark(!dark);
    try {
      localStorage.setItem("spotter-theme", cur);
    } catch {
      /* ignore */
    }
  };
  const link = (t: Tab, l: string, cls?: string) => (
    <a
      key={t}
      href={t === "triage" ? "/" : "/" + t}
      className={cls}
      aria-current={route.tab === t ? "page" : undefined}
      onClick={(e) => {
        e.preventDefault();
        setMenu(false);
        go(t);
        scrollTo(0, 0);
      }}
    >
      {l}
    </a>
  );
  const themeLabel = dark ? "Light mode" : "Dark mode";
  return (
    <header>
      <div className="bar">
        <a
          className="brand"
          href="/"
          aria-label="Spotter, bloodwork for lifters"
          onClick={(e) => {
            e.preventDefault();
            go("triage");
            scrollTo(0, 0);
          }}
        >
          <i aria-hidden="true" />
          <b>Spotter</b>
        </a>
        <nav aria-label="Sections">{NAV.map(([t, l]) => link(t, l, t === "sources" ? "wide" : undefined))}</nav>
        {link("er", "ER signs", "er")}
        <div className="setwrap" ref={wrap}>
          <button ref={btn} className="setbtn" aria-expanded={menu} aria-controls="settings" onClick={() => setMenu(!menu)}>
            <span className="vh">Settings: </span>
            {A.status === "error" ? "Not saved" : `${s.sex === "m" ? "Male" : "Female"} · ${s.units.toUpperCase()}`}
            <Chevron />
          </button>
          <div id="settings" className={"toggles" + (menu ? " open" : "")}>
            <div className="setrow">
              <span className="setlbl">Sex</span>
              <Seg label="Sex" value={s.sex} options={[["m", "Male"], ["f", "Female"]]} onChange={(sex) => set((x) => ({ ...x, sex }))} />
            </div>
            <div className="setrow">
              <span className="setlbl">Units</span>
              <Seg label="Units" value={s.units} options={[["si", "SI"], ["us", "US"]]} onChange={(units) => set((x) => ({ ...x, units }))} />
            </div>
            <button className="themebtn" aria-label={dark ? "Switch to light mode" : "Switch to dark mode"} title={themeLabel} onClick={toggleTheme}>
              <span className="setlbl">{themeLabel}</span>
              <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
                {dark ? (
                  <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                    <circle cx="10" cy="10" r="3.6" />
                    <path d="M10 1.8v1.8M10 16.4v1.8M1.8 10h1.8M16.4 10h1.8M4.2 4.2l1.3 1.3M14.5 14.5l1.3 1.3M4.2 15.8l1.3-1.3M14.5 5.5l1.3-1.3" />
                  </g>
                ) : (
                  <path d="M16.6 12.4A7.2 7.2 0 0 1 7.6 3.4a7.2 7.2 0 1 0 9 9Z" fill="currentColor" />
                )}
              </svg>
            </button>
            <button
              className={"acct" + (A.account ? " in" : "")}
              onClick={() => {
                setMenu(false);
                openDialog("account");
              }}
              title={A.account?.email}
            >
              {A.account ? (
                <>
                  <i aria-hidden="true">{A.account.email.slice(0, 1).toUpperCase()}</i>
                  <span>{A.status === "syncing" ? "Saving…" : A.status === "error" ? "Not saved" : "Account"}</span>
                </>
              ) : (
                "Sign in"
              )}
            </button>
            {link("sources", "Sources", "setlink")}
            <button
              className="setlink"
              onClick={() => {
                setMenu(false);
                openDialog("feedback");
              }}
            >
              Feedback
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}

const Chevron = () => (
  <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
    <path d="M2 4.2 6 8.2l4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
