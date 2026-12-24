import { useEffect, useMemo, useRef, useState } from "react";
import { shortName } from "../../engine/ctx";
import { BYC, CLS } from "../../engine/data/compounds";
import { SILHOUETTE, SPOT, SYS } from "../../engine/data/health";
import { compSys, strain } from "../../engine/health";
import { vars } from "../bits";
import { useWidth } from "../charts";
import { useStore } from "../store";

const H = 520;
const CX = 280;
/** the silhouette's shapes without their wrapper, so they can also be used as a clip */
const SHAPES = SILHOUETTE.replace(/^<g[^>]*>|<\/g>$/g, "");
const SHIFT = "translate(80,0)";

/**
 * Organs on a body, sized and coloured by strain. Loading a stack lowers a
 * barbell through the body once, and each system lights up as it passes.
 */
export function BodyMap({ onSpot }: { onSpot: (id: string) => void }) {
  const { s, ctx, T } = useStore();
  const [hover, setHover] = useState<string | null>(null);
  const [pin, setPin] = useState<string | null>(null);
  const [box, width] = useWidth<HTMLDivElement>();
  const L = useMemo(() => strain(ctx, T), [ctx, T]);
  const LV = Object.fromEntries(L.map((x) => [x.id, x]));
  const comps = s.stack.map((id) => BYC[id]).filter(Boolean);
  const hi = [hover, pin].find((id) => id && s.stack.includes(id)) ?? null;
  const lit = hi ? compSys(BYC[hi]) : null;
  const loaded = comps.length > 0 || L.some((x) => x.tot > 0);

  // play the load-in when the stack changes, not on every visit to the tab
  const stackKey = s.stack.join();
  const prev = useRef(stackKey);
  const [run, setRun] = useState(0);
  useEffect(() => {
    if (prev.current === stackKey) return;
    prev.current = stackKey;
    if (stackKey) setRun((n) => n + 1);
  }, [stackKey]);

  // on a phone, crop to the body and scale the text up so labels stay readable
  const narrow = width > 0 && width < 480;
  const W = narrow ? 436 : 560;
  const f = width ? Math.max(1, W / width) : 1;
  const step = Math.max(40, 38 * f);
  const edge = narrow ? 116 : 168;
  const bar = narrow ? 112 : 128; // half the barbell, kept clear of the labels

  // labels: push apart on each side so they don't overlap
  const labels = useMemo(() => {
    const lab: Record<"L" | "R", { id: string; sn: string; n: string; x: number; y: number; ly: number }[]> = { L: [], R: [] };
    SYS.forEach((sy) => {
      const [x, y, side] = SPOT[sy.id];
      lab[side].push({ id: sy.id, sn: sy.sn, n: sy.n, x, y, ly: y });
    });
    (["L", "R"] as const).forEach((k) => {
      const a = lab[k].sort((p, q) => p.y - q.y);
      for (let i = 1; i < a.length; i++) if (a[i].ly - a[i - 1].ly < step) a[i].ly = a[i - 1].ly + step;
      const over = a.length ? a[a.length - 1].ly - (H - 24) : 0;
      if (over > 0) a.forEach((o) => (o.ly -= over));
    });
    return [...lab.L, ...lab.R];
  }, [step]);

  const top = L[0]?.tot ?? 0;
  const tops = L.filter((x) => x.tot === top);
  const names = Object.fromEntries(SYS.map((x) => [x.id, x.sn]));

  return (
    <div className="bodycard" id="loadmap">
      <div className="bhead">
        <span className="t">Load map · where your stack hits</span>
        <p className="bsum">
          {top > 0 ? (
            <>
              Highest strain: {tops.map((x) => x.sn).join(", ")}{" "}
              <b style={vars({ "--c": tops[0].lv.c })}>
                {top} {tops[0].lv.n.toLowerCase()}
              </b>
            </>
          ) : comps.length || loaded ? (
            "Nothing flagged"
          ) : (
            "Nothing loaded yet"
          )}
        </p>
      </div>
      {comps.length > 0 ? (
        <div className="hchips">
          {comps.map((c) => (
            <button
              key={c.id}
              className={hi === c.id ? "on" : undefined}
              aria-pressed={pin === c.id}
              style={vars({ "--c": CLS[c.cls].c })}
              onPointerEnter={(e) => e.pointerType === "mouse" && setHover(c.id)}
              onPointerLeave={() => setHover(null)}
              onFocus={(e) => e.currentTarget.matches(":focus-visible") && setHover(c.id)}
              onBlur={() => setHover(null)}
              onClick={() => setPin(pin === c.id ? null : c.id)}
            >
              {shortName(c)}
            </button>
          ))}
          <span className="hint" aria-live="polite">
            {hi && lit
              ? lit.size
                ? `${shortName(BYC[hi])} acts on ${[...lit].map((id) => names[id]).join(", ")}`
                : `${shortName(BYC[hi])}: nothing listed on this map`
              : "Pick one to see where it hits"}
          </span>
        </div>
      ) : (
        !loaded && <p className="hchips hint">Load a stack to light it up.</p>
      )}
      <div id="map" ref={box} className={[lit ? "dim" : "", loaded ? "loaded" : ""].filter(Boolean).join(" ") || undefined}>
        <svg viewBox={`${CX - W / 2} 0 ${W} ${H}`} role="group" aria-label="Body map showing strain on each organ system" style={vars({ "--f": f })}>
          <defs>
            <clipPath id="bodyclip" transform={SHIFT} dangerouslySetInnerHTML={{ __html: SHAPES }} />
            {SYS.map((sy) => (
              <radialGradient key={sy.id} id={"heat-" + sy.id}>
                <stop offset="0" stopColor={LV[sy.id].lv.c} stopOpacity=".62" />
                <stop offset=".45" stopColor={LV[sy.id].lv.c} stopOpacity=".26" />
                <stop offset="1" stopColor={LV[sy.id].lv.c} stopOpacity="0" />
              </radialGradient>
            ))}
          </defs>
          <g className="sil edge" transform={SHIFT} dangerouslySetInnerHTML={{ __html: SHAPES }} />
          <g className="sil" transform={SHIFT} dangerouslySetInnerHTML={{ __html: SHAPES }} />
          <g clipPath="url(#bodyclip)">
            {labels.map((o) => {
              const t = Math.min(LV[o.id].tot, 100);
              return (
                <circle
                  key={o.id}
                  className={"heat" + (lit && !lit.has(o.id) ? " off" : "")}
                  cx={o.x}
                  cy={o.y}
                  r={34 + t * 0.75}
                  fill={`url(#heat-${o.id})`}
                  style={vars({ "--o": t ? Math.min(1, 0.35 + t / 90).toFixed(2) : 0, "--d": o.y / H })}
                />
              );
            })}
          </g>
          {labels.map((o) => {
            const x = LV[o.id];
            const on = x.tot > 0;
            const c = x.lv.c;
            const r = (on ? 6 : 4.5) + Math.min(x.tot, 100) * 0.13;
            const left = SPOT[o.id][2] === "L";
            const lx = left ? CX - edge : CX + edge;
            const dir = left ? 1 : -1;
            const ta = left ? "end" : "start";
            const cls = ["spot", on ? "live" : "", lit?.has(o.id) ? "on" : ""].filter(Boolean).join(" ");
            return (
              <g
                key={o.id}
                className={cls}
                tabIndex={0}
                role="button"
                aria-label={`${o.n}, strain ${x.tot}${on ? ", " + x.lv.n.toLowerCase() : ""}`}
                style={vars({ "--c": c, "--d": o.y / H })}
                onClick={() => onSpot(o.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSpot(o.id);
                  }
                }}
              >
                <rect className="hit" x={left ? CX - W / 2 : lx - 4} y={o.ly - step / 2} width={W / 2 - edge + 4} height={step} rx={4} />
                <path className="lead" d={`M${o.x},${o.y} L${lx + dir * 16},${o.ly} L${lx + dir * 5},${o.ly}`} />
                {on && run > 0 && <circle key={"p" + run} className="ping" cx={o.x} cy={o.y} r={r} />}
                <circle className="core" cx={o.x} cy={o.y} r={r} style={{ r }} />
                <text className="lbl" x={lx} y={o.ly - 2 * f} textAnchor={ta}>
                  {o.sn}
                </text>
                <text className="lsub" x={lx} y={o.ly + 13 * f} textAnchor={ta}>
                  {on ? (
                    <>
                      <tspan className="sc">{x.tot}</tspan> {x.lv.n.toLowerCase()}
                    </>
                  ) : (
                    "no load"
                  )}
                </text>
              </g>
            );
          })}
          {run > 0 && (
            <g key={run} className="loadbar" aria-hidden="true">
              <rect x={CX - bar} y={-2} width={bar * 2} height={4} rx={2} />
              <rect x={CX - bar + 16} y={-19} width={9} height={38} rx={3} />
              <rect x={CX - bar + 29} y={-13} width={7} height={26} rx={3} />
              <rect x={CX + bar - 25} y={-19} width={9} height={38} rx={3} />
              <rect x={CX + bar - 36} y={-13} width={7} height={26} rx={3} />
            </g>
          )}
        </svg>
      </div>
    </div>
  );
}
