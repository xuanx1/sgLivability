const LINK = 'text-[10px] uppercase tracking-[0.16em] text-ink-faint transition-colors hover:text-ink';
const MODES = [
  { id: 'city', label: 'City' },
  { id: 'areas', label: 'By area' },
];

export default function Header({ mode, onModeChange, onOpenRecord, onOpenMethodology }) {
  return (
    <header className="shrink-0 border-b border-rule">
      <div className="mx-auto flex h-14 max-w-[1400px] items-center justify-between gap-3 px-4 sm:px-5 lg:px-10">
        <div className="flex shrink-0 items-baseline gap-2.5">
          <span className="display text-[17px] tracking-[-0.03em]">Livability</span>
          <span className="eyebrow hidden sm:inline">Singapore</span>
        </div>
        <nav className="flex min-w-0 items-center gap-3 sm:gap-4 lg:gap-7">
          <span className="hidden items-center gap-1.5 sm:flex">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand" />
            <span className="eyebrow">Live</span>
          </span>
          <div className="flex items-center gap-0.5 border border-rule p-0.5">
            {MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => onModeChange(m.id)}
                aria-pressed={mode === m.id}
                className={`px-2 py-[3px] text-[9px] uppercase tracking-[0.14em] transition-colors ${mode === m.id ? 'bg-ink text-paper' : 'text-ink-faint hover:text-ink'}`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <button type="button" onClick={onOpenRecord} className={LINK}>
            <span className="hidden sm:inline">The Record</span><span className="sm:hidden">Record</span>
          </button>
          <button type="button" onClick={onOpenMethodology} className={LINK}>
            <span className="hidden sm:inline">Methodology</span><span className="sm:hidden">Method</span>
          </button>
        </nav>
      </div>
    </header>
  );
}
