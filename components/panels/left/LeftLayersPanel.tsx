import React, { useCallback } from 'react';
import { useAppStore } from '../../../store';
import { SectionHeader } from './SharedLeftComponents';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { Slider } from '../../ui/Slider';
import type { LayerExtractionSettings } from '../../../types';

const OPERATION_OPTIONS = [
  { value: 'layers', label: 'Layers' },
  { value: 'cutout', label: 'Cutouts' },
  { value: 'svg', label: 'SVG' },
];

const OPERATION_HELP: Record<LayerExtractionSettings['operation'], string> = {
  layers: 'Splits the image into full-canvas layers. Layer 0 is the background with everything removed and filled in; the others are transparent PNGs that stack back into the original.',
  cutout: 'Cuts out each named object as its own transparent PNG, at its exact position in the frame.',
  svg: 'Converts the image into a layered SVG plus a PNG preview. Works best for diagrams, plans and flat graphics.',
};

const textareaClassName = 'w-full bg-surface-elevated border border-border rounded text-xs p-2 resize-none leading-relaxed focus:outline-none focus:border-foreground-muted';

export const LeftLayersPanel = () => {
  const { state, dispatch } = useAppStore();
  const settings = state.workflow.layers;

  const update = useCallback(
    (payload: Partial<LayerExtractionSettings>) =>
      dispatch({ type: 'UPDATE_WORKFLOW', payload: { layers: { ...settings, ...payload } } }),
    [dispatch, settings]
  );

  return (
    <div className="space-y-6">
      <div>
        <SectionHeader title="Operation" />
        <SegmentedControl
          value={settings.operation}
          options={OPERATION_OPTIONS}
          onChange={(operation: LayerExtractionSettings['operation']) => update({ operation })}
          className="w-full"
        />
        <p className="mt-2 text-[10px] leading-relaxed text-foreground-muted">
          {OPERATION_HELP[settings.operation]}
        </p>
      </div>

      {settings.operation === 'layers' && (
        <div>
          <SectionHeader title="Layers" />
          <div className="mb-4 space-y-1.5">
            <Slider
              label="Number of layers"
              value={settings.layerCount}
              min={3}
              max={6}
              step={1}
              onChange={(layerCount) => update({ layerCount })}
            />
            <p className="text-[10px] text-foreground-muted">Includes the background layer.</p>
          </div>
          <label className="text-xs font-medium text-foreground mb-1.5 block">
            Foreground layer names <span className="text-foreground-muted font-normal">(optional)</span>
          </label>
          <textarea
            value={settings.layerNames}
            onChange={(event) => update({ layerNames: event.target.value })}
            placeholder={'Building\nTrees and planting\nPeople'}
            rows={4}
            className={textareaClassName}
          />
          <p className="mt-1 text-[10px] text-foreground-muted">
            One per line, front-most last. Leave empty to let the model choose.
          </p>
        </div>
      )}

      {settings.operation === 'cutout' && (
        <div>
          <SectionHeader title="Objects to cut out" />
          <textarea
            value={settings.objects}
            onChange={(event) => update({ objects: event.target.value })}
            placeholder={'Sofa\nFloor lamp\nPerson on the left'}
            rows={5}
            className={textareaClassName}
          />
          <p className="mt-1 text-[10px] text-foreground-muted">
            One object per line. Each becomes its own transparent PNG, in this order.
          </p>
        </div>
      )}

      <div>
        <SectionHeader title="Extra guidance" />
        <textarea
          value={settings.instructions}
          onChange={(event) => update({ instructions: event.target.value })}
          placeholder="e.g. keep the glass reflections with the facade layer"
          rows={3}
          className={textareaClassName}
        />
      </div>

      <p className="text-[10px] leading-relaxed text-foreground-muted">
        Runs on Nano Banana 3. Results appear in the right panel, ready to download.
      </p>
    </div>
  );
};
