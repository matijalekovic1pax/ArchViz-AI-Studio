import React, { useCallback } from 'react';
import { Download, ImagePlus } from 'lucide-react';
import { useAppStore } from '../../../store';
import { SectionDesc } from './SharedRightComponents';
import type { LayerExtractionResult } from '../../../types';

// Checkerboard so transparent pixels read as transparent, not white.
const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundColor: '#ffffff',
  backgroundImage:
    'linear-gradient(45deg, #e5e5e5 25%, transparent 25%), linear-gradient(-45deg, #e5e5e5 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e5e5e5 75%), linear-gradient(-45deg, transparent 75%, #e5e5e5 75%)',
  backgroundSize: '12px 12px',
  backgroundPosition: '0 0, 0 6px, 6px -6px, -6px 0',
};

const extensionFor = (mimeType: string): string => {
  if (mimeType === 'image/svg+xml') return 'svg';
  if (mimeType === 'image/jpeg') return 'jpg';
  if (mimeType === 'image/webp') return 'webp';
  return 'png';
};

const fileNameFor = (result: LayerExtractionResult, index: number): string => {
  const slug = result.label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'layer';
  return `${String(index).padStart(2, '0')}-${slug}.${extensionFor(result.mimeType)}`;
};

const downloadResult = (result: LayerExtractionResult, index: number) => {
  const link = document.createElement('a');
  link.href = result.dataUrl;
  link.download = fileNameFor(result, index);
  document.body.appendChild(link);
  link.click();
  link.remove();
};

export const LayersPanel = () => {
  const { state, dispatch } = useAppStore();
  const { results, resultsSource, operation } = state.workflow.layers;
  const isStale = Boolean(resultsSource && state.uploadedImage && resultsSource !== state.uploadedImage);

  const handleDownloadAll = useCallback(async () => {
    for (let index = 0; index < results.length; index += 1) {
      downloadResult(results[index], index);
      // Browsers drop rapid back-to-back downloads without a short gap.
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }, [results]);

  const handleUseOnCanvas = useCallback((result: LayerExtractionResult) => {
    dispatch({ type: 'SET_IMAGE', payload: result.dataUrl });
    dispatch({ type: 'SET_CANVAS_ZOOM', payload: 1 });
    dispatch({ type: 'SET_CANVAS_PAN', payload: { x: 0, y: 0 } });
  }, [dispatch]);

  if (results.length === 0) {
    return (
      <div className="space-y-3">
        <SectionDesc>
          Upload an image, choose an operation on the left and press Generate. The extracted
          {operation === 'cutout' ? ' cutouts' : operation === 'svg' ? ' SVG and preview' : ' layers'} will appear here.
        </SectionDesc>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">
          {results.length} result{results.length === 1 ? '' : 's'}
        </span>
        <button
          type="button"
          onClick={handleDownloadAll}
          className="flex items-center gap-1.5 text-[11px] font-semibold border border-border rounded px-2.5 py-1.5 text-foreground-secondary hover:text-foreground hover:bg-surface-elevated transition-colors"
        >
          <Download size={12} />
          Download all
        </button>
      </div>

      {isStale && (
        <p className="text-[10px] leading-relaxed text-foreground-muted">
          These results come from a previous canvas image. Generate again to extract from the current one.
        </p>
      )}

      <div className="grid grid-cols-2 gap-3">
        {results.map((result, index) => (
          <div key={result.id} className="border border-border rounded-md overflow-hidden bg-surface-elevated">
            <div className="aspect-square flex items-center justify-center" style={CHECKERBOARD_STYLE}>
              <img
                src={result.dataUrl}
                alt={result.label}
                className="max-w-full max-h-full object-contain"
              />
            </div>
            <div className="p-2 space-y-1.5">
              <p className="text-[10px] font-medium text-foreground truncate" title={result.label}>
                {result.label}
              </p>
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => downloadResult(result, index)}
                  title={`Download ${fileNameFor(result, index)}`}
                  className="flex-1 flex items-center justify-center gap-1 text-[10px] border border-border rounded py-1 text-foreground-secondary hover:text-foreground hover:bg-surface transition-colors"
                >
                  <Download size={11} />
                  {extensionFor(result.mimeType).toUpperCase()}
                </button>
                {result.mimeType !== 'image/svg+xml' && (
                  <button
                    type="button"
                    onClick={() => handleUseOnCanvas(result)}
                    title="Replace the canvas image with this result"
                    className="flex items-center justify-center px-2 border border-border rounded text-foreground-secondary hover:text-foreground hover:bg-surface transition-colors"
                  >
                    <ImagePlus size={11} />
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
