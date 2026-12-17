import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HelpCircle } from 'lucide-react';

export type SelectionEdgeOption = 'auto' | 'exact' | 'blend';

/** One-line description shown under the edge control for the chosen option. */
export const SELECTION_EDGE_SUMMARY: Record<SelectionEdgeOption, string> = {
  auto: 'Chooses for you: a clean cut for Background, a soft finish for every other tool.',
  exact: 'Changes stay strictly inside your selection, with a crisp edge.',
  blend: 'New things may spill a little past your selection so they look whole.',
};

const DETAILS: Array<{ option: SelectionEdgeOption; title: string; body: string; useFor: string; avoid: string }> = [
  {
    option: 'auto',
    title: 'Auto (recommended)',
    body: 'Uses Exact for Background, where a sharp cut-out line matters, and Blend for every other tool.',
    useFor: 'Most edits. Start here and only switch if the result looks wrong.',
    avoid: 'Nothing in particular; switch only when you see one of the problems below.',
  },
  {
    option: 'exact',
    title: 'Exact',
    body: 'Only pixels inside your selection can change. Everything outside stays identical to the original, and the edit stops right at the outline.',
    useFor: 'Precise shapes: a window pane, a sign, a tile panel, text, a facade bay, or a background swap behind a cut-out.',
    avoid: 'Adding or swapping an object when your selection is tight or rough: anything that crosses the outline gets cut off, and a seam can show.',
  },
  {
    option: 'blend',
    title: 'Blend',
    body: 'The model may paint a small margin past your selection to finish what it adds, then fades back into the original. Outside that margin nothing changes.',
    useFor: 'Adding or replacing objects (furniture, people, plants, a fly on a banana), changing materials on curved or soft surfaces, and any rough selection.',
    avoid: 'Edits right next to something that must not change by even a pixel: use Exact and select a little wider instead.',
  },
];

/**
 * A small "?" after the edge description. Hover or click shows when to use
 * each option; Escape or a click elsewhere closes it.
 */
export const SelectionEdgeHelp: React.FC<{ options?: SelectionEdgeOption[] }> = ({ options = ['auto', 'exact', 'blend'] }) => {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const wrapperRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | null>(null);
  const panelId = useId();
  const PANEL_WIDTH = 288;

  // Hovering moves between the "?" and the panel; a short delay keeps it open.
  const show = () => {
    if (closeTimer.current) window.clearTimeout(closeTimer.current);
    setOpen(true);
  };
  const hideSoon = () => {
    if (pinned) return;
    if (closeTimer.current) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(false), 150);
  };
  useEffect(() => () => { if (closeTimer.current) window.clearTimeout(closeTimer.current); }, []);

  // The side panel scrolls and clips, so the help is drawn on the page and
  // placed beside the button, kept inside the window.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = wrapperRef.current?.getBoundingClientRect();
      if (!anchor) return;
      const height = panelRef.current?.offsetHeight ?? 360;
      const left = Math.max(8, Math.min(anchor.right - PANEL_WIDTH, window.innerWidth - PANEL_WIDTH - 8));
      const below = anchor.bottom + 6;
      const top = below + height > window.innerHeight - 8 ? Math.max(8, anchor.top - height - 6) : below;
      setPosition({ top, left });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); setPinned(false); }
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!wrapperRef.current?.contains(target) && !panelRef.current?.contains(target)) { setOpen(false); setPinned(false); }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  return (
    <span
      ref={wrapperRef}
      className="relative inline-flex align-middle"
      onMouseEnter={show}
      onMouseLeave={hideSoon}
    >
      <button
        type="button"
        aria-label="When to use each edge option"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => { const next = !pinned; setPinned(next); setOpen(next); }}
        onFocus={show}
        onBlur={hideSoon}
        className="ml-1 inline-flex h-4 w-4 items-center justify-center rounded-full text-foreground-muted hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
      >
        <HelpCircle size={12} />
      </button>
      {open && createPortal(
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label="Selection edge options"
          onMouseEnter={show}
          onMouseLeave={hideSoon}
          style={{ position: 'fixed', top: position?.top ?? -9999, left: position?.left ?? -9999, width: PANEL_WIDTH }}
          className="z-[200] space-y-3 rounded-lg border border-border bg-surface-elevated p-3 text-left shadow-xl"
        >
          {DETAILS.filter((detail) => options.includes(detail.option)).map((detail) => (
            <div key={detail.option} className="space-y-1">
              <p className="text-[11px] font-semibold text-foreground">{detail.title}</p>
              <p className="text-[10px] leading-relaxed text-foreground-secondary">{detail.body}</p>
              <p className="text-[10px] leading-relaxed text-foreground-muted"><span className="font-medium text-foreground">Use for:</span> {detail.useFor}</p>
              <p className="text-[10px] leading-relaxed text-foreground-muted"><span className="font-medium text-foreground">Avoid when:</span> {detail.avoid}</p>
            </div>
          ))}
          <p className="border-t border-border pt-2 text-[10px] leading-relaxed text-foreground-muted">
            Tip: if something you added looks cut off at the outline, switch to Blend or select a little wider.
          </p>
        </div>,
        document.body
      )}
    </span>
  );
};
