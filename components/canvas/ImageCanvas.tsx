import { GenerateNanoBanana3Controls } from './GenerateNanoBanana3Controls';
import { GenerateConversation } from './GenerateConversation';

import React, { useRef, useState, useEffect, useCallback, useLayoutEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../../store';
import { UploadCloud, Columns, Minimize2, MoveHorizontal, Move, AlertCircle, Play, Pause, RefreshCw, Send, Video, Paperclip, Image as ImageIcon, Plus, Bot, User, Trash2, Sparkles, X, ChevronDown, Download, Wand2, Maximize2, ZoomIn, Eraser, History, Volume2, VolumeX, Volume1 } from 'lucide-react';
import { cn } from '../../lib/utils';
import { getSceneComposeMarkerColor } from '../../lib/sceneComposePlacement';
import { nanoid } from 'nanoid';
import { useGeneration } from '../../hooks/useGeneration';
import { VideoLockBanner } from '../video/VideoLockBanner';
import { ClearCanvasConfirmDialog } from '../modals/ClearCanvasConfirmDialog';
import { GENERATION_STAGE_LABEL_KEYS, getGenerationProgressPercent } from '../../lib/generationProgress';
import { isUsableVisualSelection } from '../../lib/visualEditPolicy';

type CanvasPoint = { x: number; y: number };
type CanvasPointerEvent = React.PointerEvent<HTMLDivElement>;
type ImageLayout = {
  layerWidth: number;
  layerHeight: number;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  scaleX: number;
  scaleY: number;
  naturalWidth: number;
  naturalHeight: number;
};
type SelectionShape =
  | { id: string; type: 'rect'; start: CanvasPoint; end: CanvasPoint }
  | { id: string; type: 'brush'; points: CanvasPoint[]; brushSize: number }
  | { id: string; type: 'lasso'; points: CanvasPoint[] };
type SelectionBounds = { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number };
type SelectionAdjustTarget =
  | { type: 'move'; shapeId: string }
  | { type: 'vertex'; shapeId: string; vertexIndex: number }
  | { type: 'edge'; shapeId: string; edgeStartIndex: number };
type SelectionAdjustDragState = {
  target: SelectionAdjustTarget;
  startPoint: CanvasPoint;
  originalSelections: SelectionShape[];
  originalUndoStack: SelectionShape[][];
  originalRedoStack: SelectionShape[][];
  originalShape: SelectionShape;
  originalPolygon: CanvasPoint[] | null;
  edgeAnchorPoint: CanvasPoint | null;
  undoApplied: boolean;
};

// --- Floating Prompt Bar Component ---

const PromptBar: React.FC = () => {
  const { state, dispatch } = useAppStore();
  const { generate } = useGeneration();
  const { t } = useTranslation();
  const [inputText, setInputText] = useState('');
  const [attachments, setAttachments] = useState<string[]>([]);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [useCompactPlaceholder, setUseCompactPlaceholder] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const historyContainerRef = useRef<HTMLDivElement>(null);
  const historyItems = state.history;
  const generationProgress = getGenerationProgressPercent(state.progress);
  const generationStageLabel = state.generationStage
    ? t(GENERATION_STAGE_LABEL_KEYS[state.generationStage])
    : t('generation.generating');
  const promptPlaceholder = state.mode === 'generate-text'
    ? (state.generateMessages.length ? 'Describe a change or ask for a new image…' : 'Describe an image…')
    : useCompactPlaceholder
    ? t('canvas.promptBar.placeholderShort', { defaultValue: t('canvas.promptBar.placeholder') })
    : t('canvas.promptBar.placeholder');

  const formatModeLabel = (mode: string) => mode.replace(/-/g, ' ');
  const truncatePrompt = (text: string, maxChars = 220) => {
    if (text.length <= maxChars) return text;
    return `${text.slice(0, maxChars).trimEnd()}...`;
  };
  const resizePromptInput = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    if (!textarea.value.trim()) {
      textarea.style.height = '48px';
      return;
    }
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, 140)}px`;
  }, []);

  useEffect(() => {
    if (!isHistoryOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (historyContainerRef.current && !historyContainerRef.current.contains(target)) {
        setIsHistoryOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [isHistoryOpen]);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 520px)');
    const updatePlaceholderMode = () => setUseCompactPlaceholder(media.matches);
    updatePlaceholderMode();

    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', updatePlaceholderMode);
      return () => media.removeEventListener('change', updatePlaceholderMode);
    }

    media.addListener(updatePlaceholderMode);
    return () => media.removeListener(updatePlaceholderMode);
  }, []);

  useEffect(() => {
    if (state.mode !== 'generate-text') return;
    if (state.prompt === inputText) return;
    setInputText(state.prompt);
  }, [inputText, state.mode, state.prompt]);

  useLayoutEffect(() => {
    resizePromptInput();
  }, [inputText, resizePromptInput]);

  const isHeadshotReady = state.mode === 'headshot' &&
    Boolean(state.workflow.headshot.leftImage || state.workflow.headshot.frontImage || state.workflow.headshot.rightImage);
  const hasPromptContent = inputText.trim().length > 0 || attachments.length > 0 || isHeadshotReady;
  const composerIsActive = Boolean(inputText.trim() || attachments.length > 0 || isHistoryOpen || state.isGenerating);

  const handleGenerate = async () => {
    if (!hasPromptContent || state.isGenerating) return;

    const promptText = inputText;
    const promptAttachments = attachments.slice();

    setInputText('');
    dispatch({ type: 'SET_PROMPT', payload: '' });
    setAttachments([]);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }

    // Use the generation hook with prompt and attachments
    await generate({
      prompt: promptText,
      attachments: promptAttachments
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleGenerate();
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      const files = Array.from(e.target.files) as File[];
      files.forEach(file => {
        const reader = new FileReader();
        reader.onload = (ev) => {
          if (ev.target?.result) {
            setAttachments(prev => [...prev, ev.target!.result as string]);
          }
        };
        reader.readAsDataURL(file);
      });
    }
  };

  const removeAttachment = (index: number) => {
    setAttachments(prev => prev.filter((_, i) => i !== index));
  };

  const handleInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const next = e.target.value;
      setInputText(next);
      dispatch({ type: 'SET_PROMPT', payload: next });
      e.target.style.height = 'auto';
      e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`;
  };

  const handleHistorySelect = (prompt: string, historyAttachments?: string[]) => {
      setInputText(prompt);
      dispatch({ type: 'SET_PROMPT', payload: prompt });
      setAttachments(historyAttachments ?? []);
      setIsHistoryOpen(false);
      requestAnimationFrame(() => {
          if (textareaRef.current) {
              textareaRef.current.style.height = 'auto';
              textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 140)}px`;
              textareaRef.current.focus();
          }
      });
  };

  return (
    <div className="w-full max-w-[900px] px-3 sm:px-4 pointer-events-auto transform transition-all duration-300">
        <div className="relative flex items-end gap-2 sm:gap-3">
            <div className="relative shrink-0" ref={historyContainerRef}>
                <button
                    onClick={() => setIsHistoryOpen((prev) => !prev)}
                    className={cn(
                        "group relative h-12 w-12 overflow-hidden rounded-2xl border border-white/70 bg-surface-elevated/90 shadow-elevated ring-1 ring-black/5 backdrop-blur-xl transition-all",
                        "hover:-translate-y-0.5 hover:bg-white hover:shadow-2xl active:translate-y-0 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50",
                        isHistoryOpen && "border-accent/50 bg-accent-muted/60 text-foreground shadow-2xl"
                    )}
                    title={t('canvas.promptHistory.title')}
                    aria-expanded={isHistoryOpen}
                >
                    <span className="absolute inset-x-2 top-0 h-px bg-gradient-to-r from-transparent via-accent/70 to-transparent opacity-0 transition-opacity group-hover:opacity-100" />
                    <History size={18} className={cn("mx-auto text-foreground-secondary transition-colors", isHistoryOpen && "text-foreground")} />
                </button>

                {isHistoryOpen && (
                    <div className="absolute bottom-full left-0 mb-3 z-50">
                        <div className="flex max-h-[60vh] w-[430px] max-w-[85vw] flex-col overflow-hidden rounded-[1.35rem] border border-white/70 bg-surface-elevated/95 shadow-2xl ring-1 ring-black/5 backdrop-blur-2xl">
                            <div className="flex items-center justify-between border-b border-border-subtle/70 bg-background-secondary/60 px-4 py-3">
                                <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-foreground-secondary">
                                    <Sparkles size={13} className="text-accent" />
                                    {t('canvas.promptHistory.title')}
                                </div>
                                <button
                                    onClick={() => setIsHistoryOpen(false)}
                                    className="rounded-full p-1 text-foreground-muted transition-colors hover:bg-surface-sunken hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                                    title={t('common.close')}
                                >
                                    <X size={14} />
                                </button>
                            </div>
                            <div className="p-3 flex-1 overflow-y-auto custom-scrollbar">
                                {historyItems.length === 0 ? (
                                    <div className="py-10 text-center text-foreground-muted">
                                        <div className="text-xs font-semibold uppercase tracking-wider">{t('canvas.promptHistory.emptyTitle')}</div>
                                        <div className="text-[11px] mt-2">{t('canvas.promptHistory.emptySubtitle')}</div>
                                    </div>
                                ) : (
                                    <div className="space-y-3">
                                        {historyItems.map((item) => (
                                            <button
                                                key={item.id}
                                                type="button"
                                                onClick={() => handleHistorySelect(item.prompt, item.attachments)}
                                                className="w-full rounded-2xl border border-border-subtle bg-white/75 p-3 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:border-accent/50 hover:bg-white hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                                            >
                                                <div className="flex items-center justify-between text-[10px] text-foreground-muted font-semibold uppercase tracking-wider">
                                                    <span>{new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                                                    <span>{formatModeLabel(item.mode)}</span>
                                                </div>
                                                <div
                                                    className="mt-2 text-sm leading-relaxed text-foreground whitespace-pre-wrap"
                                                    title={item.prompt}
                                                >
                                                    {truncatePrompt(item.prompt)}
                                                </div>
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                )}
            </div>

            <div
                className={cn(
                    "group relative flex flex-1 flex-col overflow-hidden rounded-[1.7rem] border border-white/70 bg-surface-elevated/90 shadow-elevated ring-1 ring-black/5 backdrop-blur-2xl transition-all duration-300",
                    "before:pointer-events-none before:absolute before:inset-x-8 before:top-0 before:h-px before:bg-gradient-to-r before:from-transparent before:via-accent/80 before:to-transparent before:content-['']",
                    "after:pointer-events-none after:absolute after:-inset-x-4 after:-bottom-10 after:h-20 after:bg-accent/20 after:blur-3xl after:transition-opacity after:duration-500 after:content-['']",
                    composerIsActive ? "border-accent/40 bg-white after:opacity-80" : "after:opacity-0 hover:border-white hover:bg-white/95 hover:shadow-2xl",
                    "focus-within:border-accent/60 focus-within:bg-white focus-within:shadow-2xl focus-within:ring-2 focus-within:ring-accent/25"
                )}
            >
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-white/80 via-white/35 to-accent-muted/35" />
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-accent/50 to-transparent opacity-80" />
                {attachments.length > 0 && (
                    <div className="relative z-10 flex gap-3 overflow-x-auto px-4 pb-1 pt-4 custom-scrollbar">
                        {attachments.map((att, idx) => (
                            <div key={idx} className="group/attachment relative h-14 w-14 shrink-0 animate-scale-in rounded-2xl bg-background-secondary p-1 shadow-sm ring-1 ring-black/5">
                                <img src={att} className="h-full w-full rounded-xl border border-white/80 object-cover shadow-sm" />
                                <button 
                                    onClick={() => removeAttachment(idx)}
                                    className="absolute -right-1.5 -top-1.5 z-10 rounded-full border border-border bg-white p-0.5 text-foreground opacity-0 shadow-md transition-all hover:scale-110 hover:bg-red-50 hover:text-red-600 focus:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 group-hover/attachment:opacity-100"
                                    title={t('common.remove')}
                                >
                                    <X size={12} />
                                </button>
                            </div>
                        ))}
                    </div>
                )}

                <GenerateNanoBanana3Controls />
                <div className="relative z-10 flex items-end gap-1.5 p-2 pl-2.5">
                    <button 
                        onClick={() => fileInputRef.current?.click()}
                        className="mb-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl text-foreground-muted transition-all hover:-translate-y-0.5 hover:bg-surface-sunken hover:text-foreground active:translate-y-0 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/45"
                        title={t('canvas.promptHistory.addReference')}
                    >
                        <Paperclip size={18} strokeWidth={2.35} />
                    </button>
                    <input type="file" ref={fileInputRef} className="hidden" accept="image/*" multiple onChange={handleFileSelect} />

                    <div className="mb-0.5 hidden h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-border-subtle bg-background-secondary/70 text-accent shadow-sm sm:flex">
                        <Wand2 size={18} strokeWidth={2.2} />
                    </div>
                    
                    <textarea
                        ref={textareaRef}
                        value={inputText}
                        onChange={handleInput}
                        onKeyDown={handleKeyDown}
                        placeholder={promptPlaceholder}
                        className={cn(
                            "max-h-[140px] min-h-[48px] flex-1 resize-none border-0 bg-transparent px-2 py-3 text-[15px] font-medium leading-relaxed text-foreground outline-none custom-scrollbar placeholder:text-foreground-muted/55 focus:outline-none focus:ring-0",
                            !inputText.trim() && "overflow-hidden whitespace-nowrap"
                        )}
                        rows={1}
                    />
                    
                    <button 
                        aria-label="generate-trigger"
                        onClick={handleGenerate}
                        disabled={!hasPromptContent || state.isGenerating}
                        className={cn(
                            "group/send relative mb-0.5 flex h-11 shrink-0 items-center justify-center overflow-hidden rounded-2xl border transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50",
                            state.isGenerating
                                ? "min-w-[8rem] gap-2 border-foreground bg-foreground px-4 text-background shadow-lg"
                                : !hasPromptContent
                                    ? "w-11 border-transparent bg-surface-sunken/70 text-foreground-muted"
                                    : "w-11 border-foreground bg-foreground text-background shadow-lg hover:-translate-y-0.5 hover:shadow-xl active:translate-y-0 active:scale-95"
                        )}
                    >
                        {state.isGenerating && (
                            <div
                                aria-hidden="true"
                                className="absolute inset-y-0 left-0 bg-accent/25 transition-[width] duration-500 ease-out"
                                style={{ width: `${generationProgress}%` }}
                            />
                        )}
                        {!state.isGenerating && hasPromptContent && (
                            <span className="absolute inset-0 translate-x-[-120%] bg-gradient-to-r from-transparent via-white/20 to-transparent transition-transform duration-700 group-hover/send:translate-x-[120%]" />
                        )}
                        {state.isGenerating ? (
                            <>
                                <RefreshCw size={17} className="relative z-10 shrink-0 animate-spin" />
                                <span className="relative z-10 flex min-w-0 flex-col items-start leading-none">
                                    <span className="max-w-[5.2rem] truncate text-[10px] font-bold">{generationStageLabel}</span>
                                    <span className="font-mono text-[9px] tabular-nums opacity-80">{generationProgress}%</span>
                                </span>
                            </>
                        ) : (
                            <div className="relative z-10">
                                {hasPromptContent ? (
                                    <Send size={18} strokeWidth={2.3} className="transition-colors group-hover/send:text-accent" />
                                ) : (
                                    <Sparkles size={18} className="text-foreground-muted" />
                                )}
                            </div>
                        )}
                    </button>
                </div>
                {state.isGenerating && (
                    <div className="relative z-10 h-1 bg-border-subtle/60">
                        <div
                            className="h-full rounded-r-full bg-accent transition-[width] duration-500 ease-out"
                            style={{ width: `${generationProgress}%` }}
                        />
                    </div>
                )}
            </div>
        </div>
        <div className="mt-3 text-center opacity-0 transition-opacity duration-500 hover:opacity-100">
            <span className="text-[10px] text-foreground-muted/50 font-medium tracking-wide">
                {t('canvas.promptBar.pressEnter')}
            </span>
        </div>
    </div>
  );
};

// --- Standard Image Canvas ---

const StandardCanvas: React.FC = () => {
  const { state, dispatch } = useAppStore();
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [panStart, setPanStart] = useState({ x: 0, y: 0 });
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [showVolumeSlider, setShowVolumeSlider] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [activeSelection, setActiveSelection] = useState<SelectionShape | null>(null);
  const [isSelecting, setIsSelecting] = useState(false);
  const [brushPreviewPoint, setBrushPreviewPoint] = useState<CanvasPoint | null>(null);
  const [selectionAdjustHandle, setSelectionAdjustHandle] = useState<SelectionAdjustTarget | null>(null);
  const [activeBoundary, setActiveBoundary] = useState<CanvasPoint[] | null>(null);
  const [isBoundarySelecting, setIsBoundarySelecting] = useState(false);
  const [imageVersion, setImageVersion] = useState(0);
  const [imageLayout, setImageLayout] = useState<ImageLayout | null>(null);
  const selectionLayerRef = useRef<HTMLDivElement>(null);
  const selectionLayerRectRef = useRef<DOMRect | null>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const activeSelectionRef = useRef<SelectionShape | null>(null);
  const activeBoundaryRef = useRef<CanvasPoint[] | null>(null);
  const isSelectingRef = useRef(false);
  const isBoundarySelectingRef = useRef(false);
  const lastPointRef = useRef<CanvasPoint | null>(null);
  const pendingPointRef = useRef<CanvasPoint | null>(null);
  const rafRef = useRef<number | null>(null);
  const minPointDistanceRef = useRef<number>(2);
  const selectionPreviewMinPointDistanceRef = useRef<number>(4);
  const selectionPreviewLastPointRef = useRef<CanvasPoint | null>(null);
  const selectionFullPointsRef = useRef<CanvasPoint[]>([]);
  const eraseSelectionIdsRef = useRef<Set<string>>(new Set());
  const eraseUndoSnapshotRef = useRef<SelectionShape[] | null>(null);
  const eraseUndoAppliedRef = useRef(false);
  const eraseUndoStackRef = useRef<SelectionShape[][] | null>(null);
  const eraseOriginalUndoStackRef = useRef<SelectionShape[][] | null>(null);
  const eraseOriginalRedoStackRef = useRef<SelectionShape[][] | null>(null);
  const selectionAdjustDragRef = useRef<SelectionAdjustDragState | null>(null);
  const boundaryLastPointRef = useRef<CanvasPoint | null>(null);
  const boundaryPendingPointRef = useRef<CanvasPoint | null>(null);
  const boundaryRafRef = useRef<number | null>(null);
  const boundaryMinPointDistanceRef = useRef<number>(3);
  const boundaryPreviewMinPointDistanceRef = useRef<number>(5);
  const boundaryPreviewLastPointRef = useRef<CanvasPoint | null>(null);
  const boundaryFullPointsRef = useRef<CanvasPoint[]>([]);
  const brushOutlineId = useRef(`brush-outline-${nanoid()}`);
  const selectionMigrationRef = useRef<string | null>(null);
  const lastViewScaleRef = useRef<number | null>(null);
  const layoutRafRef = useRef<number | null>(null);
  const layoutWatchRafRef = useRef<number | null>(null);
  const layoutWatchUntilRef = useRef(0);
  const activeCanvasPointerIdRef = useRef<number | null>(null);

  // Mode helpers
  const isGenerateText = state.mode === 'generate-text';
  const isVideo = state.mode === 'video';
  const isVideoLocked = isVideo && !state.workflow.videoState.accessUnlocked;
  const isVisualEdit = state.mode === 'visual-edit';
  const showVisualAutoSelecting = isVisualEdit && state.workflow.visualAutoSelecting;
  const isSceneCompose = state.mode === 'scene-compose';
  const isSelectTool = isVisualEdit && state.workflow.activeTool !== 'extend';
  // Lighting with the direction grid off: clicks place light-source markers.
  const isLightingPointMode = isVisualEdit &&
    state.workflow.activeTool === 'lighting' &&
    state.workflow.visualLighting.useDirectionGrid === false;
  const lightingSourcePoints = state.workflow.visualLighting.sourcePoints || [];
  const isSelectionAdjustMode = isSelectTool && state.workflow.visualSelection.mode === 'adjust';
  const isMasterplan = state.mode === 'masterplan';
  const isBoundaryTool = isMasterplan && state.workflow.mpBoundary.mode === 'custom';
  const sceneComposeReferences = state.workflow.sceneInsertionReferences || [];
  const sceneComposeActivePlacementId = state.workflow.sceneComposeActivePlacementId;
  const isSceneComposePlacementArmed = isSceneCompose && Boolean(sceneComposeActivePlacementId);
  const selectionMode = state.workflow.visualSelection.mode;
  const showCompare = state.workflow.videoState?.compareMode || (state.mode === 'upscale' && !state.workflow.canvasSync);
  const splitEligibleModes = [
    'render-3d',
    'render-cad',
    'masterplan',
    'visual-edit',
    'exploded',
    'section',
    'render-sketch',
    'upscale',
  ];
  // Visual selections are tied to one editable frame. Split view uses a
  // different image ref/layout, so keep the canonical editor visible while
  // selecting instead of allowing hidden or misregistered masks.
  const showSplit = state.workflow.canvasSync && !isVideo && !isVisualEdit && !showCompare && splitEligibleModes.includes(state.mode);
  const latestHistoryItem = useMemo(() => {
    const candidates = state.history.filter(
      (item) => item.mode === state.mode && item.thumbnail && item.settings?.kind !== 'source'
    );
    return candidates.length > 0 ? candidates[candidates.length - 1] : null;
  }, [state.history, state.mode]);
  const splitOriginal = state.sourceImage || state.uploadedImage;
  const splitPreview = latestHistoryItem?.thumbnail || state.uploadedImage;

  useEffect(() => {
    if (!isFullscreen) return;

    const handleFullscreenKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setIsFullscreen(false);
      }
    };

    window.addEventListener('keydown', handleFullscreenKeyDown);
    return () => window.removeEventListener('keydown', handleFullscreenKeyDown);
  }, [isFullscreen]);

  // --- Handlers ---

  const updateActiveSelection = useCallback((
    next: SelectionShape | null | ((prev: SelectionShape | null) => SelectionShape | null)
  ) => {
    const resolved = typeof next === 'function' ? next(activeSelectionRef.current) : next;
    activeSelectionRef.current = resolved;
    setActiveSelection(resolved);
  }, []);

  const updateActiveBoundary = useCallback((
    next: CanvasPoint[] | null | ((prev: CanvasPoint[] | null) => CanvasPoint[] | null)
  ) => {
    const resolved = typeof next === 'function' ? next(activeBoundaryRef.current) : next;
    activeBoundaryRef.current = resolved;
    setActiveBoundary(resolved);
  }, []);

  const setSelectionInProgress = useCallback((next: boolean) => {
    isSelectingRef.current = next;
    setIsSelecting(next);
  }, []);

  const setBoundarySelectionInProgress = useCallback((next: boolean) => {
    isBoundarySelectingRef.current = next;
    setIsBoundarySelecting(next);
  }, []);

  const commitSelection = useCallback((shape: SelectionShape) => {
    const nextShape = { ...shape, id: nanoid() };
    const previousSelections = state.workflow.visualSelections;
    dispatch({
      type: 'UPDATE_WORKFLOW',
      payload: {
        visualSelections: [...previousSelections, nextShape],
        visualSelectionUndoStack: [...state.workflow.visualSelectionUndoStack, previousSelections],
        visualSelectionRedoStack: [],
      },
    });
  }, [dispatch, state.workflow.visualSelectionUndoStack, state.workflow.visualSelections]);

  const commitBoundary = useCallback((points: CanvasPoint[]) => {
    const previousBoundary = state.workflow.mpBoundary.points;
    dispatch({
      type: 'UPDATE_WORKFLOW',
      payload: {
        mpBoundary: {
          ...state.workflow.mpBoundary,
          points,
        },
        mpBoundaryUndoStack: [...state.workflow.mpBoundaryUndoStack, previousBoundary],
        mpBoundaryRedoStack: [],
      },
    });
  }, [dispatch, state.workflow.mpBoundary, state.workflow.mpBoundaryRedoStack, state.workflow.mpBoundaryUndoStack]);

  const measureImageLayout = useCallback((): ImageLayout | null => {
    if (!selectionLayerRef.current || !imageRef.current) return null;
    const img = imageRef.current;
    if (!img.naturalWidth || !img.naturalHeight) return null;
    const width = Math.round(selectionLayerRef.current.offsetWidth);
    const height = Math.round(selectionLayerRef.current.offsetHeight);
    if (width < 2 || height < 2) return null;

    const imageAspect = img.naturalWidth / img.naturalHeight;
    const canvasAspect = width / height;
    let drawWidth = width;
    let drawHeight = height;
    let offsetX = 0;
    let offsetY = 0;

    if (imageAspect > canvasAspect) {
      drawWidth = width;
      drawHeight = width / imageAspect;
      offsetY = (height - drawHeight) / 2;
    } else {
      drawHeight = height;
      drawWidth = height * imageAspect;
      offsetX = (width - drawWidth) / 2;
    }

    const scaleX = drawWidth / img.naturalWidth;
    const scaleY = drawHeight / img.naturalHeight;

    return {
      layerWidth: width,
      layerHeight: height,
      width: drawWidth,
      height: drawHeight,
      offsetX,
      offsetY,
      scaleX,
      scaleY,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
    };
  }, []);

  const isCachedImageLayoutCurrent = useCallback((layout: ImageLayout | null) => {
    if (!layout || !selectionLayerRef.current || !imageRef.current) return false;
    const img = imageRef.current;
    return (
      layout.layerWidth === Math.round(selectionLayerRef.current.offsetWidth) &&
      layout.layerHeight === Math.round(selectionLayerRef.current.offsetHeight) &&
      layout.naturalWidth === img.naturalWidth &&
      layout.naturalHeight === img.naturalHeight
    );
  }, []);

  const getImageLayout = useCallback(() => {
    if (isCachedImageLayoutCurrent(imageLayout)) return imageLayout;
    return measureImageLayout() ?? imageLayout;
  }, [imageLayout, isCachedImageLayoutCurrent, measureImageLayout]);

  const updateImageLayout = useCallback(() => {
    const next = measureImageLayout();
    setImageLayout((prev) => {
      if (!next) return prev ? null : prev;
      if (
        prev &&
        prev.layerWidth === next.layerWidth &&
        prev.layerHeight === next.layerHeight &&
        prev.width === next.width &&
        prev.height === next.height &&
        prev.offsetX === next.offsetX &&
        prev.offsetY === next.offsetY &&
        prev.scaleX === next.scaleX &&
        prev.scaleY === next.scaleY &&
        prev.naturalWidth === next.naturalWidth &&
        prev.naturalHeight === next.naturalHeight
      ) {
        return prev;
      }
      return next;
    });
    if (selectionLayerRef.current) {
      selectionLayerRectRef.current = selectionLayerRef.current.getBoundingClientRect();
    }

    const viewScale = next ? (next.scaleX + next.scaleY) / 2 : null;
    if (viewScale === null) {
      if (lastViewScaleRef.current !== null) {
        lastViewScaleRef.current = null;
        dispatch({ type: 'UPDATE_WORKFLOW', payload: { visualSelectionViewScale: null } });
      }
      return;
    }

    const delta = lastViewScaleRef.current === null ? Infinity : Math.abs(lastViewScaleRef.current - viewScale);
    if (delta > 0.0001) {
      lastViewScaleRef.current = viewScale;
      dispatch({ type: 'UPDATE_WORKFLOW', payload: { visualSelectionViewScale: viewScale } });
    }
  }, [dispatch, measureImageLayout]);

  const scheduleImageLayoutUpdate = useCallback((watchDuration = 0) => {
    if (layoutRafRef.current === null) {
      layoutRafRef.current = requestAnimationFrame(() => {
        layoutRafRef.current = null;
        updateImageLayout();
      });
    }

    if (watchDuration <= 0) return;

    layoutWatchUntilRef.current = Math.max(
      layoutWatchUntilRef.current,
      performance.now() + watchDuration
    );

    if (layoutWatchRafRef.current !== null) return;

    const watchLayout = () => {
      updateImageLayout();
      if (performance.now() < layoutWatchUntilRef.current) {
        layoutWatchRafRef.current = requestAnimationFrame(watchLayout);
      } else {
        layoutWatchRafRef.current = null;
      }
    };

    layoutWatchRafRef.current = requestAnimationFrame(watchLayout);
  }, [updateImageLayout]);

  useLayoutEffect(() => {
    updateImageLayout();
    const observedElements = [
      containerRef.current,
      selectionLayerRef.current,
      imageRef.current,
    ].filter((element): element is Element => Boolean(element));

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && observedElements.length > 0) {
      observer = new ResizeObserver(() => scheduleImageLayoutUpdate(650));
      observedElements.forEach((element) => observer?.observe(element));
    }

    const handleViewportResize = () => scheduleImageLayoutUpdate(650);
    const handleLayoutTransition = (event: TransitionEvent) => {
      const propertyName = event.propertyName || '';
      if (
        propertyName &&
        !['all', 'width', 'min-width', 'max-width', 'height', 'min-height', 'max-height', 'flex-basis', 'margin', 'padding'].includes(propertyName)
      ) {
        return;
      }
      scheduleImageLayoutUpdate(650);
    };

    window.addEventListener('resize', handleViewportResize);
    window.visualViewport?.addEventListener('resize', handleViewportResize);
    document.addEventListener('transitionrun', handleLayoutTransition, true);
    document.addEventListener('transitionend', handleLayoutTransition, true);
    document.addEventListener('transitioncancel', handleLayoutTransition, true);

    scheduleImageLayoutUpdate(650);

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', handleViewportResize);
      window.visualViewport?.removeEventListener('resize', handleViewportResize);
      document.removeEventListener('transitionrun', handleLayoutTransition, true);
      document.removeEventListener('transitionend', handleLayoutTransition, true);
      document.removeEventListener('transitioncancel', handleLayoutTransition, true);
      if (layoutRafRef.current !== null) {
        cancelAnimationFrame(layoutRafRef.current);
        layoutRafRef.current = null;
      }
      if (layoutWatchRafRef.current !== null) {
        cancelAnimationFrame(layoutWatchRafRef.current);
        layoutWatchRafRef.current = null;
      }
      layoutWatchUntilRef.current = 0;
    };
  }, [imageVersion, scheduleImageLayoutUpdate, state.mode, state.uploadedImage, updateImageLayout]);

  useLayoutEffect(() => {
    scheduleImageLayoutUpdate(650);
  }, [
    scheduleImageLayoutUpdate,
    state.bottomPanelCollapsed,
    state.bottomPanelHeight,
    state.leftSidebarOpen,
    state.leftSidebarWidth,
    state.rightPanelOpen,
    state.rightPanelWidth,
  ]);

  useEffect(() => {
    if (!selectionLayerRef.current) return;
    selectionLayerRectRef.current = selectionLayerRef.current.getBoundingClientRect();
  }, [state.canvas.pan.x, state.canvas.pan.y, state.canvas.zoom]);

  const getImageBrushSize = useCallback(() => {
    const layout = getImageLayout();
    if (!layout) return state.workflow.visualSelection.brushSize;
    const scale = (layout.scaleX + layout.scaleY) / 2;
    if (scale <= 0) return state.workflow.visualSelection.brushSize;
    return state.workflow.visualSelection.brushSize / (scale * state.canvas.zoom);
  }, [getImageLayout, state.canvas.zoom, state.workflow.visualSelection.brushSize]);

  const getEraserRadius = useCallback(() => Math.max(1, getImageBrushSize() / 2), [getImageBrushSize]);

  const getSelectionBounds = useCallback((shapes: SelectionShape[]): SelectionBounds | null => {
    if (shapes.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    const includePoint = (point: CanvasPoint, radius = 0) => {
      minX = Math.min(minX, point.x - radius);
      minY = Math.min(minY, point.y - radius);
      maxX = Math.max(maxX, point.x + radius);
      maxY = Math.max(maxY, point.y + radius);
    };

    shapes.forEach((shape) => {
      if (shape.type === 'rect') {
        includePoint(shape.start);
        includePoint(shape.end);
        return;
      }

      const radius = shape.type === 'brush' ? (shape.brushSize || getImageBrushSize()) / 2 : 0;
      shape.points.forEach((point) => includePoint(point, radius));
    });

    if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
      return null;
    }

    return {
      minX,
      minY,
      maxX,
      maxY,
      width: Math.max(0, maxX - minX),
      height: Math.max(0, maxY - minY),
    };
  }, [getImageBrushSize]);

  const getSelectionAdjustHitRadius = useCallback(() => {
    const layout = getImageLayout();
    if (!layout) return 12;
    const scale = ((layout.scaleX + layout.scaleY) / 2) * state.canvas.zoom;
    return scale > 0 ? 14 / scale : 12;
  }, [getImageLayout, state.canvas.zoom]);

  const clampPointToImage = useCallback((point: CanvasPoint): CanvasPoint => {
    const layout = getImageLayout();
    const maxWidth = layout?.naturalWidth || imageRef.current?.naturalWidth || 0;
    const maxHeight = layout?.naturalHeight || imageRef.current?.naturalHeight || 0;
    if (maxWidth <= 0 || maxHeight <= 0) return point;
    return {
      x: Math.min(Math.max(point.x, 0), maxWidth),
      y: Math.min(Math.max(point.y, 0), maxHeight),
    };
  }, [getImageLayout]);

  const getShapeAdjustPolygon = useCallback((shape: SelectionShape): CanvasPoint[] | null => {
    if (shape.type === 'rect') {
      const minX = Math.min(shape.start.x, shape.end.x);
      const maxX = Math.max(shape.start.x, shape.end.x);
      const minY = Math.min(shape.start.y, shape.end.y);
      const maxY = Math.max(shape.start.y, shape.end.y);
      return [
        { x: minX, y: minY },
        { x: maxX, y: minY },
        { x: maxX, y: maxY },
        { x: minX, y: maxY },
      ];
    }
    if (shape.type === 'lasso' && shape.points.length >= 2) {
      return shape.points;
    }
    return null;
  }, []);

  const replaceSelectionShape = useCallback((shapes: SelectionShape[], shapeId: string, nextShape: SelectionShape) => {
    return shapes.map((shape) => (shape.id === shapeId ? nextShape : shape));
  }, []);

  const getMoveDeltaWithinImage = useCallback((shape: SelectionShape, dx: number, dy: number) => {
    const bounds = getSelectionBounds([shape]);
    if (!bounds) return { dx, dy };
    const layout = getImageLayout();
    const maxWidth = layout?.naturalWidth || imageRef.current?.naturalWidth || bounds.maxX;
    const maxHeight = layout?.naturalHeight || imageRef.current?.naturalHeight || bounds.maxY;
    const clampedDx = Math.min(Math.max(dx, -bounds.minX), maxWidth - bounds.maxX);
    const clampedDy = Math.min(Math.max(dy, -bounds.minY), maxHeight - bounds.maxY);
    return { dx: clampedDx, dy: clampedDy };
  }, [getImageLayout, getSelectionBounds]);

  const translateSelectionShape = useCallback((shape: SelectionShape, dx: number, dy: number): SelectionShape => {
    if (shape.type === 'rect') {
      return {
        ...shape,
        start: { x: shape.start.x + dx, y: shape.start.y + dy },
        end: { x: shape.end.x + dx, y: shape.end.y + dy },
      };
    }
    return {
      ...shape,
      points: shape.points.map((point) => ({ x: point.x + dx, y: point.y + dy })),
    };
  }, []);

  const buildAdjustedShapeFromPolygon = useCallback((shape: SelectionShape, points: CanvasPoint[]): SelectionShape => {
    if (shape.type === 'lasso') {
      return { ...shape, points };
    }
    return { id: shape.id, type: 'lasso', points };
  }, []);

  const projectPointOntoSegment = useCallback((point: CanvasPoint, start: CanvasPoint, end: CanvasPoint): CanvasPoint => {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    if (dx === 0 && dy === 0) return start;
    const t = ((point.x - start.x) * dx + (point.y - start.y) * dy) / (dx * dx + dy * dy);
    const clamped = Math.max(0, Math.min(1, t));
    return {
      x: start.x + clamped * dx,
      y: start.y + clamped * dy,
    };
  }, []);

  const distanceToSegment = useCallback((point: CanvasPoint, start: CanvasPoint, end: CanvasPoint) => {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    if (dx === 0 && dy === 0) {
      return Math.hypot(point.x - start.x, point.y - start.y);
    }
    const t = ((point.x - start.x) * dx + (point.y - start.y) * dy) / (dx * dx + dy * dy);
    const clamped = Math.max(0, Math.min(1, t));
    const projX = start.x + clamped * dx;
    const projY = start.y + clamped * dy;
    return Math.hypot(point.x - projX, point.y - projY);
  }, []);

  const isPointInPolygon = useCallback((point: CanvasPoint, points: CanvasPoint[]) => {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const xi = points[i].x;
      const yi = points[i].y;
      const xj = points[j].x;
      const yj = points[j].y;
      const intersect =
        yi > point.y !== yj > point.y &&
        point.x < ((xj - xi) * (point.y - yi)) / (yj - yi + Number.EPSILON) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  }, []);

  const isPointOverSelection = useCallback((
    point: CanvasPoint,
    shape: SelectionShape,
    eraserRadius: number
  ) => {
    if (shape.type === 'rect') {
      const minX = Math.min(shape.start.x, shape.end.x) - eraserRadius;
      const maxX = Math.max(shape.start.x, shape.end.x) + eraserRadius;
      const minY = Math.min(shape.start.y, shape.end.y) - eraserRadius;
      const maxY = Math.max(shape.start.y, shape.end.y) + eraserRadius;
      return point.x >= minX && point.x <= maxX && point.y >= minY && point.y <= maxY;
    }

    if (shape.type === 'lasso') {
      if (shape.points.length < 3) return false;
      return isPointInPolygon(point, shape.points);
    }

    if (shape.type === 'brush') {
      if (shape.points.length < 2) return false;
      const strokeRadius = (shape.brushSize || getImageBrushSize()) / 2;
      const threshold = strokeRadius + eraserRadius;
      for (let i = 0; i < shape.points.length - 1; i += 1) {
        const dist = distanceToSegment(point, shape.points[i], shape.points[i + 1]);
        if (dist <= threshold) return true;
      }
      return false;
    }

    return false;
  }, [distanceToSegment, getImageBrushSize, isPointInPolygon]);

  const getSelectionAdjustTargetAtPoint = useCallback((point: CanvasPoint, shapes: SelectionShape[]): SelectionAdjustTarget | null => {
    if (shapes.length === 0) return null;
    const radius = getSelectionAdjustHitRadius();
    const ordered = [...shapes].reverse();

    for (const shape of ordered) {
      const polygon = getShapeAdjustPolygon(shape);
      if (!polygon || polygon.length < 2) continue;
      let bestIndex = -1;
      let bestDistance = Infinity;
      polygon.forEach((vertex, index) => {
        const dist = Math.hypot(point.x - vertex.x, point.y - vertex.y);
        if (dist <= radius && dist < bestDistance) {
          bestDistance = dist;
          bestIndex = index;
        }
      });
      if (bestIndex !== -1) {
        return { type: 'vertex', shapeId: shape.id, vertexIndex: bestIndex };
      }
    }

    for (const shape of ordered) {
      const polygon = getShapeAdjustPolygon(shape);
      if (!polygon || polygon.length < 2) continue;
      let bestEdgeIndex = -1;
      let bestDistance = Infinity;
      for (let i = 0; i < polygon.length; i += 1) {
        const nextIndex = (i + 1) % polygon.length;
        const dist = distanceToSegment(point, polygon[i], polygon[nextIndex]);
        if (dist <= radius * 0.95 && dist < bestDistance) {
          bestDistance = dist;
          bestEdgeIndex = i;
        }
      }
      if (bestEdgeIndex !== -1) {
        return { type: 'edge', shapeId: shape.id, edgeStartIndex: bestEdgeIndex };
      }
    }

    for (const shape of ordered) {
      if (shape.type === 'brush') {
        if (isPointOverSelection(point, shape, Math.max(1, radius * 0.5))) {
          return { type: 'move', shapeId: shape.id };
        }
        continue;
      }
      const polygon = getShapeAdjustPolygon(shape);
      if (!polygon || polygon.length < 3) continue;
      if (isPointInPolygon(point, polygon)) {
        return { type: 'move', shapeId: shape.id };
      }
    }

    return null;
  }, [distanceToSegment, getSelectionAdjustHitRadius, getShapeAdjustPolygon, isPointInPolygon, isPointOverSelection]);

  const resetEraseState = useCallback(() => {
    eraseSelectionIdsRef.current.clear();
    eraseUndoSnapshotRef.current = null;
    eraseUndoAppliedRef.current = false;
    eraseUndoStackRef.current = null;
    eraseOriginalUndoStackRef.current = null;
    eraseOriginalRedoStackRef.current = null;
  }, []);

  const applySelectionEraseAtPoint = useCallback((point: CanvasPoint) => {
    const selections = state.workflow.visualSelections;
    if (!selections.length) return;
    const eraserRadius = getEraserRadius();
    const removedIds = eraseSelectionIdsRef.current;
    const hitIds = selections
      .filter((shape) => !removedIds.has(shape.id) && isPointOverSelection(point, shape, eraserRadius))
      .map((shape) => shape.id);
    if (hitIds.length === 0) return;

    if (!eraseUndoSnapshotRef.current) {
      eraseUndoSnapshotRef.current = selections;
      eraseOriginalUndoStackRef.current = state.workflow.visualSelectionUndoStack;
      eraseOriginalRedoStackRef.current = state.workflow.visualSelectionRedoStack;
    }

    hitIds.forEach((id) => removedIds.add(id));
    const remaining = selections.filter((shape) => !removedIds.has(shape.id));
    const snapshot = eraseUndoSnapshotRef.current || selections;
    if (!eraseUndoAppliedRef.current) {
      eraseUndoStackRef.current = [...state.workflow.visualSelectionUndoStack, snapshot];
    }
    const nextUndo = eraseUndoStackRef.current || state.workflow.visualSelectionUndoStack;

    dispatch({
      type: 'UPDATE_WORKFLOW',
      payload: {
        visualSelections: remaining,
        visualSelectionUndoStack: nextUndo,
        visualSelectionRedoStack: [],
      },
    });
    eraseUndoAppliedRef.current = true;
  }, [
    dispatch,
    getEraserRadius,
    isPointOverSelection,
    state.workflow.visualSelectionUndoStack,
    state.workflow.visualSelectionRedoStack,
    state.workflow.visualSelections
  ]);

  const getMinPointDistance = useCallback(() => {
    const layout = getImageLayout();
    if (!layout) return 2;
    const scale = (layout.scaleX + layout.scaleY) / 2;
    if (scale <= 0) return 2;
    return 2 / (scale * state.canvas.zoom);
  }, [getImageLayout, state.canvas.zoom]);

  useEffect(() => {
    minPointDistanceRef.current = getMinPointDistance();
    selectionPreviewMinPointDistanceRef.current = getMinPointDistance() * 2.5;
    boundaryMinPointDistanceRef.current = getMinPointDistance() * 2.5;
    boundaryPreviewMinPointDistanceRef.current = getMinPointDistance() * 4;
  }, [getMinPointDistance]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (boundaryRafRef.current !== null) {
        cancelAnimationFrame(boundaryRafRef.current);
        boundaryRafRef.current = null;
      }
      selectionPreviewLastPointRef.current = null;
      selectionFullPointsRef.current = [];
      boundaryPreviewLastPointRef.current = null;
      boundaryFullPointsRef.current = [];
      activeCanvasPointerIdRef.current = null;
    };
  }, []);

  const buildSelectionMask = useCallback((shapes: SelectionShape[]) => {
    const img = imageRef.current;
    if (!img || !img.naturalWidth || !img.naturalHeight) return null;
    const width = Math.round(img.naturalWidth);
    const height = Math.round(img.naturalHeight);
    if (width < 2 || height < 2) return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#fff';
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const fallbackBrushSize = getImageBrushSize();

    shapes.forEach((shape) => {
      if (shape.type === 'rect') {
        const x = Math.min(shape.start.x, shape.end.x);
        const y = Math.min(shape.start.y, shape.end.y);
        const w = Math.abs(shape.end.x - shape.start.x);
        const h = Math.abs(shape.end.y - shape.start.y);
        if (w > 0 && h > 0) {
          ctx.fillRect(x, y, w, h);
        }
        return;
      }

      if (shape.type === 'lasso') {
        if (shape.points.length < 2) return;
        ctx.beginPath();
        ctx.moveTo(shape.points[0].x, shape.points[0].y);
        shape.points.slice(1).forEach((point) => ctx.lineTo(point.x, point.y));
        ctx.closePath();
        ctx.fill();
        return;
      }

      if (shape.points.length < 2) return;
      ctx.lineWidth = shape.brushSize || fallbackBrushSize;
      ctx.beginPath();
      ctx.moveTo(shape.points[0].x, shape.points[0].y);
      shape.points.slice(1).forEach((point) => ctx.lineTo(point.x, point.y));
      ctx.stroke();
    });

    return {
      dataUrl: canvas.toDataURL('image/png'),
      width,
      height,
    };
  }, [getImageBrushSize]);

  const buildSelectionComposite = useCallback(
    (shapes: SelectionShape[], imageSrc: string) => {
      return new Promise<{ dataUrl: string; width: number; height: number } | null>((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          const outputWidth = img.naturalWidth || img.width;
          const outputHeight = img.naturalHeight || img.height;
          if (outputWidth < 2 || outputHeight < 2) {
            resolve(null);
            return;
          }

          const canvas = document.createElement('canvas');
          canvas.width = outputWidth;
          canvas.height = outputHeight;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(null);
            return;
          }

          ctx.drawImage(img, 0, 0, outputWidth, outputHeight);

          const baseWidth = img.naturalWidth || outputWidth;
          const baseHeight = img.naturalHeight || outputHeight;
          const scaleX = outputWidth / baseWidth;
          const scaleY = outputHeight / baseHeight;
          const scale = (scaleX + scaleY) / 2;
          const layout = getImageLayout();
          const baseViewScale = layout ? (layout.scaleX + layout.scaleY) / 2 : (state.workflow.visualSelectionViewScale || 1);
          const displayScale = Math.max(0.0001, baseViewScale * state.canvas.zoom);
          const selectionStrokeScreen = Math.max(1.5, 2.4 / state.canvas.zoom);
          const brushOutlineScreen = Math.max(1.5, 2.6 / state.canvas.zoom);
          const selectionStrokeImage = selectionStrokeScreen / displayScale;
          const brushOutlineImage = brushOutlineScreen / displayScale;
          const selectionFill = 'rgba(56, 189, 248, 0.14)';
          const selectionStroke = 'rgba(56, 189, 248, 0.6)';
          const brushFill = 'rgba(56, 189, 248, 0.14)';
          const brushOutline = 'rgba(56, 189, 248, 0.6)';
          const fallbackBrushSize = getImageBrushSize();

          const mapPoint = (point: CanvasPoint) => ({
            x: point.x * scaleX,
            y: point.y * scaleY,
          });

          const brushShapes = shapes.filter((shape) => shape.type === 'brush');
          const otherShapes = shapes.filter((shape) => shape.type !== 'brush');

          ctx.save();
          ctx.fillStyle = selectionFill;
          ctx.strokeStyle = selectionStroke;
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';

          otherShapes.forEach((shape) => {
            if (shape.type === 'rect') {
              const x = Math.min(shape.start.x, shape.end.x);
              const y = Math.min(shape.start.y, shape.end.y);
              const w = Math.abs(shape.end.x - shape.start.x);
              const h = Math.abs(shape.end.y - shape.start.y);
              if (w > 0 && h > 0) {
                const start = mapPoint({ x, y });
                const end = mapPoint({ x: x + w, y: y + h });
                ctx.fillRect(start.x, start.y, end.x - start.x, end.y - start.y);
                ctx.lineWidth = selectionStrokeImage;
                ctx.strokeRect(start.x, start.y, end.x - start.x, end.y - start.y);
              }
              return;
            }

            if (shape.type === 'lasso') {
              if (shape.points.length < 2) return;
              ctx.beginPath();
              const mapped = shape.points.map(mapPoint);
              ctx.moveTo(mapped[0].x, mapped[0].y);
              mapped.slice(1).forEach((point) => ctx.lineTo(point.x, point.y));
              ctx.closePath();
              ctx.fill();
              ctx.lineWidth = selectionStrokeImage;
              ctx.stroke();
            }
          });

          ctx.restore();

          if (brushShapes.length > 0) {
            const maskCanvas = document.createElement('canvas');
            maskCanvas.width = outputWidth;
            maskCanvas.height = outputHeight;
            const maskCtx = maskCanvas.getContext('2d');

            if (maskCtx) {
              maskCtx.strokeStyle = '#fff';
              maskCtx.lineJoin = 'round';
              maskCtx.lineCap = 'round';
              brushShapes.forEach((shape) => {
                if (shape.type !== 'brush' || shape.points.length < 2) return;
                const brushSize = (shape.brushSize || fallbackBrushSize) * scale;
                maskCtx.lineWidth = brushSize;
                maskCtx.beginPath();
                const mapped = shape.points.map(mapPoint);
                maskCtx.moveTo(mapped[0].x, mapped[0].y);
                mapped.slice(1).forEach((point) => maskCtx.lineTo(point.x, point.y));
                maskCtx.stroke();
              });
            }

            const fillCanvas = document.createElement('canvas');
            fillCanvas.width = outputWidth;
            fillCanvas.height = outputHeight;
            const fillCtx = fillCanvas.getContext('2d');
            if (fillCtx) {
              fillCtx.drawImage(maskCanvas, 0, 0);
              fillCtx.globalCompositeOperation = 'source-in';
              fillCtx.fillStyle = brushFill;
              fillCtx.fillRect(0, 0, outputWidth, outputHeight);
              ctx.drawImage(fillCanvas, 0, 0);
            }

            const outlineCanvas = document.createElement('canvas');
            outlineCanvas.width = outputWidth;
            outlineCanvas.height = outputHeight;
            const outlineCtx = outlineCanvas.getContext('2d');
            if (outlineCtx) {
              const outlineWidth = brushOutlineImage;

              outlineCtx.drawImage(maskCanvas, 0, 0);
              outlineCtx.globalCompositeOperation = 'source-out';
              outlineCtx.strokeStyle = brushOutline;
              outlineCtx.lineJoin = 'round';
              outlineCtx.lineCap = 'round';

              brushShapes.forEach((shape) => {
                if (shape.type !== 'brush' || shape.points.length < 2) return;
                const brushSize = (shape.brushSize || fallbackBrushSize) * scale;
                outlineCtx.lineWidth = brushSize + outlineWidth * 2;
                outlineCtx.beginPath();
                const mapped = shape.points.map(mapPoint);
                outlineCtx.moveTo(mapped[0].x, mapped[0].y);
                mapped.slice(1).forEach((point) => outlineCtx.lineTo(point.x, point.y));
                outlineCtx.stroke();
              });

              outlineCtx.globalCompositeOperation = 'destination-out';
              outlineCtx.drawImage(maskCanvas, 0, 0);
              ctx.drawImage(outlineCanvas, 0, 0);
            }
          }

          resolve({ dataUrl: canvas.toDataURL('image/png'), width: outputWidth, height: outputHeight });
        };
        img.onerror = () => resolve(null);
        img.src = imageSrc;
      });
    },
    [getImageBrushSize, getImageLayout, state.canvas.zoom, state.workflow.visualSelectionViewScale]
  );

  const getSelectionPoint = useCallback((e: CanvasPointerEvent, clamp = false) => {
    const layer = selectionLayerRef.current;
    if (!layer) return null;
    const layout = getImageLayout();
    if (!layout) return null;

    const rect = layer.getBoundingClientRect();
    selectionLayerRectRef.current = rect;

    const layerWidth = layer.offsetWidth || layout.width + layout.offsetX * 2;
    const layerHeight = layer.offsetHeight || layout.height + layout.offsetY * 2;
    const screenScaleX = layerWidth > 0 ? rect.width / layerWidth : state.canvas.zoom;
    const screenScaleY = layerHeight > 0 ? rect.height / layerHeight : state.canvas.zoom;
    const imageLeft = rect.left + layout.offsetX * screenScaleX;
    const imageTop = rect.top + layout.offsetY * screenScaleY;
    const imageScaleX = layout.scaleX * screenScaleX;
    const imageScaleY = layout.scaleY * screenScaleY;
    if (imageScaleX <= 0 || imageScaleY <= 0) return null;

    const localX = (e.clientX - imageLeft) / imageScaleX;
    const localY = (e.clientY - imageTop) / imageScaleY;
    const within =
      localX >= 0 &&
      localX <= layout.naturalWidth &&
      localY >= 0 &&
      localY <= layout.naturalHeight;
    if (!clamp && !within) return null;
    const clampedX = Math.min(Math.max(localX, 0), layout.naturalWidth);
    const clampedY = Math.min(Math.max(localY, 0), layout.naturalHeight);

    return {
      x: clampedX,
      y: clampedY,
    };
  }, [getImageLayout, state.canvas.zoom]);

  const updateBrushPreview = useCallback((e: CanvasPointerEvent, clamp = false) => {
    if (!state.uploadedImage || !isSelectTool || selectionMode !== 'brush') {
      setBrushPreviewPoint(null);
      return;
    }

    const point = getSelectionPoint(e, clamp);
    setBrushPreviewPoint((prev) => {
      if (!point) return prev ? null : prev;
      if (prev && Math.hypot(point.x - prev.x, point.y - prev.y) < 0.25) return prev;
      return point;
    });
  }, [getSelectionPoint, isSelectTool, selectionMode, state.uploadedImage]);

  const startSelection = useCallback((e: CanvasPointerEvent) => {
    if (!state.uploadedImage || e.button !== 0) return;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    pendingPointRef.current = null;
    selectionPreviewLastPointRef.current = null;
    selectionFullPointsRef.current = [];
    lastPointRef.current = null;
    const point = getSelectionPoint(e);
    if (!point) return;
    if (selectionMode === 'brush') {
      setBrushPreviewPoint(point);
    }
    if (selectionMode === 'adjust') {
      const target = getSelectionAdjustTargetAtPoint(point, state.workflow.visualSelections);
      if (!target) return;
      const originalShape = state.workflow.visualSelections.find((shape) => shape.id === target.shapeId);
      if (!originalShape) return;
      const originalPolygon = getShapeAdjustPolygon(originalShape);
      let edgeAnchorPoint: CanvasPoint | null = null;
      if (target.type === 'edge' && originalPolygon && originalPolygon.length >= 2) {
        const start = originalPolygon[target.edgeStartIndex];
        const end = originalPolygon[(target.edgeStartIndex + 1) % originalPolygon.length];
        edgeAnchorPoint = projectPointOntoSegment(point, start, end);
      }
      selectionAdjustDragRef.current = {
        target,
        startPoint: point,
        originalSelections: state.workflow.visualSelections,
        originalUndoStack: state.workflow.visualSelectionUndoStack,
        originalRedoStack: state.workflow.visualSelectionRedoStack,
        originalShape,
        originalPolygon: originalPolygon ? originalPolygon.map((item) => ({ ...item })) : null,
        edgeAnchorPoint,
        undoApplied: false,
      };
      setSelectionAdjustHandle(target);
      setSelectionInProgress(true);
      return;
    }
    if (selectionMode === 'erase') {
      resetEraseState();
      setSelectionInProgress(true);
      applySelectionEraseAtPoint(point);
      return;
    }
    const drawMode = selectionMode === 'ai' ? 'rect' : selectionMode;

    setSelectionInProgress(true);

    if (drawMode === 'rect') {
      updateActiveSelection({ id: 'active', type: 'rect', start: point, end: point });
      return;
    }

    const type = drawMode === 'lasso' ? 'lasso' : 'brush';
    lastPointRef.current = point;
    selectionPreviewLastPointRef.current = point;
    selectionFullPointsRef.current = [point];
    if (type === 'brush') {
      const layout = getImageLayout();
      const scale = layout ? (layout.scaleX + layout.scaleY) / 2 : 1;
      const imageBrushSize = scale > 0
        ? state.workflow.visualSelection.brushSize / (scale * state.canvas.zoom)
        : state.workflow.visualSelection.brushSize;
      updateActiveSelection({
        id: 'active',
        type,
        points: [point],
        brushSize: imageBrushSize,
      });
    } else {
      updateActiveSelection({ id: 'active', type, points: [point] });
    }
  }, [
    applySelectionEraseAtPoint,
    getSelectionAdjustTargetAtPoint,
    getImageLayout,
    getShapeAdjustPolygon,
    getSelectionPoint,
    projectPointOntoSegment,
    resetEraseState,
    selectionMode,
    setSelectionInProgress,
    state.canvas.zoom,
    state.uploadedImage,
    state.workflow.visualSelection.brushSize,
    state.workflow.visualSelectionRedoStack,
    state.workflow.visualSelectionUndoStack,
    state.workflow.visualSelections,
    updateActiveSelection
  ]);

  const startBoundarySelection = useCallback((e: CanvasPointerEvent) => {
    if (!state.uploadedImage || e.button !== 0) return;
    if (boundaryRafRef.current !== null) {
      cancelAnimationFrame(boundaryRafRef.current);
      boundaryRafRef.current = null;
    }
    boundaryPendingPointRef.current = null;
    const point = getSelectionPoint(e);
    if (!point) return;
    setBoundarySelectionInProgress(true);
    boundaryLastPointRef.current = point;
    boundaryPreviewLastPointRef.current = point;
    boundaryFullPointsRef.current = [point];
    updateActiveBoundary([point]);
  }, [getSelectionPoint, setBoundarySelectionInProgress, state.uploadedImage, updateActiveBoundary]);

  const updateSelectionPath = useCallback((e: CanvasPointerEvent) => {
    const point = getSelectionPoint(e, true);
    if (!point) return;
    if (selectionMode === 'brush') {
      setBrushPreviewPoint(point);
    }
    pendingPointRef.current = point;
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const latestPoint = pendingPointRef.current;
      pendingPointRef.current = null;
      if (!latestPoint) return;

      if (selectionMode === 'adjust') {
        const drag = selectionAdjustDragRef.current;
        if (!drag) return;
        const dx = latestPoint.x - drag.startPoint.x;
        const dy = latestPoint.y - drag.startPoint.y;
        let nextShape: SelectionShape | null = null;

        if (drag.target.type === 'move') {
          const constrained = getMoveDeltaWithinImage(drag.originalShape, dx, dy);
          const movedDistance = Math.hypot(constrained.dx, constrained.dy);
          if (movedDistance < 0.05) return;
          nextShape = translateSelectionShape(drag.originalShape, constrained.dx, constrained.dy);
        } else {
          const originalPolygon = drag.originalPolygon;
          if (!originalPolygon || originalPolygon.length < 2) return;
          if (drag.target.type === 'vertex') {
            const originalPoint = originalPolygon[drag.target.vertexIndex];
            if (!originalPoint) return;
            const movedPoint = clampPointToImage({
              x: originalPoint.x + dx,
              y: originalPoint.y + dy,
            });
            if (Math.hypot(movedPoint.x - originalPoint.x, movedPoint.y - originalPoint.y) < 0.05) return;
            const nextPolygon = originalPolygon.map((item) => ({ ...item }));
            nextPolygon[drag.target.vertexIndex] = movedPoint;
            nextShape = buildAdjustedShapeFromPolygon(drag.originalShape, nextPolygon);
          } else {
            const edgeStartIndex = drag.target.edgeStartIndex;
            const edgeEndIndex = (edgeStartIndex + 1) % originalPolygon.length;
            const edgeStart = originalPolygon[edgeStartIndex];
            const edgeEnd = originalPolygon[edgeEndIndex];
            if (!edgeStart || !edgeEnd) return;
            const anchorPoint =
              drag.edgeAnchorPoint || projectPointOntoSegment(drag.startPoint, edgeStart, edgeEnd);
            const movedPoint = clampPointToImage({
              x: anchorPoint.x + dx,
              y: anchorPoint.y + dy,
            });
            if (Math.hypot(movedPoint.x - anchorPoint.x, movedPoint.y - anchorPoint.y) < 0.05) return;
            const nextPolygon = [
              ...originalPolygon.slice(0, edgeStartIndex + 1),
              movedPoint,
              ...originalPolygon.slice(edgeStartIndex + 1),
            ];
            nextShape = buildAdjustedShapeFromPolygon(drag.originalShape, nextPolygon);
          }
        }

        if (!nextShape) return;
        const nextSelections = replaceSelectionShape(drag.originalSelections, drag.target.shapeId, nextShape);
        const payload: any = {
          visualSelections: nextSelections,
          visualSelectionRedoStack: [],
        };
        if (!drag.undoApplied) {
          payload.visualSelectionUndoStack = [...drag.originalUndoStack, drag.originalSelections];
        }
        dispatch({
          type: 'UPDATE_WORKFLOW',
          payload,
        });
        drag.undoApplied = true;
        return;
      }

      if (selectionMode === 'erase') {
        applySelectionEraseAtPoint(latestPoint);
        return;
      }

      const current = activeSelectionRef.current;
      if (!current) return;
      if (current.type === 'rect') {
        updateActiveSelection((prev) => (prev && prev.type === 'rect' ? { ...prev, end: latestPoint } : prev));
        return;
      }

      const lastFull = lastPointRef.current;
      const fullMin = minPointDistanceRef.current;
      if (!lastFull || Math.hypot(latestPoint.x - lastFull.x, latestPoint.y - lastFull.y) >= fullMin) {
        lastPointRef.current = latestPoint;
        if (selectionFullPointsRef.current.length === 0) {
          selectionFullPointsRef.current = [latestPoint];
        } else {
          selectionFullPointsRef.current.push(latestPoint);
        }
      }

      const lastPreview = selectionPreviewLastPointRef.current;
      const previewMin = selectionPreviewMinPointDistanceRef.current;
      if (!lastPreview || Math.hypot(latestPoint.x - lastPreview.x, latestPoint.y - lastPreview.y) >= previewMin) {
        selectionPreviewLastPointRef.current = latestPoint;
        updateActiveSelection((prev) => {
          if (!prev || prev.type === 'rect') return prev;
          return { ...prev, points: [...prev.points, latestPoint] };
        });
      }
    });
  }, [
    applySelectionEraseAtPoint,
    buildAdjustedShapeFromPolygon,
    clampPointToImage,
    dispatch,
    getMoveDeltaWithinImage,
    getSelectionPoint,
    projectPointOntoSegment,
    replaceSelectionShape,
    selectionMode,
    translateSelectionShape,
    updateActiveSelection
  ]);

  const updateBoundaryPath = useCallback((e: CanvasPointerEvent) => {
    const point = getSelectionPoint(e, true);
    if (!point) return;
    boundaryPendingPointRef.current = point;
    if (boundaryRafRef.current !== null) return;
    boundaryRafRef.current = requestAnimationFrame(() => {
      boundaryRafRef.current = null;
      const latestPoint = boundaryPendingPointRef.current;
      boundaryPendingPointRef.current = null;
      if (!latestPoint) return;
      const lastFull = boundaryLastPointRef.current;
      const fullMin = boundaryMinPointDistanceRef.current;
      if (!lastFull || Math.hypot(latestPoint.x - lastFull.x, latestPoint.y - lastFull.y) >= fullMin) {
        boundaryLastPointRef.current = latestPoint;
        if (boundaryFullPointsRef.current.length === 0) {
          boundaryFullPointsRef.current = [latestPoint];
        } else {
          boundaryFullPointsRef.current.push(latestPoint);
        }
      }

      const lastPreview = boundaryPreviewLastPointRef.current;
      const previewMin = boundaryPreviewMinPointDistanceRef.current;
      if (!lastPreview || Math.hypot(latestPoint.x - lastPreview.x, latestPoint.y - lastPreview.y) >= previewMin) {
        boundaryPreviewLastPointRef.current = latestPoint;
        updateActiveBoundary((prev) => (prev ? [...prev, latestPoint] : [latestPoint]));
      }
    });
  }, [getSelectionPoint, updateActiveBoundary]);

  const finishSelection = useCallback((finalPointOverride?: CanvasPoint | null) => {
    setSelectionInProgress(false);
    const latestPendingPoint = finalPointOverride || pendingPointRef.current;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    pendingPointRef.current = null;
    if (latestPendingPoint) {
      if (selectionMode === 'erase') {
        applySelectionEraseAtPoint(latestPendingPoint);
      } else if (selectionMode !== 'adjust') {
        const current = activeSelectionRef.current;
        if (current?.type === 'rect') {
          activeSelectionRef.current = { ...current, end: latestPendingPoint };
          setActiveSelection(activeSelectionRef.current);
        } else if (current && current.type !== 'rect') {
          const lastFull = selectionFullPointsRef.current[selectionFullPointsRef.current.length - 1];
          const fullMin = minPointDistanceRef.current;
          if (!lastFull || Math.hypot(latestPendingPoint.x - lastFull.x, latestPendingPoint.y - lastFull.y) >= fullMin) {
            selectionFullPointsRef.current = [...selectionFullPointsRef.current, latestPendingPoint];
          }
        }
      }
    }
    lastPointRef.current = null;
    selectionPreviewLastPointRef.current = null;
    if (selectionMode === 'adjust') {
      selectionAdjustDragRef.current = null;
      setSelectionAdjustHandle(null);
      updateActiveSelection(null);
      selectionFullPointsRef.current = [];
      return;
    }
    if (selectionMode === 'erase') {
      resetEraseState();
      updateActiveSelection(null);
      selectionFullPointsRef.current = [];
      return;
    }

    const finalSelection = activeSelectionRef.current;
    if (finalSelection) {
      let candidate: SelectionShape = finalSelection;
      if (finalSelection.type !== 'rect') {
        const points = selectionFullPointsRef.current.length > 0
          ? selectionFullPointsRef.current
          : finalSelection.points;
        candidate = { ...finalSelection, points };
      }
      if (candidate.type === 'brush' && !candidate.brushSize) {
        candidate = { ...candidate, brushSize: getImageBrushSize() };
      }
      if (isUsableVisualSelection(candidate)) commitSelection(candidate);
    }
    selectionFullPointsRef.current = [];
    updateActiveSelection(null);
  }, [applySelectionEraseAtPoint, commitSelection, getImageBrushSize, resetEraseState, selectionMode, setSelectionInProgress, updateActiveSelection]);

  const finishBoundarySelection = useCallback(() => {
    setBoundarySelectionInProgress(false);
    const latestPendingPoint = boundaryPendingPointRef.current;
    if (boundaryRafRef.current !== null) {
      cancelAnimationFrame(boundaryRafRef.current);
      boundaryRafRef.current = null;
    }
    boundaryPendingPointRef.current = null;
    if (latestPendingPoint) {
      const lastFull = boundaryFullPointsRef.current[boundaryFullPointsRef.current.length - 1];
      const fullMin = boundaryMinPointDistanceRef.current;
      if (!lastFull || Math.hypot(latestPendingPoint.x - lastFull.x, latestPendingPoint.y - lastFull.y) >= fullMin) {
        boundaryFullPointsRef.current = [...boundaryFullPointsRef.current, latestPendingPoint];
      }
    }
    boundaryLastPointRef.current = null;
    boundaryPreviewLastPointRef.current = null;
    const finalBoundary = boundaryFullPointsRef.current.length > 2
      ? boundaryFullPointsRef.current
      : activeBoundaryRef.current;
    if (finalBoundary && finalBoundary.length > 2) {
      commitBoundary(finalBoundary);
    }
    boundaryFullPointsRef.current = [];
    updateActiveBoundary(null);
  }, [commitBoundary, setBoundarySelectionInProgress, updateActiveBoundary]);

  const cancelSelectionGesture = useCallback(() => {
    setSelectionInProgress(false);
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }

    const adjustDrag = selectionAdjustDragRef.current;
    if (adjustDrag?.undoApplied) {
      dispatch({
        type: 'UPDATE_WORKFLOW',
        payload: {
          visualSelections: adjustDrag.originalSelections,
          visualSelectionUndoStack: adjustDrag.originalUndoStack,
          visualSelectionRedoStack: adjustDrag.originalRedoStack,
        },
      });
    } else {
      const eraseSnapshot = eraseUndoSnapshotRef.current;
      const eraseOriginalUndoStack = eraseOriginalUndoStackRef.current;
      const eraseOriginalRedoStack = eraseOriginalRedoStackRef.current;
      if (
        eraseUndoAppliedRef.current &&
        eraseSnapshot &&
        eraseOriginalUndoStack &&
        eraseOriginalRedoStack
      ) {
        dispatch({
          type: 'UPDATE_WORKFLOW',
          payload: {
            visualSelections: eraseSnapshot,
            visualSelectionUndoStack: eraseOriginalUndoStack,
            visualSelectionRedoStack: eraseOriginalRedoStack,
          },
        });
      }
    }

    pendingPointRef.current = null;
    lastPointRef.current = null;
    selectionPreviewLastPointRef.current = null;
    selectionFullPointsRef.current = [];
    selectionAdjustDragRef.current = null;
    setSelectionAdjustHandle(null);
    setBrushPreviewPoint(null);
    resetEraseState();
    updateActiveSelection(null);
  }, [dispatch, resetEraseState, setSelectionInProgress, updateActiveSelection]);

  const cancelBoundaryGesture = useCallback(() => {
    setBoundarySelectionInProgress(false);
    if (boundaryRafRef.current !== null) {
      cancelAnimationFrame(boundaryRafRef.current);
      boundaryRafRef.current = null;
    }
    boundaryPendingPointRef.current = null;
    boundaryLastPointRef.current = null;
    boundaryPreviewLastPointRef.current = null;
    boundaryFullPointsRef.current = [];
    updateActiveBoundary(null);
  }, [setBoundarySelectionInProgress, updateActiveBoundary]);

  const handleFitToScreen = useCallback((e?: React.MouseEvent) => {
     if (e) {
        e.preventDefault();
        e.stopPropagation();
     }
     dispatch({ type: 'SET_CANVAS_PAN', payload: { x: 0, y: 0 } });
     dispatch({ type: 'SET_CANVAS_ZOOM', payload: 1 }); 
  }, [dispatch]);

  const handleClearImage = useCallback((e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (!state.uploadedImage) return;
    setShowClearConfirm(true);
  }, [state.uploadedImage]);

  const handleConfirmClearImage = useCallback(() => {
    dispatch({ type: 'CLEAR_CANVAS' });
    setShowClearConfirm(false);
  }, [dispatch]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (isGenerateText) return;
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (ev) => {
        const dataUrl = ev.target?.result as string;
        dispatch({ type: 'SET_IMAGE', payload: dataUrl });
        // For source-locked modes, only set sourceImage if not already set
        const sourceLockedModes = ['render-3d', 'scene-compose', 'render-cad', 'render-sketch', 'masterplan', 'exploded', 'section', 'angle-change', 'multi-angle', 'img-to-cad'];
        const isSourceLocked = sourceLockedModes.includes(state.mode);
        if (!isSourceLocked || !state.sourceImage) {
          dispatch({ type: 'SET_SOURCE_IMAGE', payload: dataUrl });
        }
        handleFitToScreen();
      };
      reader.readAsDataURL(file);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    if (isGenerateText) return;
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file && file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = (ev) => {
        const dataUrl = ev.target?.result as string;
        dispatch({ type: 'SET_IMAGE', payload: dataUrl });
        // For source-locked modes, only set sourceImage if not already set
        const sourceLockedModes = ['render-3d', 'scene-compose', 'render-cad', 'render-sketch', 'masterplan', 'exploded', 'section', 'angle-change', 'multi-angle', 'img-to-cad'];
        const isSourceLocked = sourceLockedModes.includes(state.mode);
        if (!isSourceLocked || !state.sourceImage) {
          dispatch({ type: 'SET_SOURCE_IMAGE', payload: dataUrl });
        }
        handleFitToScreen();
      };
      reader.readAsDataURL(file);
    }
  };

  const handleZoom = (delta: number) => {
    const newZoom = Math.max(0.1, Math.min(8, state.canvas.zoom * (1 - delta * 0.1)));
    dispatch({ type: 'SET_CANVAS_ZOOM', payload: newZoom });
  };

  const handleWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
       e.preventDefault();
       handleZoom(e.deltaY * 0.01);
    } else {
       handleZoom(e.deltaY * 0.005);
    }
  };

  const startPan = (e: CanvasPointerEvent) => {
    if (!state.uploadedImage) return;
    setIsPanning(true);
    setPanStart({ x: e.clientX - state.canvas.pan.x, y: e.clientY - state.canvas.pan.y });
  };

  const updatePan = (e: CanvasPointerEvent) => {
    if (!isPanning) return;
    const newPan = { x: e.clientX - panStart.x, y: e.clientY - panStart.y };
    dispatch({ type: 'SET_CANVAS_PAN', payload: newPan });
  };

  const endPan = () => {
    setIsPanning(false);
  };

  const handleSceneComposePlacement = useCallback((e: CanvasPointerEvent) => {
    if (!isSceneCompose || !sceneComposeActivePlacementId || e.button !== 0) return;
    const point = getSelectionPoint(e);
    const layout = getImageLayout();
    if (!point || !layout || layout.naturalWidth <= 0 || layout.naturalHeight <= 0) return;

    const x = Math.min(Math.max(point.x / layout.naturalWidth, 0), 1);
    const y = Math.min(Math.max(point.y / layout.naturalHeight, 0), 1);

    dispatch({
      type: 'UPDATE_WORKFLOW',
      payload: {
        sceneInsertionReferences: sceneComposeReferences.map((reference) => (
          reference.id === sceneComposeActivePlacementId
            ? { ...reference, placement: { x, y } }
            : reference
        )),
        sceneComposeActivePlacementId: null,
      },
    });
  }, [
    dispatch,
    getImageLayout,
    getSelectionPoint,
    isSceneCompose,
    sceneComposeActivePlacementId,
    sceneComposeReferences,
  ]);

  const handleLightingPointPlacement = useCallback((e: CanvasPointerEvent) => {
    const point = getSelectionPoint(e);
    const layout = getImageLayout();
    if (!point || !layout || layout.naturalWidth <= 0 || layout.naturalHeight <= 0) return;
    const x = Math.min(Math.max(point.x / layout.naturalWidth, 0), 1);
    const y = Math.min(Math.max(point.y / layout.naturalHeight, 0), 1);
    // Clicking an existing marker removes it; anywhere else adds one.
    const hit = lightingSourcePoints.find((existing) =>
      Math.hypot((existing.x - x) * layout.width, (existing.y - y) * layout.height) < 16
    );
    dispatch({
      type: 'UPDATE_WORKFLOW',
      payload: {
        visualLighting: {
          ...state.workflow.visualLighting,
          sourcePoints: hit
            ? lightingSourcePoints.filter((existing) => existing.id !== hit.id)
            : [...lightingSourcePoints, { id: `light-${Date.now()}`, x, y }],
        },
      },
    });
  }, [dispatch, getImageLayout, getSelectionPoint, lightingSourcePoints, state.workflow.visualLighting]);

  const updateSelectionAdjustHover = useCallback((e: CanvasPointerEvent) => {
    const point = getSelectionPoint(e);
    if (!point) {
      setSelectionAdjustHandle(null);
      return;
    }
    setSelectionAdjustHandle(getSelectionAdjustTargetAtPoint(point, state.workflow.visualSelections));
  }, [
    getSelectionAdjustTargetAtPoint,
    getSelectionPoint,
    state.workflow.visualSelections
  ]);

  const handleCanvasPointerDown = (e: CanvasPointerEvent) => {
    if (!state.uploadedImage || !e.isPrimary || e.button !== 0) return;
    if (state.isGenerating || state.workflow.visualAutoSelecting) return;
    if (activeCanvasPointerIdRef.current !== null) return;
    const target = e.target as HTMLElement;
    if (target.closest('button, input, textarea, select, a, [role="button"]')) return;

    activeCanvasPointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    e.preventDefault();

    if (isSceneComposePlacementArmed) {
      handleSceneComposePlacement(e);
      return;
    }
    if (isLightingPointMode) {
      handleLightingPointPlacement(e);
      return;
    }
    if (isBoundaryTool) {
      startBoundarySelection(e);
      return;
    }
    if (isSelectTool) {
      startSelection(e);
      return;
    }
    startPan(e);
  };

  const handleCanvasPointerMove = (e: CanvasPointerEvent) => {
    if (!e.isPrimary) return;
    const activePointerId = activeCanvasPointerIdRef.current;
    if (activePointerId !== null && e.pointerId !== activePointerId) return;
    if (activePointerId === null && e.pointerType === 'touch') return;
    if (activePointerId !== null) e.preventDefault();

    if (isSceneComposePlacementArmed) return;
    if (isBoundaryTool) {
      if (isBoundarySelectingRef.current) updateBoundaryPath(e);
      return;
    }
    if (isSelectTool) {
      if (isSelectingRef.current) {
        updateSelectionPath(e);
      } else if (selectionMode === 'adjust') {
        updateSelectionAdjustHover(e);
      } else if (selectionMode === 'brush') {
        updateBrushPreview(e);
      }
      return;
    }
    updatePan(e);
  };

  const finishCanvasPointer = (e: CanvasPointerEvent) => {
    if (activeCanvasPointerIdRef.current !== e.pointerId) return;
    const finalPoint = isSelectingRef.current
      ? getSelectionPoint(e, true)
      : null;

    // Clear before release because lostpointercapture may fire synchronously.
    activeCanvasPointerIdRef.current = null;
    if (isBoundarySelectingRef.current) finishBoundarySelection();
    if (isSelectingRef.current) finishSelection(finalPoint);
    if (selectionMode === 'adjust') setSelectionAdjustHandle(null);
    endPan();

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
  };

  const cancelCanvasPointer = (e: CanvasPointerEvent) => {
    if (activeCanvasPointerIdRef.current !== e.pointerId) return;

    // A canceled gesture is not a commit. Roll back any eager adjust/erase
    // mutations and discard draw previews before releasing capture.
    activeCanvasPointerIdRef.current = null;
    if (isBoundarySelectingRef.current) cancelBoundaryGesture();
    if (isSelectingRef.current) cancelSelectionGesture();
    setSelectionAdjustHandle(null);
    endPan();

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
  };

  const handleCanvasPointerUp = (e: CanvasPointerEvent) => finishCanvasPointer(e);
  const handleCanvasPointerCancel = (e: CanvasPointerEvent) => cancelCanvasPointer(e);
  const handleCanvasLostPointerCapture = (e: CanvasPointerEvent) => cancelCanvasPointer(e);
  const handleCanvasPointerLeave = () => {
    if (activeCanvasPointerIdRef.current !== null) return;
    setBrushPreviewPoint(null);
    if (selectionMode === 'adjust') setSelectionAdjustHandle(null);
  };

  // Video control helpers
  const formatTime = (seconds: number) => {
    if (!seconds || isNaN(seconds)) return '0:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const handleVideoPlayPause = useCallback(() => {
    if (!videoRef.current) return;
    if (isPlaying) {
      videoRef.current.pause();
    } else {
      videoRef.current.play().catch(() => {
        setIsPlaying(false);
      });
    }
  }, [isPlaying]);

  const handleVideoTimeUpdate = useCallback(() => {
    if (!videoRef.current) return;
    dispatch({
      type: 'UPDATE_VIDEO_TIMELINE',
      payload: { currentTime: videoRef.current.currentTime }
    });
  }, [dispatch]);

  const handleVideoLoadedMetadata = useCallback(() => {
    if (!videoRef.current) return;
    dispatch({
      type: 'UPDATE_VIDEO_TIMELINE',
      payload: { duration: videoRef.current.duration }
    });
    // Initialize volume
    videoRef.current.volume = volume;
    videoRef.current.muted = isMuted;
  }, [dispatch, volume, isMuted]);

  const handleTimelineSeek = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const time = parseFloat(e.target.value);
    if (videoRef.current) {
      videoRef.current.currentTime = time;
    }
    dispatch({
      type: 'UPDATE_VIDEO_TIMELINE',
      payload: { currentTime: time }
    });
  }, [dispatch]);

  const handleToggleMute = useCallback(() => {
    if (!videoRef.current) return;
    const newMutedState = !isMuted;
    setIsMuted(newMutedState);
    videoRef.current.muted = newMutedState;
    if (newMutedState) {
      videoRef.current.volume = 0;
    } else {
      videoRef.current.volume = volume;
    }
  }, [isMuted, volume]);

  const handleVolumeChange = useCallback((newVolume: number) => {
    if (!videoRef.current) return;
    setVolume(newVolume);
    videoRef.current.volume = newVolume;
    if (newVolume === 0) {
      setIsMuted(true);
      videoRef.current.muted = true;
    } else if (isMuted) {
      setIsMuted(false);
      videoRef.current.muted = false;
    }
  }, [isMuted]);

  const handleVideoDownload = useCallback(() => {
    const videoUrl = state.workflow.videoState.generatedVideoUrl;
    if (!videoUrl) return;
    const a = document.createElement('a');
    a.href = videoUrl;
    a.download = `video-${Date.now()}.mp4`;
    a.click();
  }, [state.workflow.videoState.generatedVideoUrl]);

  // Reset play state when a new video loads
  useEffect(() => {
    setIsPlaying(false);
  }, [state.workflow.videoState.generatedVideoUrl]);

  // The generating overlay blurs and covers the canvas, which puts the player
  // controls out of reach — pause anything still playing underneath it so a
  // previous clip cannot keep running through the next generation.
  useEffect(() => {
    if (!state.isGenerating && !showVisualAutoSelecting) return;
    videoRef.current?.pause();
  }, [state.isGenerating, showVisualAutoSelecting]);


  useEffect(() => {
    if (!state.uploadedImage || !isSelectTool || selectionMode !== 'brush') {
      setBrushPreviewPoint(null);
    }
  }, [isSelectTool, selectionMode, state.uploadedImage]);

  useEffect(() => {
    if (isSelectTool && selectionMode === 'lasso') return;
    if (!isSelectingRef.current || activeSelectionRef.current?.type !== 'lasso') return;
    setSelectionInProgress(false);
    updateActiveSelection(null);
    pendingPointRef.current = null;
    lastPointRef.current = null;
    selectionPreviewLastPointRef.current = null;
    selectionFullPointsRef.current = [];
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, [isSelectTool, selectionMode, setSelectionInProgress, updateActiveSelection]);

  useEffect(() => {
    if (!state.uploadedImage) {
      setSelectionInProgress(false);
      updateActiveSelection(null);
      updateActiveBoundary(null);
      pendingPointRef.current = null;
      lastPointRef.current = null;
      selectionPreviewLastPointRef.current = null;
      selectionFullPointsRef.current = [];
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (state.workflow.visualSelections.length > 0) {
        dispatch({
          type: 'UPDATE_WORKFLOW',
          payload: {
            visualSelections: [],
            visualSelectionUndoStack: [],
            visualSelectionRedoStack: [],
            visualSelectionMask: null,
            visualSelectionMaskSize: null,
            visualSelectionViewScale: null,
            visualSelectionComposite: null,
            visualSelectionCompositeSize: null,
          },
        });
      }
    }
  }, [
    dispatch,
    setSelectionInProgress,
    state.uploadedImage,
    state.workflow.visualSelections.length,
    updateActiveBoundary,
    updateActiveSelection
  ]);

  useEffect(() => {
    if (!isMasterplan || state.workflow.mpBoundary.mode !== 'custom') {
      setBoundarySelectionInProgress(false);
      updateActiveBoundary(null);
      boundaryLastPointRef.current = null;
      boundaryPendingPointRef.current = null;
      boundaryPreviewLastPointRef.current = null;
      boundaryFullPointsRef.current = [];
      if (boundaryRafRef.current !== null) {
        cancelAnimationFrame(boundaryRafRef.current);
        boundaryRafRef.current = null;
      }
    }
  }, [isMasterplan, setBoundarySelectionInProgress, state.workflow.mpBoundary.mode, updateActiveBoundary]);

  useEffect(() => {
    if (!state.uploadedImage || state.workflow.visualSelections.length === 0) return;
    const img = imageRef.current;
    const maskSize = state.workflow.visualSelectionMaskSize;
    if (!img || !img.naturalWidth || !img.naturalHeight || !maskSize) return;
    if (maskSize.width === img.naturalWidth && maskSize.height === img.naturalHeight) return;
    if (selectionMigrationRef.current === state.uploadedImage) return;

    // Selection geometry is stored in source-image pixels, never in the
    // object-contain viewport. An intentional same-image rebase therefore uses
    // direct source-dimension scaling without letterbox offsets.
    const scaleX = img.naturalWidth / maskSize.width;
    const scaleY = img.naturalHeight / maskSize.height;
    const scale = (scaleX + scaleY) / 2;
    const clampPoint = (point: CanvasPoint) => ({
      x: Math.min(Math.max(point.x * scaleX, 0), img.naturalWidth),
      y: Math.min(Math.max(point.y * scaleY, 0), img.naturalHeight),
    });

    const migratedSelections = state.workflow.visualSelections.map((shape) => {
      if (shape.type === 'rect') {
        return {
          ...shape,
          start: clampPoint(shape.start),
          end: clampPoint(shape.end),
        };
      }
      if (shape.type === 'lasso') {
        return {
          ...shape,
          points: shape.points.map(clampPoint),
        };
      }
      return {
        ...shape,
        points: shape.points.map(clampPoint),
        brushSize: (shape.brushSize || state.workflow.visualSelection.brushSize) * scale,
      };
    });

    selectionMigrationRef.current = state.uploadedImage;
    dispatch({
      type: 'UPDATE_WORKFLOW',
      payload: {
        visualSelections: migratedSelections,
        visualSelectionMask: null,
        visualSelectionMaskSize: { width: img.naturalWidth, height: img.naturalHeight },
        visualSelectionComposite: null,
        visualSelectionCompositeSize: { width: img.naturalWidth, height: img.naturalHeight },
      },
    });
  }, [
    dispatch,
    imageVersion,
    state.uploadedImage,
    state.workflow.visualSelection.brushSize,
    state.workflow.visualSelectionMaskSize,
    state.workflow.visualSelections,
  ]);

  useEffect(() => {
    if (state.mode !== 'visual-edit') return;
    if (!state.uploadedImage || state.workflow.visualSelections.length === 0) {
      if (
        state.workflow.visualSelectionMask ||
        state.workflow.visualSelectionMaskSize ||
        state.workflow.visualSelectionComposite ||
        state.workflow.visualSelectionCompositeSize
      ) {
        dispatch({
          type: 'UPDATE_WORKFLOW',
          payload: {
            visualSelectionMask: null,
            visualSelectionMaskSize: null,
            visualSelectionComposite: null,
            visualSelectionCompositeSize: null,
          },
        });
      }
      return;
    }

    const mask = buildSelectionMask(state.workflow.visualSelections);
    if (!mask) return;
    const maskIsCurrent =
      state.workflow.visualSelectionMask === mask.dataUrl &&
      state.workflow.visualSelectionMaskSize?.width === mask.width &&
      state.workflow.visualSelectionMaskSize?.height === mask.height;
    const compositeIsCurrent =
      maskIsCurrent &&
      Boolean(state.workflow.visualSelectionComposite) &&
      state.workflow.visualSelectionCompositeSize?.width === mask.width &&
      state.workflow.visualSelectionCompositeSize?.height === mask.height;

    if (compositeIsCurrent) {
      return;
    }

    if (!maskIsCurrent) {
      dispatch({
        type: 'UPDATE_WORKFLOW',
        payload: {
          visualSelectionMask: mask.dataUrl,
          visualSelectionMaskSize: { width: mask.width, height: mask.height },
          visualSelectionComposite: null,
          visualSelectionCompositeSize: null,
        },
      });
    }

    let canceled = false;
    buildSelectionComposite(state.workflow.visualSelections, state.uploadedImage).then((composite) => {
      if (canceled || !composite) return;
      if (
        state.workflow.visualSelectionComposite === composite.dataUrl &&
        state.workflow.visualSelectionCompositeSize?.width === composite.width &&
        state.workflow.visualSelectionCompositeSize?.height === composite.height
      ) {
        return;
      }

      dispatch({
        type: 'UPDATE_WORKFLOW',
        payload: {
          visualSelectionComposite: composite.dataUrl,
          visualSelectionCompositeSize: { width: composite.width, height: composite.height },
        },
      });
    });

    return () => {
      canceled = true;
    };
  }, [
    buildSelectionMask,
    buildSelectionComposite,
    dispatch,
    imageVersion,
    state.mode,
    state.uploadedImage,
    state.workflow.visualSelectionMask,
    state.workflow.visualSelectionMaskSize,
    state.workflow.visualSelectionComposite,
    state.workflow.visualSelectionCompositeSize,
    state.workflow.visualSelections,
  ]);

  const transformStyle = {
     transform: `translate(${state.canvas.pan.x}px, ${state.canvas.pan.y}px) scale(${state.canvas.zoom})`,
     transition: isPanning ? 'none' : 'transform 0.1s cubic-bezier(0.2, 0, 0.2, 1)'
  };

  const currentImageLayout = getImageLayout();
  const selectionStroke = Math.max(1.5, 2.4 / state.canvas.zoom);
  const brushOutlineRadius = Math.max(1.5, 2.6 / state.canvas.zoom);
  const selectionColors = {
    fill: 'rgba(56, 189, 248, 0.14)',
    fillActive: 'rgba(56, 189, 248, 0.18)',
    stroke: 'rgba(56, 189, 248, 0.6)',
    strokeActive: 'rgba(56, 189, 248, 0.85)',
    brushFill: 'rgba(56, 189, 248, 0.14)',
    brushFillActive: 'rgba(56, 189, 248, 0.18)',
    brushOutline: 'rgba(56, 189, 248, 0.6)',
    brushPreviewFill: 'rgba(56, 189, 248, 0.10)',
    brushPreviewStroke: 'rgba(14, 165, 233, 0.92)',
  };
  const selectionShapes =
    state.mode === 'visual-edit'
      ? [...state.workflow.visualSelections, ...(activeSelection ? [activeSelection] : [])]
      : [];
  const selectionAdjustActiveShapeId = isSelectionAdjustMode
    ? (
      selectionAdjustDragRef.current?.target.shapeId ||
      selectionAdjustHandle?.shapeId ||
      [...state.workflow.visualSelections].reverse().find((shape) => Boolean(getShapeAdjustPolygon(shape)))?.id ||
      state.workflow.visualSelections[state.workflow.visualSelections.length - 1]?.id ||
      null
    )
    : null;
  const getSelectionAdjustCursor = (target: SelectionAdjustTarget | null) => {
    if (!target) return undefined;
    if (target.type === 'move') return isSelecting ? 'grabbing' : 'move';
    return isSelecting ? 'grabbing' : 'grab';
  };
  const canvasCursor = isSelectionAdjustMode ? getSelectionAdjustCursor(selectionAdjustHandle) : undefined;
  const boundaryPoints = isMasterplan
    ? (isBoundarySelecting && activeBoundary ? activeBoundary : state.workflow.mpBoundary.points)
    : [];
  const sceneComposePins = isSceneCompose
    ? sceneComposeReferences
      .map((reference, index) => ({ reference, index }))
      .filter(({ reference }) => Boolean(reference.placement))
    : [];
  const brushShapes = selectionShapes.filter((shape) => shape.type === 'brush');
  const otherShapes = selectionShapes.filter((shape) => shape.type !== 'brush');

  const mapPoint = (point: CanvasPoint) => {
    if (!currentImageLayout) return point;
    return {
      x: point.x * currentImageLayout.scaleX + currentImageLayout.offsetX,
      y: point.y * currentImageLayout.scaleY + currentImageLayout.offsetY,
    };
  };

  const getDisplayBrushSize = (size: number) => {
    if (!currentImageLayout) return size;
    const scale = (currentImageLayout.scaleX + currentImageLayout.scaleY) / 2;
    return Math.max(1, size * scale);
  };

  const renderBrushStroke = (shape: SelectionShape, stroke: string) => {
    if (shape.type !== 'brush' || !currentImageLayout || shape.points.length < 2) return null;
    const points = shape.points.map((point) => mapPoint(point));
    const strokeWidth = getDisplayBrushSize(shape.brushSize || getImageBrushSize());
    const pointString = points.map((point) => `${point.x},${point.y}`).join(' ');
    if (!pointString) return null;
    return (
      <polyline
        points={pointString}
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    );
  };

  const renderBrushPreview = () => {
    if (!currentImageLayout || !brushPreviewPoint || !isSelectTool || selectionMode !== 'brush') return null;
    const center = mapPoint(brushPreviewPoint);
    const radius = Math.max(2, getDisplayBrushSize(getImageBrushSize()) / 2);
    const dash = `${Math.max(1, 5 / state.canvas.zoom)} ${Math.max(1, 4 / state.canvas.zoom)}`;
    return (
      <g>
        <circle
          cx={center.x}
          cy={center.y}
          r={radius}
          fill={selectionColors.brushPreviewFill}
          stroke={selectionColors.brushPreviewStroke}
          strokeWidth={selectionStroke}
          strokeDasharray={dash}
        />
        <circle
          cx={center.x}
          cy={center.y}
          r={Math.max(1.4, 1.8 / state.canvas.zoom)}
          fill={selectionColors.brushPreviewStroke}
        />
      </g>
    );
  };

  const renderSelectionShape = (shape: SelectionShape, isActive: boolean) => {
    if (!currentImageLayout) return null;
    const stroke = isActive ? selectionColors.strokeActive : selectionColors.stroke;
    const fill = isActive ? selectionColors.fillActive : selectionColors.fill;
    const dash = isActive ? '6 4' : undefined;

    if (shape.type === 'rect') {
      const start = mapPoint(shape.start);
      const end = mapPoint(shape.end);
      const x = Math.min(start.x, end.x);
      const y = Math.min(start.y, end.y);
      const width = Math.abs(end.x - start.x);
      const height = Math.abs(end.y - start.y);
      return (
        <rect
          x={x}
          y={y}
          width={width}
          height={height}
          stroke={stroke}
          strokeWidth={selectionStroke}
          strokeDasharray={dash}
          fill={fill}
          rx={6}
        />
      );
    }

    if (shape.type === 'brush') return null;
    const mappedPoints = shape.points.map((point) => mapPoint(point));
    const pointString = mappedPoints.map((point) => `${point.x},${point.y}`).join(' ');
    if (!pointString) return null;

    return (
      <polygon
        points={pointString}
        stroke={stroke}
        strokeWidth={selectionStroke}
        strokeDasharray={dash}
        strokeLinejoin="round"
        fill={fill}
      />
    );
  };

  const renderSelectionAdjustHandles = () => {
    if (!currentImageLayout || !selectionAdjustActiveShapeId) return null;
    const shape = state.workflow.visualSelections.find((item) => item.id === selectionAdjustActiveShapeId);
    if (!shape) return null;
    const polygon = getShapeAdjustPolygon(shape);
    if (!polygon || polygon.length < 2) return null;
    const mappedPoints = polygon.map((point) => mapPoint(point));
    const pointString = mappedPoints.map((point) => `${point.x},${point.y}`).join(' ');
    if (!pointString) return null;

    const vertexRadius = Math.max(4.5, 5.4 / state.canvas.zoom);
    const edgeRadius = Math.max(3.2, 4.1 / state.canvas.zoom);
    const dragTarget = selectionAdjustDragRef.current?.target;
    const hoverTarget = selectionAdjustHandle;
    const isMoveActive =
      (dragTarget?.type === 'move' && dragTarget.shapeId === shape.id) ||
      (hoverTarget?.type === 'move' && hoverTarget.shapeId === shape.id);

    const edgeMidpoints = mappedPoints.map((start, index) => {
      const end = mappedPoints[(index + 1) % mappedPoints.length];
      return {
        index,
        x: (start.x + end.x) / 2,
        y: (start.y + end.y) / 2,
      };
    });

    return (
      <g>
        <polygon
          points={pointString}
          fill="none"
          stroke={isMoveActive ? 'rgba(2, 132, 199, 0.96)' : 'rgba(14, 165, 233, 0.86)'}
          strokeWidth={Math.max(selectionStroke, 2 / state.canvas.zoom)}
          strokeDasharray="6 4"
          strokeLinejoin="round"
        />
        {edgeMidpoints.map((edge) => {
          const active =
            (dragTarget?.type === 'edge' && dragTarget.shapeId === shape.id && dragTarget.edgeStartIndex === edge.index) ||
            (hoverTarget?.type === 'edge' && hoverTarget.shapeId === shape.id && hoverTarget.edgeStartIndex === edge.index);
          return (
            <circle
              key={`adjust-edge-${shape.id}-${edge.index}`}
              cx={edge.x}
              cy={edge.y}
              r={active ? edgeRadius * 1.2 : edgeRadius}
              fill={active ? '#0ea5e9' : 'rgba(255, 255, 255, 0.94)'}
              stroke="#0ea5e9"
              strokeWidth={Math.max(1.2, 1.5 / state.canvas.zoom)}
            />
          );
        })}
        {mappedPoints.map((point, index) => {
          const active =
            (dragTarget?.type === 'vertex' && dragTarget.shapeId === shape.id && dragTarget.vertexIndex === index) ||
            (hoverTarget?.type === 'vertex' && hoverTarget.shapeId === shape.id && hoverTarget.vertexIndex === index);
          return (
            <circle
              key={`adjust-vertex-${shape.id}-${index}`}
              cx={point.x}
              cy={point.y}
              r={active ? vertexRadius * 1.2 : vertexRadius}
              fill={active ? '#0284c7' : '#ffffff'}
              stroke="#0284c7"
              strokeWidth={Math.max(1.6, 2 / state.canvas.zoom)}
            />
          );
        })}
      </g>
    );
  };

  const renderBoundaryShape = () => {
    if (!currentImageLayout || boundaryPoints.length < 2) return null;
    const mappedPoints = boundaryPoints.map((point) => mapPoint(point));
    const pointString = mappedPoints.map((point) => `${point.x},${point.y}`).join(' ');
    if (!pointString) return null;
    const stroke = 'rgba(16, 185, 129, 0.85)';
    const fill = 'rgba(16, 185, 129, 0.16)';

    return (
      <polygon
        points={pointString}
        stroke={stroke}
        strokeWidth={selectionStroke}
        strokeLinejoin="round"
        fill={fill}
      />
    );
  };

  const renderLightingSourcePoints = () => {
    if (!currentImageLayout || lightingSourcePoints.length === 0) return null;
    return (
      <>
        {lightingSourcePoints.map((point, index) => {
          const cx = currentImageLayout.offsetX + point.x * currentImageLayout.width;
          const cy = currentImageLayout.offsetY + point.y * currentImageLayout.height;
          return (
            <g key={point.id} style={{ pointerEvents: 'none' }}>
              <circle cx={cx} cy={cy} r={22} fill="#fbbf24" opacity={0.18} />
              <circle cx={cx} cy={cy} r={12} fill="#f59e0b" stroke="white" strokeWidth={2.5} />
              <text x={cx} y={cy + 4} textAnchor="middle" fontSize={12} fontWeight={700} fill="white">{index + 1}</text>
            </g>
          );
        })}
      </>
    );
  };

  const renderSceneComposePins = () => {
    if (!currentImageLayout || sceneComposePins.length === 0) return null;
    const previewSize = 34;
    const previewPadding = 2;
    const previewGap = 18;

    return (
      <>
        {sceneComposePins.map(({ reference, index }) => {
          if (!reference.placement) return null;
          const pinX = currentImageLayout.offsetX + (Math.min(Math.max(reference.placement.x, 0), 1) * currentImageLayout.width);
          const pinY = currentImageLayout.offsetY + (Math.min(Math.max(reference.placement.y, 0), 1) * currentImageLayout.height);
          const pinColor = getSceneComposeMarkerColor(index);
          const isActivePin = sceneComposeActivePlacementId === reference.id;
          const isNearRightEdge = pinX > currentImageLayout.offsetX + currentImageLayout.width - (previewSize + previewGap + 8);
          const isNearTopEdge = pinY < currentImageLayout.offsetY + previewSize + previewGap;
          const previewX = pinX + (isNearRightEdge ? -(previewSize + previewGap) : previewGap);
          const previewY = pinY + (isNearTopEdge ? previewGap : -(previewSize + previewGap));
          const clipId = `scene-compose-pin-preview-${reference.id}`;

          return (
            <g key={`scene-compose-pin-${reference.id}`}>
              <line
                x1={pinX}
                y1={pinY}
                x2={previewX + previewSize / 2}
                y2={previewY + previewSize / 2}
                stroke={pinColor}
                strokeWidth={isActivePin ? 2.5 : 2}
                strokeLinecap="round"
                opacity={0.7}
              />
              <rect
                x={previewX}
                y={previewY}
                width={previewSize}
                height={previewSize}
                rx={9}
                fill="white"
                stroke={pinColor}
                strokeWidth={isActivePin ? 3 : 2}
              />
              <clipPath id={clipId} clipPathUnits="userSpaceOnUse">
                <rect
                  x={previewX + previewPadding}
                  y={previewY + previewPadding}
                  width={previewSize - previewPadding * 2}
                  height={previewSize - previewPadding * 2}
                  rx={7}
                />
              </clipPath>
              <image
                href={reference.image}
                x={previewX + previewPadding}
                y={previewY + previewPadding}
                width={previewSize - previewPadding * 2}
                height={previewSize - previewPadding * 2}
                preserveAspectRatio="xMidYMid slice"
                clipPath={`url(#${clipId})`}
              />
              <circle cx={pinX} cy={pinY} r={11} fill="rgba(15, 23, 42, 0.28)" />
              <circle cx={pinX} cy={pinY} r={9.5} fill={pinColor} stroke="white" strokeWidth={2.5} />
              <circle cx={pinX} cy={pinY} r={3.2} fill="white" />
            </g>
          );
        })}
      </>
    );
  };

  if (isFullscreen && state.uploadedImage) {
      return (
          <div className="fixed inset-0 z-[100] bg-background flex flex-col animate-fade-in">
              <div className="absolute top-4 right-4 z-50 flex gap-2">
                 <button 
                    onClick={() => setIsFullscreen(false)}
                    className="p-3 bg-surface-elevated/90 backdrop-blur rounded-full shadow-lg border border-border hover:bg-surface-sunken transition-all"
                    title={t('canvas.fullscreen.close')}
                 >
                    <X size={20} className="text-foreground" />
                 </button>
              </div>
              <div className="flex-1 overflow-hidden p-8 flex items-center justify-center bg-black/5">
                  <img 
                      src={state.uploadedImage} 
                      className="max-w-full max-h-full w-auto h-auto object-contain shadow-2xl rounded-sm"
                      onClick={() => setIsFullscreen(false)}
                      title={t('canvas.fullscreen.clickToClose')}
                  />
              </div>
          </div>
      );
  }

  return (
    <div className="flex-1 bg-[#F5F5F3] relative overflow-hidden flex flex-col h-full w-full">
      <div 
         ref={containerRef}
         className={cn(
            "flex-1 relative overflow-hidden h-full w-full select-none",
            isSelectTool || isBoundaryTool || isSceneComposePlacementArmed
              ? "cursor-crosshair"
              : isPanning
                ? "cursor-grabbing"
                : "cursor-grab"
         )}
         style={{
           ...(canvasCursor ? { cursor: canvasCursor } : {}),
           touchAction: state.uploadedImage ? 'none' : 'auto',
         }}
         onWheel={handleWheel}
         onPointerDown={handleCanvasPointerDown}
         onPointerMove={handleCanvasPointerMove}
         onPointerUp={handleCanvasPointerUp}
         onPointerCancel={handleCanvasPointerCancel}
         onLostPointerCapture={handleCanvasLostPointerCapture}
         onPointerLeave={handleCanvasPointerLeave}
      >
         <div className="absolute inset-0 opacity-[0.05] pointer-events-none z-0" 
            style={{ backgroundImage: 'radial-gradient(#000 1px, transparent 1px)', backgroundSize: '24px 24px' }} 
         />

         {state.uploadedImage && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={handleClearImage}
              className="absolute top-4 right-4 z-20 h-10 w-10 rounded-full border border-white/70 bg-white/90 text-foreground-secondary shadow-lg ring-1 ring-black/5 backdrop-blur-xl flex items-center justify-center transition-all hover:bg-red-50 hover:text-red-600 hover:border-red-200 hover:shadow-xl active:scale-95"
              title={t('topBar.clearImage')}
              aria-label={t('topBar.clearImage')}
            >
              <Trash2 size={16} />
            </button>
         )}

         {state.uploadedImage ? (
            <div className="absolute inset-0 flex items-center justify-center z-10 pointer-events-none">
                <div 
                   className="w-full h-full flex items-center justify-center origin-center pointer-events-auto"
                   style={transformStyle}
                >
                   {showSplit ? (
                      <div className="inline-flex gap-1 bg-white border border-border p-2 shadow-2xl rounded-sm items-stretch w-[95%] h-[95%]">
                         <div className="relative bg-surface-sunken flex-1 overflow-hidden">
                            <span className="absolute top-2 left-2 text-[10px] font-bold uppercase tracking-wider text-foreground-muted bg-white px-2 py-1 rounded shadow-sm z-10">{t('canvas.compare.original')}</span>
                            <img 
                               src={splitOriginal || state.uploadedImage} 
                               className="w-full h-full object-contain block select-none" 
                               ref={imageRef}
                               onLoad={() => setImageVersion((prev) => prev + 1)}
                               draggable={false}
                            />
                         </div>
                         <div className="w-px bg-border-strong" />
                         <div className="relative bg-surface-elevated flex-1 overflow-hidden">
                            <span className="absolute top-2 left-2 text-[10px] font-bold uppercase tracking-wider text-accent bg-white px-2 py-1 rounded shadow-sm border border-accent/20 z-10">{t('canvas.compare.preview')}</span>
                            <img 
                               src={splitPreview || state.uploadedImage} 
                               className="w-full h-full object-contain block select-none"
                               draggable={false}
                            />
                         </div>
                      </div>
                   ) : (
                      <div className="relative w-full h-full flex items-center justify-center p-4">
                         {isVideo ? (
                            <div className="relative w-full h-full flex items-center justify-center max-w-full max-h-full">
                               <div className="relative border-2 border-black/10 rounded-xl overflow-hidden bg-black shadow-2xl w-full h-full max-w-full max-h-full">
                                   {isVideoLocked ? (
                                      <div className="absolute inset-0 flex items-center justify-center p-6 bg-black/70 backdrop-blur-sm">
                                         <div className="w-full max-w-md pointer-events-auto">
                                            <VideoLockBanner compact />
                                         </div>
                                      </div>
                                   ) : state.workflow.videoState.generatedVideoUrl ? (
                                      <>
                                         <video
                                            key={state.workflow.videoState.generatedVideoUrl}
                                            ref={videoRef}
                                            src={state.workflow.videoState.generatedVideoUrl}
                                            className="w-full h-full object-contain block select-none"
                                            onTimeUpdate={handleVideoTimeUpdate}
                                            onLoadedMetadata={handleVideoLoadedMetadata}
                                            onPlay={() => setIsPlaying(true)}
                                            onPause={() => setIsPlaying(false)}
                                            onEnded={() => setIsPlaying(false)}
                                            loop
                                            playsInline
                                            preload="auto"
                                         />

                                         {/* Center Play/Pause Button Overlay */}
                                         <div
                                            className="absolute inset-0 flex items-center justify-center pointer-events-auto opacity-0 hover:opacity-100 transition-opacity duration-200 group/overlay"
                                            onClick={(e) => { e.stopPropagation(); handleVideoPlayPause(); }}
                                         >
                                            <button
                                              className="w-24 h-24 bg-white/20 backdrop-blur-lg rounded-full flex items-center justify-center hover:bg-white/30 transition-all duration-300 text-white border-2 border-white/50 shadow-2xl transform group-hover/overlay:scale-110 hover:scale-125"
                                              aria-label={isPlaying ? 'Pause' : 'Play'}
                                            >
                                              {isPlaying ? (
                                                <Pause size={48} fill="currentColor" strokeWidth={0} />
                                              ) : (
                                                <Play size={48} fill="currentColor" strokeWidth={0} className="ml-2" />
                                              )}
                                            </button>
                                         </div>

                                         {/* Timeline Controls */}
                                         <div className="absolute bottom-0 left-0 right-0 p-4 bg-gradient-to-t from-black/90 via-black/50 to-transparent pointer-events-auto backdrop-blur-sm">
                                            <div className="flex items-center gap-3">
                                               {/* Play/Pause Button */}
                                               <button
                                                  onClick={(e) => { e.stopPropagation(); handleVideoPlayPause(); }}
                                                  className="p-2.5 text-white hover:bg-white/20 rounded-full transition-all duration-200 hover:scale-110"
                                                  aria-label={isPlaying ? 'Pause' : 'Play'}
                                               >
                                                  {isPlaying ? <Pause size={22} strokeWidth={2.5} /> : <Play size={22} strokeWidth={2.5} className="ml-0.5" />}
                                               </button>

                                               {/* Volume Control */}
                                               <div
                                                  className="relative flex items-center gap-2 group/volume"
                                                  onMouseEnter={() => setShowVolumeSlider(true)}
                                                  onMouseLeave={() => setShowVolumeSlider(false)}
                                               >
                                                  <button
                                                     onClick={(e) => { e.stopPropagation(); handleToggleMute(); }}
                                                     className="p-2.5 text-white hover:bg-white/20 rounded-full transition-all duration-200 hover:scale-110"
                                                     aria-label={isMuted ? 'Unmute' : 'Mute'}
                                                  >
                                                     {isMuted || volume === 0 ? (
                                                        <VolumeX size={22} strokeWidth={2.5} />
                                                     ) : volume < 0.5 ? (
                                                        <Volume1 size={22} strokeWidth={2.5} />
                                                     ) : (
                                                        <Volume2 size={22} strokeWidth={2.5} />
                                                     )}
                                                  </button>

                                                  {/* Volume Slider */}
                                                  <div
                                                     className={cn(
                                                        "absolute left-full ml-2 bottom-1/2 translate-y-1/2 transition-all duration-200",
                                                        showVolumeSlider ? "opacity-100 scale-100" : "opacity-0 scale-95 pointer-events-none"
                                                     )}
                                                  >
                                                     <div className="bg-black/80 backdrop-blur-md rounded-full px-3 py-2 shadow-xl border border-white/20">
                                                        <input
                                                           type="range"
                                                           min={0}
                                                           max={1}
                                                           step={0.01}
                                                           value={volume}
                                                           onChange={(e) => {
                                                              e.stopPropagation();
                                                              handleVolumeChange(parseFloat(e.target.value));
                                                           }}
                                                           className="w-20 h-1.5 bg-white/20 rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:shadow-lg hover:[&::-webkit-slider-thumb]:scale-125 [&::-webkit-slider-thumb]:transition-transform"
                                                           style={{
                                                              background: `linear-gradient(to right, rgba(255,255,255,0.9) 0%, rgba(255,255,255,0.9) ${volume * 100}%, rgba(255,255,255,0.2) ${volume * 100}%, rgba(255,255,255,0.2) 100%)`
                                                           }}
                                                        />
                                                     </div>
                                                  </div>
                                               </div>

                                               {/* Timeline Scrubber */}
                                               <div className="flex-1 relative group/timeline">
                                                  <input
                                                     type="range"
                                                     min={0}
                                                     max={state.workflow.videoState.timeline.duration || 100}
                                                     value={state.workflow.videoState.timeline.currentTime}
                                                     onChange={handleTimelineSeek}
                                                     onClick={(e) => e.stopPropagation()}
                                                     className="w-full h-2 bg-transparent rounded-full appearance-none cursor-pointer group-hover/timeline:h-2.5 transition-all [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:shadow-xl group-hover/timeline:[&::-webkit-slider-thumb]:scale-125 [&::-webkit-slider-thumb]:transition-transform [&::-webkit-slider-thumb]:duration-200 [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-white/30"
                                                     style={{
                                                        background: `linear-gradient(to right, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0.95) ${(state.workflow.videoState.timeline.currentTime / (state.workflow.videoState.timeline.duration || 1)) * 100}%, rgba(255,255,255,0.25) ${(state.workflow.videoState.timeline.currentTime / (state.workflow.videoState.timeline.duration || 1)) * 100}%, rgba(255,255,255,0.25) 100%)`,
                                                        borderRadius: '9999px'
                                                     }}
                                                  />

                                                  {/* Keyframe Markers for multi-frame modes */}
                                                  {state.workflow.videoState.inputMode !== 'image-animate' && state.workflow.videoState.keyframes.length > 0 && (
                                                     <div className="absolute inset-0 pointer-events-none">
                                                        {state.workflow.videoState.keyframes.map((keyframe, i) => {
                                                           const totalDuration = state.workflow.videoState.keyframes.reduce((sum, kf) => sum + kf.duration, 0);
                                                           const previousDuration = state.workflow.videoState.keyframes.slice(0, i).reduce((sum, kf) => sum + kf.duration, 0);
                                                           const position = (previousDuration / totalDuration) * 100;
                                                           return (
                                                              <div
                                                                 key={keyframe.id}
                                                                 className="absolute top-1/2 -translate-y-1/2 w-1 h-3 bg-accent rounded-full shadow-md"
                                                                 style={{ left: `${position}%` }}
                                                                 title={t('rightPanel.video.timeline.keyframeLabel', { index: i + 1 })}
                                                              />
                                                           );
                                                        })}
                                                     </div>
                                                  )}
                                               </div>

                                               {/* Time Display */}
                                               <div className="text-white text-xs font-mono flex items-center gap-1.5 min-w-[90px] bg-black/30 px-3 py-1.5 rounded-full backdrop-blur-sm">
                                                  <span className="font-semibold">{formatTime(state.workflow.videoState.timeline.currentTime)}</span>
                                                  <span className="text-white/40">/</span>
                                                  <span className="text-white/60">{formatTime(state.workflow.videoState.timeline.duration)}</span>
                                               </div>

                                               {/* Download Button */}
                                               <button
                                                  onClick={(e) => { e.stopPropagation(); handleVideoDownload(); }}
                                                  className="p-2.5 text-white hover:bg-white/20 rounded-full transition-all duration-200 hover:scale-110"
                                                  title={t('rightPanel.video.output.download')}
                                                  aria-label="Download video"
                                               >
                                                  <Download size={20} strokeWidth={2.5} />
                                               </button>
                                            </div>
                                         </div>

                                         {/* Compare Mode Picture-in-Picture */}
                                         {showCompare && state.uploadedImage && (
                                            <div className="absolute top-4 right-4 w-48 h-32 border-2 border-white/70 rounded-lg overflow-hidden shadow-xl bg-black/40 backdrop-blur-sm pointer-events-auto group/compare">
                                               <img
                                                  src={state.uploadedImage}
                                                  className="w-full h-full object-cover opacity-90"
                                                  alt={t('canvas.compare.original')}
                                               />
                                               <div className="absolute inset-0 bg-gradient-to-t from-black/60 to-transparent pointer-events-none" />
                                               <div className="absolute bottom-0 left-0 right-0 bg-black/70 text-white text-[10px] font-bold uppercase tracking-wider px-2 py-1.5 text-center">
                                                  {t('rightPanel.video.output.originalImage')}
                                               </div>
                                               <button
                                                  onClick={(e) => {
                                                     e.stopPropagation();
                                                     dispatch({ type: 'UPDATE_VIDEO_STATE', payload: { compareMode: false } });
                                                  }}
                                                  className="absolute top-1 right-1 p-1 bg-black/50 text-white rounded-full opacity-0 group-hover/compare:opacity-100 transition-opacity hover:bg-black/70"
                                               >
                                                  <X size={12} />
                                               </button>
                                            </div>
                                         )}
                                      </>
                                   ) : (
                                      <>
                                         <img
                                            src={state.uploadedImage}
                                            alt={t('rightPanel.video.output.frameAlt')}
                                            className="w-full h-full object-contain block select-none opacity-80"
                                            draggable={false}
                                         />
                                         <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                                            <div className="bg-black/60 backdrop-blur-md px-6 py-4 rounded-2xl border border-white/20 shadow-xl">
                                                  <div className="text-white text-center">
                                                     <Sparkles size={32} className="mx-auto mb-2 animate-pulse" />
                                                     <div className="text-sm font-semibold">{t('rightPanel.video.output.noVideo')}</div>
                                                     <div className="text-xs text-white/70 mt-1">{t('rightPanel.video.output.configure')}</div>
                                                  </div>
                                               </div>
                                            </div>
                                         </>
                                   )}
                               </div>
                            </div>
                         ) : (
                             <div className="relative w-full h-full flex items-center justify-center group/image">
                                 <img 
                                    src={state.uploadedImage} 
                                    alt="Workspace" 
                                    ref={imageRef}
                                    className="w-full h-full object-contain block select-none"
                                    draggable={false}
                                    onLoad={() => setImageVersion((prev) => prev + 1)}
                                    onDoubleClick={(e) => {
                                       e.stopPropagation();
                                       if (!isPanning && !isSelectTool && !isBoundaryTool) {
                                           setIsFullscreen(true);
                                       }
                                    }}
                                 />
                                 {(isVisualEdit || isMasterplan || isSceneCompose) && state.uploadedImage && (
                                    <div ref={selectionLayerRef} className="absolute inset-0 pointer-events-none">
                                       <svg className="w-full h-full">
                                          {isMasterplan && renderBoundaryShape()}
                                          {brushShapes.length > 0 && (
                                            <defs>
                                              <filter
                                                id={brushOutlineId.current}
                                                x="-50%"
                                                y="-50%"
                                                width="200%"
                                                height="200%"
                                                colorInterpolationFilters="sRGB"
                                              >
                                                <feMorphology
                                                  in="SourceAlpha"
                                                  operator="dilate"
                                                  radius={brushOutlineRadius}
                                                  result="dilated"
                                                />
                                                <feComposite in="dilated" in2="SourceAlpha" operator="out" result="outline" />
                                                <feFlood floodColor={selectionColors.brushOutline} result="color" />
                                                <feComposite in="color" in2="outline" operator="in" result="outlineColor" />
                                                <feMerge>
                                                  <feMergeNode in="outlineColor" />
                                                </feMerge>
                                              </filter>
                                            </defs>
                                          )}
                                          {brushShapes.length > 0 && (
                                            <>
                                              <g filter={`url(#${brushOutlineId.current})`}>
                                                {brushShapes.map((shape, index) => (
                                                  <g key={`brush-outline-${shape.id}-${index}`}>
                                                    {renderBrushStroke(shape, '#fff')}
                                                  </g>
                                                ))}
                                              </g>
                                              <g>
                                                {brushShapes.map((shape, index) => (
                                                  <g key={`brush-fill-${shape.id}-${index}`}>
                                                    {renderBrushStroke(
                                                      shape,
                                                      shape.id === 'active'
                                                        ? selectionColors.brushFillActive
                                                        : selectionColors.brushFill
                                                    )}
                                                  </g>
                                                ))}
                                              </g>
                                            </>
                                          )}
                                          {renderBrushPreview()}
                                          {otherShapes.map((shape, index) => (
                                            <g key={`${shape.id}-${index}`}>
                                              {renderSelectionShape(shape, shape.id === 'active')}
                                            </g>
                                          ))}
                                          {isSelectionAdjustMode && renderSelectionAdjustHandles()}
                                          {isSceneCompose && renderSceneComposePins()}
                                          {isLightingPointMode && renderLightingSourcePoints()}
                                       </svg>
                                    </div>
                                 )}
                                 
                            </div>
                         )}
                      </div>
                   )}
                </div>
            </div>
         ) : (
            <div 
               className={cn(
                  "absolute inset-0 z-10 flex flex-col items-center justify-center transition-all duration-500 pointer-events-auto",
                  !isGenerateText && isDragging ? "scale-105 opacity-50" : "scale-100 opacity-100"
               )}
               onDragOver={isGenerateText ? undefined : (e) => { e.preventDefault(); setIsDragging(true); }}
               onDragLeave={isGenerateText ? undefined : () => setIsDragging(false)}
               onDrop={isGenerateText ? undefined : handleDrop}
            >
               {isVideo && state.workflow.videoState.inputMode === 'video-upload' ? (
                   <div className="text-center space-y-3 max-w-sm px-6">
                       <Video size={36} className="mx-auto text-foreground-muted" />
                       <h3 className="text-lg font-medium">Edit or extend your source video</h3>
                       <p className="text-sm text-foreground-muted">Choose and preview a clip in the Input panel, prepare a segment of 10 seconds or less, then describe your edit or continuation.</p>
                   </div>
               ) : isGenerateText ? (
                   <div className="text-center space-y-4 max-w-md select-none opacity-40 animate-fade-in">
                       <div className="w-24 h-24 bg-surface-elevated rounded-[2rem] shadow-soft flex items-center justify-center mx-auto border border-border">
                           <Wand2 size={40} className="text-accent" />
                       </div>
                       <div>
                           <h3 className="text-xl font-medium text-foreground tracking-tight">{t('canvas.empty.title')}</h3>
                           <p className="text-sm text-foreground-muted mt-2 leading-relaxed max-w-xs mx-auto">
                               {t('canvas.empty.subtitle')}
                           </p>
                       </div>
                   </div>
               ) : (
                   <div 
                        onClick={() => fileInputRef.current?.click()}
                        className={cn(
                            "w-[480px] h-[320px] border-2 border-dashed rounded-3xl flex flex-col items-center justify-center gap-6 cursor-pointer bg-white/50 backdrop-blur-sm hover:bg-white hover:border-foreground/20 hover:shadow-xl transition-all group",
                            isDragging ? "border-accent bg-accent/5 scale-105" : "border-border-strong"
                        )}
                   >
                       <input type="file" ref={fileInputRef} className="hidden" accept="image/*" onChange={handleFileChange} />
                       <div className="w-20 h-20 rounded-full bg-surface-sunken flex items-center justify-center group-hover:scale-110 transition-transform duration-300 shadow-inner">
                           <UploadCloud className="text-foreground-muted group-hover:text-foreground" size={36} />
                       </div>
                       <div className="text-center space-y-1.5">
                           <p className="font-semibold text-foreground text-lg">{t('canvas.upload.title')}</p>
                           <p className="text-xs text-foreground-muted">{t('canvas.upload.subtitle')}</p>
                           <div className="flex gap-2 justify-center mt-2">
                               <span className="px-2 py-1 bg-surface-sunken rounded text-[10px] text-foreground-secondary font-mono">PNG</span>
                               <span className="px-2 py-1 bg-surface-sunken rounded text-[10px] text-foreground-secondary font-mono">JPG</span>
                               <span className="px-2 py-1 bg-surface-sunken rounded text-[10px] text-foreground-secondary font-mono">WEBP</span>
                           </div>
                       </div>
                   </div>
               )}
            </div>
         )}

      </div>

      {(state.isGenerating || showVisualAutoSelecting) && (
          <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/20 backdrop-blur-sm pointer-events-none">
              <div className="bg-white/90 p-8 rounded-3xl shadow-2xl flex flex-col items-center gap-4 border border-white/50">
                  <div className="relative w-16 h-16">
                      <div className="absolute inset-0 border-4 border-surface-sunken rounded-full"></div>
                      <div className="absolute inset-0 border-4 border-accent rounded-full border-t-transparent animate-spin"></div>
                      <Sparkles size={24} className="absolute inset-0 m-auto text-accent animate-pulse" />
                  </div>
                  <div className="text-center">
                      <h4 className="text-sm font-bold text-foreground">
                        {showVisualAutoSelecting ? 'Auto-selecting...' : t('generation.generating')}
                      </h4>
                      <p className="text-xs text-foreground-muted mt-1">
                        {showVisualAutoSelecting ? 'Detecting selection areas on the image.' : t('canvas.generating.subtitle')}
                      </p>
                  </div>
              </div>
          </div>
      )}
      <ClearCanvasConfirmDialog
        open={showClearConfirm}
        onCancel={() => setShowClearConfirm(false)}
        onConfirm={handleConfirmClearImage}
      />
    </div>
  );
};

export const ImageCanvas: React.FC = () => {
  const { state } = useAppStore();
  
  if (state.mode === 'generate-text') {
      return (
        <div className="flex flex-col flex-1 min-h-0 bg-background w-full">
           <div className="flex-1 relative overflow-hidden min-h-0 flex flex-col">
               <GenerateConversation />
           </div>
           <div className="shrink-0 z-30 px-3 py-3 sm:px-6 sm:py-4 flex justify-center bg-background border-t border-border-subtle/50">
              <PromptBar key={state.generateConversationId} />
           </div>
        </div>
      );
  }
  
  return <StandardCanvas />;
};
