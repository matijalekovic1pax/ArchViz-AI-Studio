import React from 'react';
import { SquareStack } from 'lucide-react';
import { useAppStore } from '../../../store';
import type { LayerExtractionSettings } from '../../../types';

/**
 * Sends the current canvas image to Layers & Cutout (Nano Banana 3), preset to
 * a layered SVG or stacked layers, so a finished diagram can become editable.
 */
export const LayersShortcut = () => {
  const { state, dispatch } = useAppStore();
  if (!state.uploadedImage) return null;

  const open = (operation: LayerExtractionSettings['operation']) => {
    dispatch({
      type: 'UPDATE_WORKFLOW',
      payload: { layers: { ...state.workflow.layers, operation } },
    });
    dispatch({ type: 'SET_MODE', payload: 'layers' });
  };

  return (
    <div className="space-y-2 rounded-lg border border-border bg-surface-sunken/50 p-3">
      <div className="flex items-center gap-2 text-xs font-medium text-foreground">
        <SquareStack size={14} />
        Make it editable
      </div>
      <p className="text-[10px] leading-relaxed text-foreground-muted">
        Open the canvas image in Layers &amp; Cutout to turn it into a layered SVG or separate layers with Nano Banana 3.
      </p>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => open('svg')}
          className="rounded-md border border-border bg-surface-elevated px-2 py-1.5 text-[11px] font-medium text-foreground transition-colors hover:border-foreground-muted"
        >
          Layered SVG
        </button>
        <button
          type="button"
          onClick={() => open('layers')}
          className="rounded-md border border-border bg-surface-elevated px-2 py-1.5 text-[11px] font-medium text-foreground transition-colors hover:border-foreground-muted"
        >
          Split into layers
        </button>
      </div>
    </div>
  );
};
