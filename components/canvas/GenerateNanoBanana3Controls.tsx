import React from 'react';
import { Globe } from 'lucide-react';
import { useAppStore } from '../../store';
import type { WorkflowSettings } from '../../types';

const SHAPES: Array<{ value: WorkflowSettings['generateAspectRatio']; label: string }> = [
  { value: 'default', label: 'Default shape' },
  { value: '4:1', label: 'Panorama 4:1' },
  { value: '8:1', label: 'Panorama 8:1' },
  { value: '1:4', label: 'Tall strip 1:4' },
  { value: '1:8', label: 'Tall strip 1:8' },
];

/** Generate options only Nano Banana 3 supports: extreme shapes and Search grounding. */
export const GenerateNanoBanana3Controls: React.FC = () => {
  const { state, dispatch } = useAppStore();
  if (state.mode !== 'generate-text' || state.imageGenerationModel !== 'nano-banana') return null;
  const wf = state.workflow;
  const update = (payload: Partial<WorkflowSettings>) => dispatch({ type: 'UPDATE_WORKFLOW', payload });

  return (
    <div className="relative z-10 flex flex-wrap items-center gap-2 px-3 pt-2 text-[11px]">
      <label className="sr-only" htmlFor="generate-shape">Image shape</label>
      <select
        id="generate-shape"
        value={wf.generateAspectRatio}
        disabled={state.isGenerating}
        onChange={(event) => update({ generateAspectRatio: event.target.value as WorkflowSettings['generateAspectRatio'] })}
        className="h-7 rounded-lg border border-border-subtle bg-surface-sunken/70 px-2 text-foreground disabled:opacity-50"
      >
        {SHAPES.map((shape) => <option key={shape.value} value={shape.value}>{shape.label}</option>)}
      </select>
      <button
        type="button"
        aria-pressed={wf.generateSearchGrounding}
        disabled={state.isGenerating}
        onClick={() => update({ generateSearchGrounding: !wf.generateSearchGrounding })}
        title="Let Nano Banana 3 look things up on Google Search first, for real places, buildings, products or current events."
        className={`flex h-7 items-center gap-1.5 rounded-lg border px-2 transition-colors disabled:opacity-50 ${
          wf.generateSearchGrounding
            ? 'border-foreground bg-foreground text-background'
            : 'border-border-subtle bg-surface-sunken/70 text-foreground-muted hover:text-foreground'
        }`}
      >
        <Globe size={12} />
        Search the web
      </button>
    </div>
  );
};
