import * as DialogPrimitive from '@radix-ui/react-dialog';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { X } from 'lucide-react';
import { BRAND_HEX } from '../lib/format.js';

// ---------- Dialog ----------
export function Sheet({ onClose, maxWidth = 1000, children }) {
  return (
    <DialogPrimitive.Root open onOpenChange={(o) => !o && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-ink/40 animate-fade-in" />
        <DialogPrimitive.Content
          className="fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[calc(100vw-1.25rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto scroll-thin border border-rule bg-paper shadow-2xl outline-none animate-dialog-in"
          style={{ maxWidth }}
          aria-describedby={undefined}
        >
          {children}
          <DialogPrimitive.Close
            className="absolute right-4 top-4 p-1 text-ink-faint transition-colors hover:text-ink focus:outline-none focus-visible:ring-1 focus-visible:ring-brand"
            aria-label="Close"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
export const SheetTitle = DialogPrimitive.Title;
export const SheetDescription = DialogPrimitive.Description;

// ---------- Tooltip with a pillar's rationale ----------
export function PillarTip({ pillar, side = 'top', children }) {
  return (
    <TooltipPrimitive.Root delayDuration={140}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          align="start"
          sideOffset={8}
          collisionPadding={12}
          className="z-50 max-w-[290px] border border-rule bg-paper p-3.5 text-ink shadow-lg animate-tip-in"
        >
          <p className="text-[9px] uppercase tracking-[0.16em] text-ink-faint">
            {pillar.index} · {pillar.weight}% of the index
          </p>
          <p className="mt-1.5 text-[12px] text-ink">{pillar.name}</p>
          <p className="mt-2 text-[11.5px] leading-[1.65] text-ink-soft">{pillar.justification}</p>
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

// ---------- The 0–100 rule with band ticks ----------
export function ScoreRule({ score }) {
  const v = score == null ? 0 : Math.max(0, Math.min(100, score));
  return (
    <div className="mt-5">
      <div className="relative h-[3px] w-full bg-rule">
        <div className="absolute inset-y-0 left-0 bg-brand transition-[width] duration-700" style={{ width: `${v}%` }} />
        <span className="absolute top-1/2 h-2.5 w-[3px] -translate-y-1/2 bg-ink transition-[left] duration-700" style={{ left: `calc(${v}% - 1.5px)` }} />
        {[50, 60, 70, 80].map((t) => (
          <span key={t} className="absolute -top-[3px] h-[9px] w-px bg-ink/20" style={{ left: `${t}%` }} />
        ))}
      </div>
      <div className="mt-2 flex justify-between text-[9px] uppercase tracking-[0.16em] text-ink-faint">
        <span>0 · Poor</span>
        <span>Fair</span>
        <span>Excellent · 100</span>
      </div>
    </div>
  );
}

// ---------- Sparkline ----------
export function Sparkline({ values, width = 200, height = 28 }) {
  const v = (values ?? []).filter((x) => typeof x === 'number' && !Number.isNaN(x));
  if (v.length < 2) {
    return (
      <span className="flex items-center" style={{ width, height }}>
        <span className="h-px w-full bg-rule" />
      </span>
    );
  }
  const lo = Math.min(...v);
  const span = Math.max(...v) - lo || 1;
  const step = width / (v.length - 1);
  const y = (x) => (height - ((x - lo) / span) * height).toFixed(1);
  const d = v.map((x, i) => `${i === 0 ? 'M' : 'L'}${(i * step).toFixed(1)},${y(x)}`).join(' ');
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} fill="none" aria-hidden="true" className="overflow-visible">
      <path d={d} stroke={BRAND_HEX} strokeWidth="1.4" strokeLinejoin="round" />
      <circle cx={width.toFixed(1)} cy={y(v[v.length - 1])} r="2.2" fill={BRAND_HEX} />
    </svg>
  );
}
