import type { VisualMaterialQueueItem } from '../types';
import { getMaterialById } from './materialCatalog';

/** Short name for a queued material: the catalog name, or the start of the description. */
export const getMaterialQueueLabel = (materialId: string | null, description: string): string => {
  const catalogLabel = materialId ? getMaterialById(materialId)?.label : null;
  const text = description.trim();
  if (catalogLabel) return catalogLabel;
  return text.length > 40 ? `${text.slice(0, 37)}...` : text;
};

/**
 * Prompt for one queued material, worded like the Material tool: the selection
 * names the surface, the material changes only its finish.
 */
export const buildMaterialQueuePrompt = (item: VisualMaterialQueueItem, hasReferenceImage: boolean): string => {
  const catalog = item.materialId ? getMaterialById(item.materialId) : null;
  const description = item.description.trim();
  const finish: string[] = [];
  if (catalog) {
    finish.push(`Apply ${catalog.label.toLowerCase()} as a ${catalog.category.toLowerCase()} finish`);
    finish.push(catalog.modelPrompt);
  }
  if (description) {
    finish.push(catalog ? `Also: ${description}` : `Apply this material: ${description}`);
  }
  return [
    'Transform the surface material of the selected target while preserving the underlying architectural form.',
    'The selection marks the surface or object to refinish. Continue the finish naturally over the connected visible target.',
    `${finish.join('. ').replace(/\.+$/, '')}.`,
    hasReferenceImage
      ? 'The attached reference image shows the material only. Sample its colour, grain, pattern, reflectivity and scale; do not copy its composition.'
      : '',
    'Re-render the finish as a physically integrated edit with matching light, shadows and reflections. Do not paste or overlay a flat texture. Keep geometry, edges, joints, camera, perspective, text and everything outside the target unchanged.',
  ].filter(Boolean).join(' ');
};
