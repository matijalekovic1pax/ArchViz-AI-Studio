
import React, { useRef, useState, useEffect } from 'react';
import { Undo, Redo, ZoomIn, ZoomOut, FolderOpen, RotateCcw, FileJson, Save, Video, Download, Sparkles, Loader2, X, ChevronDown, CheckCircle2, FileDown, FileStack, Maximize2, Minimize2, Film, MonitorPlay, Trash2, Columns, SlidersHorizontal, Languages, MoreVertical, LogOut, BookOpen, Flag, Shield, Columns2 } from 'lucide-react';
import { useAppStore } from '../../store';
import { cn } from '../../lib/utils';
import { getVideoReadiness } from '../../lib/videoReadiness';
import { Toggle } from '../ui/Toggle';
import { Slider } from '../ui/Slider';
import { useGeneration } from '../../hooks/useGeneration';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth/AuthGate';
import { MobilePanelType } from './mobile/MobilePanels';
import { ClearCanvasConfirmDialog } from '../modals/ClearCanvasConfirmDialog';
import { FeedbackReportDialog } from '../modals/FeedbackReportDialog';
import { FeedbackAdminDashboard } from '../admin/FeedbackAdminDashboard';
import { AI_SLOP_UPSCALE_IMAGE_MODEL, DEFAULT_IMAGE_GENERATION_MODEL, IMAGE_GENERATION_MODELS, VISUAL_EDIT_IMAGE_MODEL, isVisualNanoBanana3Tool, type ImageGenerationModel } from '../../types';
import { GENERATION_STAGE_LABEL_KEYS, getGenerationProgressPercent } from '../../lib/generationProgress';
import { hasUsableVisualSelection, visualEditRequiresSelection } from '../../lib/visualEditPolicy';
import { isMasterplanSiteContext } from '../../engine/promptEngine';

const MOBILE_WORKFLOW_LABEL_KEYS: Record<string, string> = {
  'generate-text': 'workflows.generateText',
  'render-3d': 'workflows.render3d',
  'scene-compose': 'workflows.sceneCompose',
  'render-cad': 'workflows.renderCad',
  masterplan: 'workflows.masterplan',
  'visual-edit': 'workflows.visualEdit',
  'angle-change': 'workflows.angleChange',
  'material-validation': 'workflows.materialValidation',
  'document-translate': 'workflows.documentTranslate',
  'bilingual-contract': 'workflows.bilingualContract',
  'pdf-compression': 'workflows.pdfCompression',
  exploded: 'workflows.exploded',
  section: 'workflows.section',
  'render-sketch': 'workflows.renderSketch',
  'multi-angle': 'workflows.multiAngle',
  upscale: 'workflows.upscale',
  'img-to-cad': 'workflows.imgToCad',
  video: 'workflows.video',
  headshot: 'workflows.headshot',
};

const APP_LANGUAGES = [
  { code: 'en', label: 'EN', title: 'English' },
  { code: 'es', label: 'ES', title: 'Spanish' },
  { code: 'fr', label: 'FR', title: 'French' },
  { code: 'zh', label: 'ZH', title: 'Chinese' },
  { code: 'sr', label: 'SR', title: 'Srpski' },
] as const;

type AppLanguage = (typeof APP_LANGUAGES)[number]['code'];

export const TopBar: React.FC<{ onToggleMobilePanel?: (panel: MobilePanelType) => void }> = ({ onToggleMobilePanel }) => {
  const { state, dispatch } = useAppStore();
  const { t, i18n } = useTranslation();
  const { user, logout } = useAuth();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const controlsMenuRef = useRef<HTMLDivElement>(null);
  const controlsButtonRef = useRef<HTMLButtonElement>(null);
  const [showDownloadMenu, setShowDownloadMenu] = useState(false);
  const [showControlsMenu, setShowControlsMenu] = useState(false);
  const [showSaveInfo, setShowSaveInfo] = useState(false);
  const [showFeedbackDialog, setShowFeedbackDialog] = useState(false);
  const [showAdminDashboard, setShowAdminDashboard] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [showLanguageMenu, setShowLanguageMenu] = useState(false);
  const [showModelMenu, setShowModelMenu] = useState(false);
  const [showProjectMenu, setShowProjectMenu] = useState(false);
  const languageMenuRef = useRef<HTMLDivElement>(null);
  const languageButtonRef = useRef<HTMLButtonElement>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);
  const projectButtonRef = useRef<HTMLButtonElement>(null);
  const [isMobile, setIsMobile] = useState(false);
  const [projectName, setProjectName] = useState('');
  const { generate, cancelGeneration } = useGeneration();
  const isFeedbackAdmin = (user?.email || '').toLowerCase() === 'matija.lekovic@1pax.com';

  const selectionUndoStack = state.workflow.visualSelectionUndoStack;
  const selectionRedoStack = state.workflow.visualSelectionRedoStack;
  const boundaryUndoStack = state.workflow.mpBoundaryUndoStack;
  const boundaryRedoStack = state.workflow.mpBoundaryRedoStack;
  const isMasterplanBoundary = state.mode === 'masterplan' && state.workflow.mpBoundary.mode === 'custom';
  const visualSelectionLocked = state.mode === 'visual-edit' &&
    (state.isGenerating || state.workflow.visualAutoSelecting);
  const canUndoSelection =
    (state.mode === 'visual-edit' && !visualSelectionLocked && selectionUndoStack.length > 0) ||
    (isMasterplanBoundary && boundaryUndoStack.length > 0);
  const canRedoSelection =
    (state.mode === 'visual-edit' && !visualSelectionLocked && selectionRedoStack.length > 0) ||
    (isMasterplanBoundary && boundaryRedoStack.length > 0);

  const handleUndoSelection = () => {
    if (!canUndoSelection) return;
    if (isMasterplanBoundary) {
      const previous = boundaryUndoStack[boundaryUndoStack.length - 1] || [];
      const nextUndo = boundaryUndoStack.slice(0, -1);
      const nextRedo = [...boundaryRedoStack, state.workflow.mpBoundary.points];
      dispatch({
        type: 'UPDATE_WORKFLOW',
        payload: {
          mpBoundary: { ...state.workflow.mpBoundary, points: previous },
          mpBoundaryUndoStack: nextUndo,
          mpBoundaryRedoStack: nextRedo,
        },
      });
      return;
    }
    const previous = selectionUndoStack[selectionUndoStack.length - 1];
    const nextUndo = selectionUndoStack.slice(0, -1);
    const nextRedo = [...selectionRedoStack, state.workflow.visualSelections];
    dispatch({
      type: 'UPDATE_WORKFLOW',
      payload: {
        visualSelections: previous,
        visualSelectionUndoStack: nextUndo,
        visualSelectionRedoStack: nextRedo,
      },
    });
  };

  const handleRedoSelection = () => {
    if (!canRedoSelection) return;
    if (isMasterplanBoundary) {
      const next = boundaryRedoStack[boundaryRedoStack.length - 1] || [];
      const nextRedo = boundaryRedoStack.slice(0, -1);
      const nextUndo = [...boundaryUndoStack, state.workflow.mpBoundary.points];
      dispatch({
        type: 'UPDATE_WORKFLOW',
        payload: {
          mpBoundary: { ...state.workflow.mpBoundary, points: next },
          mpBoundaryUndoStack: nextUndo,
          mpBoundaryRedoStack: nextRedo,
        },
      });
      return;
    }
    const next = selectionRedoStack[selectionRedoStack.length - 1];
    const nextRedo = selectionRedoStack.slice(0, -1);
    const nextUndo = [...selectionUndoStack, state.workflow.visualSelections];
    dispatch({
      type: 'UPDATE_WORKFLOW',
      payload: {
        visualSelections: next,
        visualSelectionUndoStack: nextUndo,
        visualSelectionRedoStack: nextRedo,
      },
    });
  };
  
  // Download options state
  const [downloadFormat, setDownloadFormat] = useState<'png' | 'jpg' | 'mp4'>('jpg');
  const [downloadResolution, setDownloadResolution] = useState<'full' | 'medium'>('full');
  
  const isVideoMode = state.mode === 'video';
  const isUpscaleMode = state.mode === 'upscale';
  const isPdfCompressionMode = state.mode === 'pdf-compression';
  const upscaleReady = state.workflow.upscaleBatch.length > 0 || Boolean(state.uploadedImage);
  const pdfQueueReady = state.workflow.pdfCompression.queue.length > 0;
  const videoUnlocked = !isVideoMode || state.workflow.videoState.accessUnlocked;
  const canUseDownloadControls = Boolean(state.uploadedImage) && !state.isGenerating;
  const visualEditNeedsSelection = state.mode === 'visual-edit' &&
    visualEditRequiresSelection(state.workflow.activeTool) &&
    !hasUsableVisualSelection(state.workflow.visualSelections);
  const visualEditBusy = state.mode === 'visual-edit' && state.workflow.visualAutoSelecting;

  const handleDocsNavigation = () => {
    try {
      const gatewayToken = sessionStorage.getItem('archviz_jwt');
      if (gatewayToken) {
        localStorage.setItem('archviz_docs_auth_handoff', gatewayToken);
      }
    } catch {}
  };

  // Video mode validation
  const videoReady = isVideoMode ? getVideoReadiness(state).ready : true;

  const isDisabled = state.mode === 'material-validation'
    ? false
    : state.mode === 'document-translate'
      ? (state.workflow.documentTranslate.queue || []).length === 0
      : state.mode === 'bilingual-contract'
        ? !state.workflow.bilingualContract.sourceDocument
      : state.mode === 'cv-convert'
        ? state.workflow.cvConversion.sourceDocuments.length === 0 || !state.workflow.cvConversion.templateDocument
      : isPdfCompressionMode
        ? !pdfQueueReady
        : isUpscaleMode
          ? !upscaleReady
          : isVideoMode
            ? !videoReady || !videoUnlocked
            : (!state.uploadedImage && !isMasterplanSiteContext(state)) || visualEditNeedsSelection || visualEditBusy;
  // Read straight from state: the active-model helpers are declared further down.
  const resolutionModelIsNanoBanana3 = state.mode === 'visual-edit'
    ? false
    : state.imageGenerationModel === 'nano-banana';
  const resolutionOptions: Array<{ value: '2k' | '4k' | '8k'; label: string; title?: string }> = [
    { value: '2k', label: '2K' },
    { value: '4k', label: '4K' },
    ...(resolutionModelIsNanoBanana3
      ? [{ value: '8k' as const, label: '8K', title: 'Nano Banana 3 only' }]
      : []),
  ];

  const getSafeProjectName = (value: string) =>
    value
      .trim()
      .replace(/[^a-z0-9-_ ]/gi, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '');
  const safeProjectName = getSafeProjectName(projectName);
  const canSaveProject = safeProjectName.length > 0;

  const handleResolutionChange = (resolution: '2k' | '4k' | '8k') => {
    if (resolution === state.output.resolution) return;
    dispatch({ type: 'UPDATE_OUTPUT', payload: { resolution } });
  };

  // --- Handlers ---

  const handleZoom = (delta: number) => {
    const newZoom = Math.max(0.1, Math.min(8, state.canvas.zoom + delta));
    dispatch({ type: 'SET_CANVAS_ZOOM', payload: newZoom });
  };

  const handleFitToScreen = () => {
    dispatch({ type: 'SET_CANVAS_ZOOM', payload: 1 });
    dispatch({ type: 'SET_CANVAS_PAN', payload: { x: 0, y: 0 } });
  };

  const handleToggleSplit = () => {
    dispatch({ type: 'UPDATE_WORKFLOW', payload: { canvasSync: !state.workflow.canvasSync } });
  };

  const handleClearImage = () => {
      if (!state.uploadedImage) return;
      setShowClearConfirm(true);
  };

  const handleGenerate = async () => {
    if (state.isGenerating) {
      return;
    }
    if (state.mode === 'material-validation') {
      await generate();
      return;
    }
    if (state.mode === 'document-translate') {
      if ((state.workflow.documentTranslate.queue || []).length === 0) return;
      await generate();
      return;
    }
    if (state.mode === 'bilingual-contract') {
      if (!state.workflow.bilingualContract.sourceDocument) return;
      await generate();
      return;
    }
    if (state.mode === 'cv-convert') {
      if (state.workflow.cvConversion.sourceDocuments.length === 0 || !state.workflow.cvConversion.templateDocument) return;
      await generate();
      return;
    }
    if (isPdfCompressionMode) {
      await generate();
      return;
    }
    if (isUpscaleMode) {
      if (!upscaleReady) return;
      await generate();
      return;
    }
    if (isVideoMode && !videoUnlocked) {
      return;
    }
    if (isVideoMode) {
      if (!videoReady) {
        return;
      }
      await generate();
      return;
    }
    if ((!state.uploadedImage && !isMasterplanSiteContext(state)) || visualEditNeedsSelection || visualEditBusy) return;
    await generate();
  };

  const handleExportProject = () => {
    setShowSaveInfo(true);
  };

  const confirmExportProject = () => {
    if (!canSaveProject) return;
    // Fill variations and extracted layers are full-resolution throwaway
    // results; leaving them out keeps saved projects small.
    const projectState = {
      ...state,
      workflow: {
        ...state.workflow,
        visualFill: { ...state.workflow.visualFill, variants: [], variantsSource: null },
        layers: { ...state.workflow.layers, results: [], resultsSource: null },
        imgToCadVector: null,
      },
    };
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(projectState));
    const downloadAnchorNode = document.createElement('a');
    downloadAnchorNode.setAttribute("href", dataStr);
    downloadAnchorNode.setAttribute("download", `${safeProjectName}.json`);
    document.body.appendChild(downloadAnchorNode);
    downloadAnchorNode.click();
    downloadAnchorNode.remove();
    setShowSaveInfo(false);
  };

  const handleDownloadClick = () => {
    if (!canUseDownloadControls) return;
    setShowDownloadMenu(!showDownloadMenu);
  };

  const performDownload = (options?: { format?: 'png' | 'jpg' | 'mp4'; resolution?: 'full' | 'medium' }) => {
    if (!canUseDownloadControls) return;

    const requestedFormat = options?.format ?? downloadFormat;
    const requestedResolution = options?.resolution ?? downloadResolution;
    
    // Determine extension and filename parts based on mode
    let ext = requestedFormat;
    let resSuffix = requestedResolution === 'medium' ? '-med' : '-full';
    
    // Enforce logic if modes switched but state lingered
    if (isVideoMode) {
      ext = 'mp4';
      resSuffix = requestedResolution === 'medium' ? '-1080p' : '-4k';
    } else {
      if (ext === 'mp4') ext = 'jpg'; // Fallback if stuck
    }

    const prefix = isVideoMode ? 'archviz-video' : 'archviz-render';
    const filename = `${prefix}-${Date.now()}${resSuffix}.${ext}`;

    const downloadSource = state.uploadedImage;

    // For video mode, we download the source URL directly
    if (isVideoMode) {
        const downloadLink = document.createElement('a');
        downloadLink.href = downloadSource;
        downloadLink.download = filename;
        downloadLink.target = "_blank";
        document.body.appendChild(downloadLink);
        downloadLink.click();
        document.body.removeChild(downloadLink);
        setShowDownloadMenu(false);
        return;
    }

    // Process Image for Resolution/Format
    const img = new Image();
    // Enable CORS to allow canvas export of external images (e.g. Unsplash)
    img.crossOrigin = "anonymous";
    
    img.onload = () => {
        try {
            const canvas = document.createElement('canvas');
            let width = img.width;
            let height = img.height;

            if (requestedResolution === 'medium') {
                width *= 0.5;
                height *= 0.5;
            }

            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            
            if (ctx) {
                ctx.drawImage(img, 0, 0, width, height);
                
                const mimeType = ext === 'png' ? 'image/png' : 'image/jpeg';
                const quality = ext === 'jpg' ? 0.85 : undefined;
                const dataUrl = canvas.toDataURL(mimeType, quality);

                const downloadLink = document.createElement('a');
                downloadLink.href = dataUrl;
                downloadLink.download = filename;
                document.body.appendChild(downloadLink);
                downloadLink.click();
                document.body.removeChild(downloadLink);
                setShowDownloadMenu(false);
            }
        } catch (e) {
            // Fallback: Fetch as blob to bypass canvas tainting for simple downloads
            fetch(downloadSource)
                .then(response => response.blob())
                .then(blob => {
                    const blobUrl = window.URL.createObjectURL(blob);
                    const link = document.createElement('a');
                    link.href = blobUrl;
                    link.download = filename;
                    document.body.appendChild(link);
                    link.click();
                    document.body.removeChild(link);
                    setTimeout(() => window.URL.revokeObjectURL(blobUrl), 1500);
                    setShowDownloadMenu(false);
                })
                .catch(fetchErr => {
                    // Ultimate fallback: open in new tab
                    window.open(downloadSource, '_blank');
                    setShowDownloadMenu(false);
                });
        }
    };

    img.onerror = () => {
      // Fallback if image object fails
      window.open(downloadSource, '_blank');
      setShowDownloadMenu(false);
    };

    // Set src after handlers
    img.src = downloadSource;
  };

  const handleDefaultDownload = () => {
    if (!canUseDownloadControls) return;
    performDownload(isVideoMode ? { resolution: 'full' } : { format: 'jpg', resolution: 'full' });
  };

  const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const json = JSON.parse(ev.target?.result as string);
        dispatch({ type: 'LOAD_PROJECT', payload: json });
      } catch (err) {
        alert('Failed to load project file');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleReset = () => {
    if (confirm("Reset project? All unsaved data will be lost.")) {
      dispatch({ type: 'RESET_PROJECT' });
    }
  };

  const handleLanguageChange = (lang: AppLanguage) => {
    i18n.changeLanguage(lang);
    setShowLanguageMenu(false);
  };

  const handleModelChange = (model: ImageGenerationModel) => {
    // Fill and Regions only run on Nano Banana 3.
    if (state.mode === 'visual-edit' && isVisualNanoBanana3Tool(state.workflow.activeTool)) {
      setShowModelMenu(false);
      return;
    }
    if (state.mode === 'visual-edit' && state.workflow.activeTool === 'extend') {
      dispatch({
        type: 'UPDATE_WORKFLOW',
        payload: {
          visualExtend: {
            ...state.workflow.visualExtend,
            imageGenerationModel: model
          }
        }
      });
      setShowModelMenu(false);
      return;
    }
    if (state.mode === 'visual-edit' && state.workflow.activeTool === 'adjust') {
      dispatch({
        type: 'UPDATE_WORKFLOW',
        payload: {
          visualAdjust: {
            ...state.workflow.visualAdjust,
            imageGenerationModel: model
          }
        }
      });
      setShowModelMenu(false);
      return;
    }
    if (state.mode === 'visual-edit') {
      dispatch({ type: 'UPDATE_WORKFLOW', payload: { visualEditImageGenerationModel: model } });
      setShowModelMenu(false);
      return;
    }
    if (state.mode === 'upscale' && state.workflow.upscaleMode === 'ai-slop') {
      dispatch({ type: 'SET_IMAGE_GENERATION_MODEL', payload: AI_SLOP_UPSCALE_IMAGE_MODEL });
      setShowModelMenu(false);
      return;
    }
    dispatch({ type: 'SET_IMAGE_GENERATION_MODEL', payload: model });
    // 8K is Nano Banana 3 only; keep the selection visible and honest.
    if (model !== 'nano-banana' && state.output.resolution === '8k') {
      dispatch({ type: 'UPDATE_OUTPUT', payload: { resolution: '4k' } });
    }
    setShowModelMenu(false);
  };

  const closeTopBarOverlays = () => {
    setShowDownloadMenu(false);
    setShowControlsMenu(false);
    setShowSaveInfo(false);
    setShowFeedbackDialog(false);
    setShowAdminDashboard(false);
    setShowClearConfirm(false);
    setShowLanguageMenu(false);
    setShowModelMenu(false);
    setShowProjectMenu(false);
  };

  const isEditableTarget = (target: EventTarget | null) => {
    if (!(target instanceof HTMLElement)) return false;
    const tagName = target.tagName.toLowerCase();
    if (tagName === 'input' || tagName === 'textarea' || tagName === 'select') return true;
    if (target.isContentEditable) return true;
    if (target.closest('[contenteditable="true"]')) return true;
    if (target.getAttribute('role') === 'textbox') return true;
    return false;
  };

  useEffect(() => {
    if (!showControlsMenu) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (controlsMenuRef.current?.contains(target)) return;
      if (controlsButtonRef.current?.contains(target)) return;
      setShowControlsMenu(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showControlsMenu]);

  useEffect(() => {
    if (!showProjectMenu) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (projectMenuRef.current?.contains(target)) return;
      if (projectButtonRef.current?.contains(target)) return;
      setShowProjectMenu(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showProjectMenu]);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 1023px)');
    const handleChange = () => setIsMobile(mediaQuery.matches);
    handleChange();
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, []);

  useEffect(() => {
    setShowControlsMenu(false);
    setShowDownloadMenu(false);
    setShowLanguageMenu(false);
    setShowModelMenu(false);
    setShowProjectMenu(false);
  }, [isMobile]);

  useEffect(() => {
    if (!state.isGenerating) return;
    setShowControlsMenu(false);
    setShowDownloadMenu(false);
    setShowLanguageMenu(false);
    setShowModelMenu(false);
    setShowProjectMenu(false);
  }, [state.isGenerating]);

  useEffect(() => {
    if (!showLanguageMenu) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (languageMenuRef.current?.contains(target)) return;
      if (languageButtonRef.current?.contains(target)) return;
      setShowLanguageMenu(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showLanguageMenu]);

  useEffect(() => {
    if (!showModelMenu) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (modelMenuRef.current?.contains(target)) return;
      if (modelButtonRef.current?.contains(target)) return;
      setShowModelMenu(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showModelMenu]);

  useEffect(() => {
    const handleOpenFeedbackReport = () => {
      closeTopBarOverlays();
      setShowFeedbackDialog(true);
    };
    const handleOpenFeedbackAdmin = () => {
      closeTopBarOverlays();
      if (isFeedbackAdmin) {
        setShowAdminDashboard(true);
        return;
      }
      dispatch({
        type: 'SET_APP_ALERT',
        payload: {
          id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          tone: 'warning',
          message: 'Feedback admin is available only to admin users.',
        },
      });
    };
    const handleSignOut = () => {
      closeTopBarOverlays();
      logout();
    };

    window.addEventListener('archviz:assistant-open-feedback-report', handleOpenFeedbackReport);
    window.addEventListener('archviz:assistant-open-feedback-admin', handleOpenFeedbackAdmin);
    window.addEventListener('archviz:assistant-sign-out', handleSignOut);
    return () => {
      window.removeEventListener('archviz:assistant-open-feedback-report', handleOpenFeedbackReport);
      window.removeEventListener('archviz:assistant-open-feedback-admin', handleOpenFeedbackAdmin);
      window.removeEventListener('archviz:assistant-sign-out', handleSignOut);
    };
  }, [dispatch, isFeedbackAdmin, logout]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (
          showDownloadMenu ||
          showControlsMenu ||
          showSaveInfo ||
          showFeedbackDialog ||
          showAdminDashboard ||
          showClearConfirm ||
          showLanguageMenu ||
          showModelMenu ||
          showProjectMenu
        ) {
          event.preventDefault();
          closeTopBarOverlays();
        }
        return;
      }

      if (showFeedbackDialog || showAdminDashboard || showSaveInfo || showClearConfirm) {
        return;
      }

      if (isEditableTarget(event.target)) return;

      const hasModifier = event.metaKey || event.ctrlKey;
      if (!hasModifier || event.altKey) return;

      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) {
        if (!canUndoSelection) return;
        event.preventDefault();
        handleUndoSelection();
        return;
      }

      if (key === 'y' || (key === 'z' && event.shiftKey)) {
        if (!canRedoSelection) return;
        event.preventDefault();
        handleRedoSelection();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    canRedoSelection,
    canUndoSelection,
    handleRedoSelection,
    handleUndoSelection,
    showAdminDashboard,
    showClearConfirm,
    showControlsMenu,
    showDownloadMenu,
    showFeedbackDialog,
    showLanguageMenu,
    showModelMenu,
    showProjectMenu,
    showSaveInfo,
  ]);

  const getLanguageLabel = () => {
    const lang = (i18n.language || 'en').split('-')[0];
    return APP_LANGUAGES.find((language) => language.code === lang)?.label || 'EN';
  };

  const activeLanguage = (i18n.language || 'en').split('-')[0];

  // Extend and Adjust each choose their own model; the other Visual Edit tools
  // share one choice, GPT Images by default.
  const isNanoBananaVisualTool = state.mode === 'visual-edit' && isVisualNanoBanana3Tool(state.workflow.activeTool);
  const visualEditToolModel = state.mode === 'visual-edit'
    ? isNanoBananaVisualTool
      ? 'nano-banana'
      : state.workflow.activeTool === 'extend'
      ? state.workflow.visualExtend.imageGenerationModel
      : state.workflow.activeTool === 'adjust'
        ? state.workflow.visualAdjust.imageGenerationModel
        : state.workflow.visualEditImageGenerationModel ?? VISUAL_EDIT_IMAGE_MODEL
    : null;
  const isVisualEditModelLocked = false;
  const isAiSlopModelLocked = state.mode === 'upscale' && state.workflow.upscaleMode === 'ai-slop';
  const activeImageGenerationModel = visualEditToolModel
    ? visualEditToolModel
    : isVisualEditModelLocked
    ? VISUAL_EDIT_IMAGE_MODEL
    : isAiSlopModelLocked
    ? AI_SLOP_UPSCALE_IMAGE_MODEL
    : state.imageGenerationModel || DEFAULT_IMAGE_GENERATION_MODEL;
  const selectableImageGenerationModels: readonly ImageGenerationModel[] = state.mode === 'layers' || isNanoBananaVisualTool
    ? ['nano-banana']
    : isVisualEditModelLocked
    ? [VISUAL_EDIT_IMAGE_MODEL]
    : IMAGE_GENERATION_MODELS;
  const getModelCopy = (model: ImageGenerationModel) => {
    if (model === 'chatgpt-images-2-5') {
      return {
        label: t('topBar.modelSelector.chatgpt.label'),
        shortLabel: t('topBar.modelSelector.chatgpt.shortLabel'),
        description: t('topBar.modelSelector.chatgpt.description'),
        bestFor: t('topBar.modelSelector.chatgpt.bestFor'),
      };
    }
    return {
      label: t('topBar.modelSelector.nano.label'),
      shortLabel: t('topBar.modelSelector.nano.shortLabel'),
      description: t('topBar.modelSelector.nano.description'),
      bestFor: t('topBar.modelSelector.nano.bestFor'),
    };
  };
  const activeModelCopy = getModelCopy(activeImageGenerationModel);
  const showTopBarImageModelSelector = state.mode !== 'document-translate' && state.mode !== 'bilingual-contract' && state.mode !== 'cv-convert';
  const renderModelSelector = (menuPositionClassName = 'left-0 origin-top-left') => (
    <div className="relative shrink-0">
      <button
        type="button"
        ref={modelButtonRef}
        onClick={() => {
          if (isAiSlopModelLocked) return;
          setShowModelMenu(!showModelMenu);
        }}
        disabled={isAiSlopModelLocked}
        className={cn(
          "flex items-center gap-1.5 rounded-full border border-border-subtle bg-surface-sunken px-2.5 py-1.5 text-[10px] font-semibold text-foreground-secondary transition-colors hover:bg-surface-elevated hover:text-foreground",
          isAiSlopModelLocked && "cursor-not-allowed border-foreground/10 bg-surface-elevated text-foreground"
        )}
        title={isAiSlopModelLocked ? "AI Slop is locked to ChatGPT Images 2.5" : t('topBar.modelSelector.title')}
        aria-label={t('topBar.modelSelector.title')}
        aria-expanded={isAiSlopModelLocked ? false : showModelMenu}
      >
        {activeImageGenerationModel === 'chatgpt-images-2-5' ? (
          <Shield size={12} className="text-foreground-muted" />
        ) : (
          <Sparkles size={12} className="text-foreground-muted" />
        )}
        <span className="whitespace-nowrap">{activeModelCopy.shortLabel}</span>
        <ChevronDown size={10} className={cn("transition-transform", showModelMenu && "rotate-180")} />
      </button>

      {showModelMenu && (
        <div
          ref={modelMenuRef}
          className={cn(
            "absolute top-full mt-2 w-72 rounded-xl border border-border bg-surface-elevated p-2 shadow-elevated z-50 animate-fade-in",
            menuPositionClassName
          )}
        >
          <div className="px-2 pb-2 pt-1">
            <div className="text-[10px] font-bold uppercase tracking-wider text-foreground-muted">
              {t('topBar.modelSelector.title')}
            </div>
          </div>
          <div className="space-y-1">
            {selectableImageGenerationModels.map((model) => {
              const copy = getModelCopy(model);
              const selected = activeImageGenerationModel === model;
              const Icon = model === 'chatgpt-images-2-5' ? Shield : Sparkles;

              return (
                <div key={model}>
                  <button
                    type="button"
                    onClick={() => handleModelChange(model)}
                    className={cn(
                      "flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left transition-colors",
                      selected
                        ? "bg-foreground text-background"
                        : "text-foreground-secondary hover:bg-surface-sunken hover:text-foreground"
                    )}
                  >
                    <Icon size={14} className={cn("mt-0.5 shrink-0", selected ? "text-background" : "text-foreground-muted")} />
                    <span className="min-w-0">
                      <span className="flex items-center gap-1.5 text-xs font-bold leading-tight">
                        <span>{copy.label}</span>
                      </span>
                      <span className={cn("mt-1 block text-[10px] leading-snug", selected ? "text-background/75" : "text-foreground-muted")}>
                        {copy.description}
                      </span>
                      <span className={cn("mt-1 block text-[9px] font-semibold uppercase leading-snug tracking-wide", selected ? "text-background/70" : "text-foreground-muted")}>
                        {copy.bestFor}
                      </span>
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );

  const getGenerateLabel = () => {
    switch (state.mode) {
      case 'masterplan': return t('generation.generateMasterplan');
      case 'exploded': return t('generation.generateExplodedView');
      case 'section': return t('generation.generateSection');
      case 'multi-angle': return t('generation.generateAngles');
      case 'upscale': return t('generation.upscaleImage');
      case 'img-to-cad': return t('generation.convertToCAD');
      case 'video': return t('generation.generateVideo');
      case 'pdf-compression': return t('generation.compressPdfs');
      case 'visual-edit': return t('generation.applyEdits');
      case 'angle-change': return t('generation.changeAngle');
      case 'material-validation': return t('generation.runValidation');
      case 'render-sketch': return t('generation.renderSketch');
      case 'document-translate': return t('generation.translateDocument');
      case 'bilingual-contract': return t('generation.createBilingualContract');
      case 'cv-convert': return t('generation.convertCvs');
      case 'layers': return t('generation.extractLayers');
      default: return t('generation.generateRender');
    }
  };
  const generationProgress = getGenerationProgressPercent(state.progress);
  const generationStageLabel = state.generationStage
    ? t(GENERATION_STAGE_LABEL_KEYS[state.generationStage])
    : t('generation.generating');

  return (
    <>
    <header className="h-auto lg:h-16 bg-surface-elevated border-b border-border flex items-center justify-between px-3 lg:px-6 py-2 lg:py-0 shrink-0 z-40 shadow-sm relative">
      {isMobile ? (
        <div className="flex w-full items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => onToggleMobilePanel?.('workflow')}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-xl py-1 pr-2 text-left active:scale-[0.99]"
            title={t('leftSidebar.workflow')}
          >
            <div className="w-8 h-8 bg-foreground rounded-lg flex items-center justify-center shadow-md shrink-0">
              <span className="text-surface-elevated font-bold text-sm">AV</span>
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-bold leading-tight">{t('app.title')}</h1>
              <p className="truncate text-[11px] text-foreground-muted">
                {t(MOBILE_WORKFLOW_LABEL_KEYS[state.mode] || 'workflows.render3d')}
              </p>
            </div>
          </button>

          <input type="file" ref={fileInputRef} onChange={handleImport} className="hidden" accept="application/json" />

          <div className="flex items-center gap-1.5">
            <div className="relative shrink-0">
              <button
                ref={languageButtonRef}
                onClick={() => setShowLanguageMenu(!showLanguageMenu)}
                className="flex h-9 items-center gap-1.5 rounded-full bg-surface-sunken px-2.5 text-[10px] font-semibold text-foreground-muted transition-colors hover:bg-surface-elevated hover:text-foreground"
                title={t('topBar.language')}
              >
                <span>{getLanguageLabel()}</span>
                <ChevronDown size={10} className={cn("transition-transform", showLanguageMenu && "rotate-180")} />
              </button>

              {showLanguageMenu && (
                <div
                  ref={languageMenuRef}
                  className="absolute right-0 top-full z-50 mt-2 w-16 origin-top-right rounded-lg border border-border bg-surface-elevated p-1 shadow-elevated"
                >
                  {APP_LANGUAGES.map((language) => (
                    <button
                      key={language.code}
                      onClick={() => handleLanguageChange(language.code)}
                      className={cn(
                        "w-full rounded-md px-2 py-1.5 text-center text-[10px] font-semibold uppercase transition-colors",
                        activeLanguage === language.code
                          ? "bg-foreground text-background"
                          : "text-foreground-secondary hover:bg-surface-sunken hover:text-foreground"
                      )}
                      title={language.title}
                    >
                      {language.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="relative shrink-0">
              <button
                ref={projectButtonRef}
                onClick={() => setShowProjectMenu(!showProjectMenu)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-sunken text-foreground-muted transition-colors hover:bg-surface-elevated hover:text-foreground"
                title={t('topBar.saveProject')}
              >
                {user?.picture ? (
                  <img
                    src={user.picture}
                    alt={user.name || ''}
                    referrerPolicy="no-referrer"
                    className="h-7 w-7 rounded-full object-cover"
                  />
                ) : (
                  <MoreVertical size={16} />
                )}
              </button>

              {showProjectMenu && (
                <div
                  ref={projectMenuRef}
                  className="absolute right-0 top-full z-50 mt-2 w-56 origin-top-right rounded-xl border border-border bg-surface-elevated p-2 shadow-elevated"
                >
                  <div className="border-b border-border-subtle px-2 pb-2 pt-1">
                    <div className="truncate text-xs font-bold text-foreground">{user?.name || t('app.title')}</div>
                    <div className="truncate text-[10px] text-foreground-muted">{user?.email || t('app.subtitle')}</div>
                  </div>
                  <button
                    onClick={() => {
                      setShowProjectMenu(false);
                      handleReset();
                    }}
                    className="mt-2 flex w-full items-center gap-2 rounded-lg px-2 py-2 text-[11px] font-semibold text-foreground-muted transition-colors hover:bg-red-50 hover:text-red-600"
                  >
                    <RotateCcw size={14} />
                    {t('topBar.resetProject')}
                  </button>
                  <button
                    onClick={() => {
                      setShowProjectMenu(false);
                      fileInputRef.current?.click();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-[11px] font-semibold text-foreground-muted transition-colors hover:bg-surface-sunken hover:text-foreground"
                  >
                    <FolderOpen size={14} />
                    {t('topBar.loadProject')}
                  </button>
                  <button
                    onClick={() => {
                      setShowProjectMenu(false);
                      handleExportProject();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-[11px] font-semibold text-foreground-muted transition-colors hover:bg-surface-sunken hover:text-foreground"
                  >
                    <FileJson size={14} />
                    {t('topBar.saveProject')}
                  </button>
                  <div className="my-2 h-px bg-border-subtle" />
                  <button
                    onClick={() => {
                      setShowProjectMenu(false);
                      setShowFeedbackDialog(true);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-[11px] font-semibold text-foreground-muted transition-colors hover:bg-surface-sunken hover:text-foreground"
                  >
                    <Flag size={14} />
                    {t('feedback.reportButton')}
                  </button>
                  {isFeedbackAdmin && (
                    <button
                      onClick={() => {
                        setShowProjectMenu(false);
                        setShowAdminDashboard(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-[11px] font-semibold text-foreground-muted transition-colors hover:bg-surface-sunken hover:text-foreground"
                    >
                      <Shield size={14} />
                      {t('feedback.adminButton')}
                    </button>
                  )}
                  <a
                    href="/docs/"
                    onClick={() => {
                      setShowProjectMenu(false);
                      handleDocsNavigation();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-[11px] font-semibold text-foreground-muted transition-colors hover:bg-surface-sunken hover:text-foreground"
                  >
                    <BookOpen size={14} />
                    User Manual
                  </a>
                  <button
                    onClick={() => logout()}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-[11px] font-semibold text-foreground-muted transition-colors hover:bg-red-50 hover:text-red-600"
                  >
                    <LogOut size={14} />
                    Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="relative flex items-center justify-between gap-2 xl:gap-3 w-full">
      {/* Left: Branding & Utility */}
      <div className="flex items-center gap-2 min-[1120px]:gap-3 xl:gap-4 min-[1800px]:gap-6 min-w-0 max-w-[calc(50%_-_230px)] min-[1120px]:max-w-[calc(50%_-_220px)] min-[1800px]:max-w-[calc(50%_-_226px)]">
        <div className="flex items-center gap-2 select-none shrink-0">
          <div className="w-8 h-8 bg-foreground rounded-lg flex items-center justify-center shadow-md shrink-0">
            <span className="text-surface-elevated font-bold text-sm">AV</span>
          </div>
          <div className="flex flex-col shrink-0">
            <h1 className="font-bold text-sm leading-tight whitespace-nowrap">{t('app.title')}</h1>
            <p className="text-[10px] text-foreground-muted whitespace-nowrap">{t('app.subtitle')}</p>
          </div>
        </div>

        <div className="h-6 w-px bg-border-strong shrink-0" />

          <div className="hidden min-[1800px]:flex items-center gap-1 bg-surface-sunken p-1 rounded-lg border border-border-subtle shrink-0">
            <button
              onClick={handleUndoSelection}
              disabled={!canUndoSelection}
              className={cn(
                "p-1.5 text-foreground-secondary rounded-md transition-all",
                canUndoSelection
                  ? "hover:text-foreground hover:bg-surface-elevated"
                  : "opacity-40 cursor-not-allowed"
              )}
              title={t('topBar.undo')}
            >
              <Undo size={14} />
            </button>
            <button
              onClick={handleRedoSelection}
              disabled={!canRedoSelection}
              className={cn(
                "p-1.5 text-foreground-secondary rounded-md transition-all",
                canRedoSelection
                  ? "hover:text-foreground hover:bg-surface-elevated"
                  : "opacity-40 cursor-not-allowed"
              )}
              title={t('topBar.redo')}
            >
              <Redo size={14} />
            </button>
          
          <div className="w-px h-3 bg-border mx-1" />

          {/* Clear Image Button */}
          <button 
             onClick={handleClearImage}
             disabled={!state.uploadedImage}
             className={cn(
               "p-1.5 rounded-md transition-all",
               !state.uploadedImage 
                 ? "text-foreground-muted/30 cursor-not-allowed" 
                 : "text-foreground-secondary hover:text-red-600 hover:bg-surface-elevated"
             )}
             title={t('topBar.clearImage')}
          >
             <Trash2 size={14} />
          </button>

          <div className="w-px h-3 bg-border mx-1" />

          {/* Canvas Controls: Fit & Split */}
          <button
            onClick={handleFitToScreen}
            disabled={!state.uploadedImage}
            className={cn(
               "p-1.5 rounded-md transition-all",
               !state.uploadedImage
                  ? "text-foreground-muted/30 cursor-not-allowed"
                  : "text-foreground-secondary hover:text-foreground hover:bg-surface-elevated"
            )}
            title={t('topBar.fitToScreen')}
          >
            <Minimize2 size={14} />
          </button>

          {!isVideoMode && state.mode !== 'visual-edit' && (
            <button
               onClick={handleToggleSplit}
               disabled={!state.uploadedImage}
               className={cn(
                  "p-1.5 rounded-md transition-all",
                  !state.uploadedImage
                     ? "text-foreground-muted/30 cursor-not-allowed"
                     : state.workflow.canvasSync
                        ? "text-foreground bg-surface-elevated shadow-sm"
                        : "text-foreground-secondary hover:text-foreground hover:bg-surface-elevated"
               )}
               title={t('topBar.toggleSplitView')}
            >
               <Columns size={14} />
            </button>
          )}

          <div className="w-px h-3 bg-border mx-1" />

          <button
            className="p-1.5 text-foreground-secondary hover:text-foreground hover:bg-surface-elevated rounded-md transition-all"
            onClick={() => handleZoom(-0.25)}
            title={t('topBar.zoomOut')}
          >
            <ZoomOut size={14} />
          </button>
          <span className="text-[10px] font-mono w-10 text-center text-foreground-muted select-none">
             {Math.round(state.canvas.zoom * 100)}%
          </span>
          <button
            className="p-1.5 text-foreground-secondary hover:text-foreground hover:bg-surface-elevated rounded-md transition-all"
            onClick={() => handleZoom(0.25)}
            title={t('topBar.zoomIn')}
          >
            <ZoomIn size={14} />
          </button>

          {!isVideoMode && (
            <>
              <div className="w-px h-3 bg-border mx-1" />
              <div className="flex items-center gap-1 px-1">
                <span className="text-[9px] font-bold uppercase tracking-wider text-foreground-muted px-1">
                  {t('topBar.resolution')}
                </span>
                <div className="flex items-center gap-1 bg-surface-elevated/70 rounded-md p-0.5">
                  {resolutionOptions.map((option) => (
                    <button
                      key={option.value}
                      onClick={() => handleResolutionChange(option.value)}
                      className={cn(
                        "px-2 py-1 text-[10px] font-semibold rounded-md transition-all",
                        state.output.resolution === option.value
                          ? "bg-foreground text-background shadow-sm"
                          : "text-foreground-secondary hover:text-foreground hover:bg-surface-elevated"
                      )}
                      title={option.title || `Set ${option.label} output resolution`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Mobile Controls - Compact Dropdown */}
        <div className="min-[1800px]:hidden relative shrink-0">
          <button
            ref={controlsButtonRef}
            onClick={() => setShowControlsMenu(!showControlsMenu)}
            className="flex items-center gap-1.5 min-[1120px]:gap-2 px-2.5 min-[1120px]:px-3 py-1.5 bg-surface-sunken rounded-lg border border-border-subtle hover:bg-surface-elevated transition-all"
            title={t('topBar.controls')}
          >
            <SlidersHorizontal size={12} className="text-foreground-secondary" />
            <span className="hidden min-[1120px]:inline text-[10px] font-bold uppercase tracking-wider text-foreground-secondary whitespace-nowrap">
              {t('topBar.controls')}
            </span>
            <ChevronDown size={10} className={cn("text-foreground-muted transition-transform", showControlsMenu && "rotate-180")} />
          </button>

          {/* Dropdown Panel */}
          {showControlsMenu && (
            <div
              ref={controlsMenuRef}
              className="absolute left-0 top-full mt-2 w-56 bg-surface-elevated rounded-xl shadow-elevated border border-border z-50 animate-fade-in origin-top-left"
            >
              {/* Quick Actions Grid */}
              <div className="p-2.5 border-b border-border-subtle">
                <div className="grid grid-cols-3 sm:grid-cols-5 gap-1">
                  <button
                    onClick={handleUndoSelection}
                    disabled={!canUndoSelection}
                    className={cn(
                      "flex flex-col items-center gap-0.5 p-1.5 rounded-md transition-all",
                      canUndoSelection
                        ? "text-foreground-secondary hover:text-foreground hover:bg-surface-sunken"
                        : "text-foreground-muted/30 cursor-not-allowed"
                    )}
                    title={t('topBar.undo')}
                  >
                    <Undo size={13} />
                    <span className="text-[7.5px] font-medium uppercase tracking-wide">{t('topBar.undo')}</span>
                  </button>
                  <button
                    onClick={handleRedoSelection}
                    disabled={!canRedoSelection}
                    className={cn(
                      "flex flex-col items-center gap-0.5 p-1.5 rounded-md transition-all",
                      canRedoSelection
                        ? "text-foreground-secondary hover:text-foreground hover:bg-surface-sunken"
                        : "text-foreground-muted/30 cursor-not-allowed"
                    )}
                    title={t('topBar.redo')}
                  >
                    <Redo size={13} />
                    <span className="text-[7.5px] font-medium uppercase tracking-wide">{t('topBar.redo')}</span>
                  </button>
                  <button
                    onClick={handleFitToScreen}
                    disabled={!state.uploadedImage}
                    className={cn(
                      "flex flex-col items-center gap-0.5 p-1.5 rounded-md transition-all",
                      !state.uploadedImage
                        ? "text-foreground-muted/30 cursor-not-allowed"
                        : "text-foreground-secondary hover:text-foreground hover:bg-surface-sunken"
                    )}
                    title={t('topBar.fitToScreen')}
                  >
                    <Minimize2 size={13} />
                    <span className="text-[7.5px] font-medium uppercase tracking-wide">Fit</span>
                  </button>
                  {!isVideoMode && state.mode !== 'visual-edit' && (
                    <button
                      onClick={handleToggleSplit}
                      disabled={!state.uploadedImage}
                      className={cn(
                        "flex flex-col items-center gap-0.5 p-1.5 rounded-md transition-all",
                        !state.uploadedImage
                          ? "text-foreground-muted/30 cursor-not-allowed"
                          : state.workflow.canvasSync
                            ? "text-foreground bg-surface-sunken"
                            : "text-foreground-secondary hover:text-foreground hover:bg-surface-sunken"
                      )}
                      title={t('topBar.toggleSplitView')}
                    >
                      <Columns size={13} />
                      <span className="text-[7.5px] font-medium uppercase tracking-wide">Split</span>
                    </button>
                  )}
                  <button
                    onClick={handleClearImage}
                    disabled={!state.uploadedImage}
                    className={cn(
                      "flex flex-col items-center gap-0.5 p-1.5 rounded-md transition-all",
                      !state.uploadedImage
                        ? "text-foreground-muted/30 cursor-not-allowed"
                        : "text-foreground-secondary hover:text-red-600 hover:bg-red-50"
                    )}
                    title={t('topBar.clearImage')}
                  >
                    <Trash2 size={13} />
                    <span className="text-[7.5px] font-medium uppercase tracking-wide">Clear</span>
                  </button>
                </div>
              </div>

              {/* Zoom Controls */}
              <div className="p-2.5 border-b border-border-subtle">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[9px] font-bold uppercase tracking-wider text-foreground-muted">Zoom</span>
                  <span className="text-[10px] font-mono text-foreground-muted">{Math.round(state.canvas.zoom * 100)}%</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => handleZoom(-0.25)}
                    className="flex-1 p-1.5 bg-surface-sunken rounded-md hover:bg-surface-sunken/80 transition-all"
                    title={t('topBar.zoomOut')}
                  >
                    <ZoomOut size={13} className="mx-auto text-foreground-secondary" />
                  </button>
                  <button
                    onClick={() => handleZoom(0.25)}
                    className="flex-1 p-1.5 bg-surface-sunken rounded-md hover:bg-surface-sunken/80 transition-all"
                    title={t('topBar.zoomIn')}
                  >
                    <ZoomIn size={13} className="mx-auto text-foreground-secondary" />
                  </button>
                </div>
              </div>

              {/* Resolution Selector */}
              {!isVideoMode && (
                <div className="p-2.5">
                  <span className="text-[9px] font-bold uppercase tracking-wider text-foreground-muted block mb-1.5">
                    {t('topBar.resolution')}
                  </span>
                  <div className="grid grid-cols-3 gap-1">
                    {resolutionOptions.map((option) => (
                      <button
                        key={option.value}
                        onClick={() => handleResolutionChange(option.value)}
                        className={cn(
                          "py-1.5 px-1 text-[10px] font-semibold rounded-md transition-all",
                          state.output.resolution === option.value
                            ? "bg-foreground text-background shadow-sm"
                            : "bg-surface-sunken text-foreground-secondary hover:bg-surface-sunken/80"
                        )}
                        title={option.title || `Set ${option.label} output resolution`}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

      </div>

      {/* Center: Generate Button and Model Selector */}
      <div className="pointer-events-none absolute left-1/2 top-1/2 z-30 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center">
        {state.mode === 'generate-text' ? (
          <div className="pointer-events-auto">
            {renderModelSelector('left-1/2 -translate-x-1/2 origin-top')}
          </div>
        ) : (
          <div className="relative pointer-events-auto">
            {showTopBarImageModelSelector && (
              <div className="absolute right-full top-1/2 mr-2 min-[1120px]:mr-3 -translate-y-1/2">
                {renderModelSelector()}
              </div>
            )}

            <div className="relative">
              <button
                aria-label="generate-trigger"
                onClick={handleGenerate}
                disabled={isDisabled || state.isGenerating}
                className={cn(
                  "relative group flex min-w-[176px] items-center justify-center gap-3 px-8 py-2.5 rounded-full transition-all duration-300 border border-transparent overflow-hidden",
                  isDisabled 
                    ? "bg-surface-sunken text-foreground-muted cursor-not-allowed" 
                    : "bg-foreground text-background shadow-lg hover:scale-105 active:scale-95 hover:shadow-xl hover:border-accent/50"
                )}
              >
                {state.isGenerating && (
                  <div
                    aria-hidden="true"
                    className="absolute inset-y-0 left-0 bg-accent/25 transition-[width] duration-500 ease-out"
                    style={{ width: `${generationProgress}%` }}
                  />
                )}
                {/* Animated Background Gradient for Active State */}
                {!isDisabled && !state.isGenerating && (
                  <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/10 to-transparent translate-x-[-100%] group-hover:translate-x-[100%] transition-transform duration-1000 ease-in-out" />
                )}

                {state.isGenerating ? (
                  <>
                    <Loader2 className="relative z-10 shrink-0 animate-spin" size={18} />
                    <div className="relative z-10 flex min-w-0 flex-col items-start leading-none">
                      <span className="max-w-[116px] truncate text-xs font-bold">{generationStageLabel}</span>
                      <span className="text-[9px] opacity-80 font-mono tabular-nums">{generationProgress}%</span>
                    </div>
                  </>
                ) : (
                  <>
                    {state.mode === 'document-translate' ? (
                      <Languages size={18} className={cn("relative z-10 shrink-0", !isDisabled && "group-hover:text-accent transition-colors")} />
                    ) : state.mode === 'bilingual-contract' ? (
                      <Columns2 size={18} className={cn("relative z-10 shrink-0", !isDisabled && "group-hover:text-accent transition-colors")} />
                    ) : state.mode === 'cv-convert' ? (
                      <FileStack size={18} className={cn("relative z-10 shrink-0", !isDisabled && "group-hover:text-accent transition-colors")} />
                    ) : (
                      <Sparkles size={18} className={cn("relative z-10 shrink-0", !isDisabled && "group-hover:text-accent transition-colors")} />
                    )}
                    <span className="relative z-10 font-bold text-sm tracking-wide">{getGenerateLabel()}</span>
                  </>
                )}
              </button>
            </div>

            {state.isGenerating && (
              <div className="absolute left-full top-1/2 ml-2 -translate-y-1/2 origin-left animate-cancel-emerge">
                <button
                  aria-label="cancel-generation"
                  onClick={cancelGeneration}
                  className="flex items-center gap-2 px-3 py-2.5 rounded-full shadow-elevated bg-red-600 text-white hover:bg-red-500 active:scale-95 transition-all duration-200"
                >
                  <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                  <span className="text-[10px] font-semibold uppercase tracking-wider">{t('generation.cancel')}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Right: Actions */}
      <div className="flex items-center justify-end gap-1 xl:gap-2 2xl:gap-3 min-w-0 max-w-[calc(50%_-_116px)] relative ml-auto">
        {/* Subtle Project Management Tools */}
        <div className="hidden xl:flex items-center gap-1 mr-2 shrink-0">
            <button
              onClick={handleReset}
              className="p-2 text-foreground-muted hover:text-red-600 hover:bg-red-50 rounded-full transition-colors"
              title={t('topBar.resetProject')}
            >
              <RotateCcw size={16} />
            </button>

            <input type="file" ref={fileInputRef} onChange={handleImport} className="hidden" accept="application/json" />
            <button
              onClick={() => fileInputRef.current?.click()}
              className="p-2 text-foreground-muted hover:text-foreground hover:bg-surface-sunken rounded-full transition-colors"
              title={t('topBar.loadProject')}
            >
              <FolderOpen size={16} />
            </button>

            {/* Save Project Button */}
            <button
              onClick={handleExportProject}
              className="h-9 w-9 rounded-full text-foreground-muted hover:text-foreground hover:bg-surface-sunken transition-colors flex items-center justify-center"
              title={t('topBar.saveProject')}
            >
              <Save size={16} />
            </button>
        </div>

        <div className="hidden xl:flex items-center gap-1 shrink-0">
          <button
            onClick={() => setShowFeedbackDialog(true)}
            aria-label={t('feedback.reportButton')}
            className="h-9 w-9 rounded-full border border-border text-foreground-secondary hover:text-foreground hover:bg-surface-sunken transition-colors flex items-center justify-center"
            title={t('feedback.reportButton')}
          >
            <Flag size={15} />
          </button>
          {isFeedbackAdmin && (
            <button
              onClick={() => setShowAdminDashboard(true)}
              aria-label={t('feedback.adminButton')}
              className="h-9 w-9 rounded-full border border-border text-foreground-secondary hover:text-foreground hover:bg-surface-sunken transition-colors flex items-center justify-center"
              title={t('feedback.adminButton')}
            >
              <Shield size={15} />
            </button>
          )}
        </div>

        {/* Download Button Group */}
        <div className="relative shrink-0">
          <div
            className={cn(
              "h-9 rounded-lg transition-all duration-200 flex items-stretch text-xs font-bold border overflow-hidden",
              canUseDownloadControls
                ? "bg-surface-elevated text-foreground border-border hover:border-foreground-muted shadow-sm"
                : "bg-surface-sunken text-foreground-muted border-transparent cursor-not-allowed"
            )}
          >
            <button
              onClick={handleDefaultDownload}
              disabled={!canUseDownloadControls}
              className="h-full flex items-center gap-2 pl-4 pr-3 transition-colors hover:bg-surface-sunken disabled:cursor-not-allowed disabled:hover:bg-transparent"
              title={!state.uploadedImage ? t('generation.generateOutputFirst') : state.isGenerating ? t('generation.generating') : t('topBar.download')}
            >
              {isVideoMode ? <Video size={14} /> : <Download size={14} />}
              <span className="hidden xl:inline">{t('topBar.download')}</span>
            </button>
            <div className={cn("my-1.5 w-px shrink-0", canUseDownloadControls ? "bg-foreground/20" : "bg-border/50")} />
            <button
              onClick={handleDownloadClick}
              disabled={!canUseDownloadControls}
              className={cn(
                "h-full w-9 flex items-center justify-end pr-2 transition-colors disabled:cursor-not-allowed disabled:bg-transparent",
                canUseDownloadControls && "bg-surface-sunken/50 hover:bg-foreground hover:text-background"
              )}
              title={!state.uploadedImage ? t('generation.generateOutputFirst') : state.isGenerating ? t('generation.generating') : t('topBar.downloadSettings')}
              aria-label={t('topBar.downloadSettings')}
            >
              <ChevronDown size={12} className={cn("transition-transform", showDownloadMenu && "rotate-180")} />
            </button>
          </div>

          {/* Download Pop-up Menu */}
          {showDownloadMenu && canUseDownloadControls && (
            <div className="absolute top-full right-0 mt-2 w-72 bg-surface-elevated rounded-xl shadow-elevated border border-border p-4 z-50 animate-fade-in origin-top-right">
              <div className="flex items-center justify-between mb-3 pb-2 border-b border-border-subtle">
                <span className="text-xs font-bold text-foreground uppercase tracking-wider">{t('topBar.downloadSettings')}</span>
                <button onClick={() => setShowDownloadMenu(false)} className="text-foreground-muted hover:text-foreground" title={t('topBar.close')}><X size={14}/></button>
              </div>
              
              <div className="space-y-4">
                 {isVideoMode ? (
                   /* VIDEO SPECIFIC OPTIONS */
                   <>
                      <div className="space-y-2">
                        <label className="text-xs text-foreground-secondary font-medium">{t('topBar.videoResolution')}</label>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <button 
                              onClick={() => setDownloadResolution('full')} 
                              className={cn(
                                "flex flex-col items-center justify-center p-2 border rounded transition-all",
                                downloadResolution === 'full' 
                                  ? "bg-foreground text-background border-foreground shadow-sm" 
                                  : "bg-surface-sunken border-transparent hover:border-border text-foreground-secondary"
                              )}
                            >
                              <span className="flex items-center gap-1">
                                  <Film size={10} />
                                  <span className="text-xs font-bold">4K UHD</span>
                              </span>
                              <span className={cn("text-[9px]", downloadResolution === 'full' ? "text-white/70" : "text-foreground-muted")}>2160p</span>
                            </button>
                            <button 
                              onClick={() => setDownloadResolution('medium')} 
                              className={cn(
                                "flex flex-col items-center justify-center p-2 border rounded transition-all",
                                downloadResolution === 'medium' 
                                  ? "bg-foreground text-background border-foreground shadow-sm" 
                                  : "bg-surface-sunken border-transparent hover:border-border text-foreground-secondary"
                              )}
                            >
                              <span className="flex items-center gap-1">
                                  <MonitorPlay size={10} />
                                  <span className="text-xs font-bold">HD</span>
                              </span>
                              <span className={cn("text-[9px]", downloadResolution === 'medium' ? "text-white/70" : "text-foreground-muted")}>1080p</span>
                            </button>
                        </div>
                      </div>

                      <div className="space-y-2">
                         <label className="text-xs text-foreground-secondary font-medium">{t('topBar.format')}</label>
                         <div className="grid grid-cols-1 gap-2">
                            <div className="p-2 border border-foreground bg-surface-sunken rounded text-center opacity-70 cursor-not-allowed">
                               <span className="text-xs font-bold">MP4</span>
                               <span className="block text-[9px] text-foreground-muted">{t('topBar.universalVideoFormat')}</span>
                            </div>
                         </div>
                      </div>
                   </>
                 ) : (
                   /* IMAGE SPECIFIC OPTIONS */
                   <>
                    <div className="space-y-2">
                        <label className="text-xs text-foreground-secondary font-medium">{t('topBar.format')}</label>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <button
                              onClick={() => setDownloadFormat('jpg')}
                              className={cn(
                                "flex flex-col items-center justify-center p-2 border rounded transition-all",
                                downloadFormat === 'jpg'
                                  ? "bg-foreground text-background border-foreground shadow-sm"
                                  : "bg-surface-sunken border-transparent hover:border-border text-foreground-secondary"
                              )}
                          >
                              <span className="text-xs font-bold">JPG</span>
                              <span className={cn("text-[9px]", downloadFormat === 'jpg' ? "text-white/70" : "text-foreground-muted")}>{t('topBar.compact')}</span>
                          </button>
                          <button
                              onClick={() => setDownloadFormat('png')}
                              className={cn(
                                "flex flex-col items-center justify-center p-2 border rounded transition-all",
                                downloadFormat === 'png'
                                  ? "bg-foreground text-background border-foreground shadow-sm"
                                  : "bg-surface-sunken border-transparent hover:border-border text-foreground-secondary"
                              )}
                          >
                              <span className="text-xs font-bold">PNG</span>
                              <span className={cn("text-[9px]", downloadFormat === 'png' ? "text-white/70" : "text-foreground-muted")}>{t('topBar.lossless')}</span>
                          </button>
                        </div>
                    </div>

                    <div className="space-y-2">
                        <label className="text-xs text-foreground-secondary font-medium">{t('topBar.resolution')}</label>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <button
                              onClick={() => setDownloadResolution('full')}
                              className={cn(
                                "flex flex-col items-center justify-center p-2 border rounded transition-all",
                                downloadResolution === 'full'
                                  ? "bg-foreground text-background border-foreground shadow-sm"
                                  : "bg-surface-sunken border-transparent hover:border-border text-foreground-secondary"
                              )}
                          >
                              <span className="flex items-center gap-1">
                                <Maximize2 size={10} />
                                <span className="text-xs font-bold">{t('topBar.fullRes')}</span>
                              </span>
                              <span className={cn("text-[9px]", downloadResolution === 'full' ? "text-white/70" : "text-foreground-muted")}>{t('topBar.originalSize')}</span>
                          </button>
                          <button
                              onClick={() => setDownloadResolution('medium')}
                              className={cn(
                                "flex flex-col items-center justify-center p-2 border rounded transition-all",
                                downloadResolution === 'medium'
                                  ? "bg-foreground text-background border-foreground shadow-sm"
                                  : "bg-surface-sunken border-transparent hover:border-border text-foreground-secondary"
                              )}
                          >
                              <span className="flex items-center gap-1">
                                <Minimize2 size={10} />
                                <span className="text-xs font-bold">{t('topBar.medium')}</span>
                              </span>
                              <span className={cn("text-[9px]", downloadResolution === 'medium' ? "text-white/70" : "text-foreground-muted")}>{t('topBar.scalePercent')}</span>
                          </button>
                        </div>
                    </div>
                   </>
                 )}

                 <div className="h-px bg-border-subtle my-2" />

                 <button
                  onClick={performDownload}
                  className="w-full py-2.5 bg-foreground text-background rounded-lg text-xs font-bold hover:bg-foreground/90 transition-colors flex items-center justify-center gap-2 shadow-sm"
                 >
                    <FileDown size={14} />
                    {t('topBar.downloadNow')}
                 </button>
              </div>
            </div>
          )}
        </div>

        {/* User Profile & Logout */}
        <div className="flex items-center gap-2 pl-2 border-l border-border-subtle shrink-0">
          {user?.picture && (
            <img
              src={user.picture}
              alt={user.name || ''}
              referrerPolicy="no-referrer"
              className="w-7 h-7 rounded-full object-cover border border-border"
            />
          )}
          <div className="relative shrink-0">
            <button
              ref={languageButtonRef}
              onClick={() => setShowLanguageMenu(!showLanguageMenu)}
              className="flex h-7 min-w-9 items-center justify-center gap-1.5 rounded-full border border-border-subtle bg-surface-elevated px-2 py-1 text-[10px] font-semibold text-foreground-muted hover:text-foreground hover:bg-surface-sunken transition-colors"
              title={t('topBar.language')}
            >
              <span>{getLanguageLabel()}</span>
              <ChevronDown size={10} className={cn("transition-transform", showLanguageMenu && "rotate-180")} />
            </button>

            {showLanguageMenu && (
              <div
                ref={languageMenuRef}
                className="absolute right-0 top-full mt-1 w-16 bg-surface-elevated rounded-lg shadow-elevated border border-border p-1 z-50 animate-fade-in origin-top-right"
              >
                {APP_LANGUAGES.map((language) => (
                  <button
                    key={language.code}
                    onClick={() => handleLanguageChange(language.code)}
                    className={cn(
                      "w-full text-center px-2 py-1.5 rounded-md text-[10px] font-semibold transition-colors",
                      activeLanguage === language.code
                        ? "bg-foreground text-background"
                        : "text-foreground-secondary hover:bg-surface-sunken hover:text-foreground"
                    )}
                    title={language.title}
                  >
                    {language.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <a
            href="/docs/"
            onClick={handleDocsNavigation}
            className="p-1.5 text-foreground-muted hover:text-foreground hover:bg-surface-elevated rounded-full transition-colors"
            title="User Manual"
          >
            <BookOpen size={15} />
          </a>
          <button
            onClick={() => logout()}
            className="p-1.5 text-foreground-muted hover:text-red-600 hover:bg-red-50 rounded-full transition-colors"
            title="Sign out"
          >
            <LogOut size={15} />
          </button>
        </div>
      </div>
      </div>
      )}
    </header>

    <ClearCanvasConfirmDialog
      open={showClearConfirm}
      onCancel={() => setShowClearConfirm(false)}
      onConfirm={() => {
        dispatch({ type: 'CLEAR_CANVAS' });
        setShowClearConfirm(false);
      }}
    />

    {/* Save Project Modal Overlay */}
    {showSaveInfo && (
      <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm animate-fade-in">
         <div className="w-[450px] bg-background rounded-2xl shadow-2xl border border-border overflow-hidden animate-scale-in">
            <div className="p-6">
               <div className="w-12 h-12 bg-surface-sunken rounded-full flex items-center justify-center mb-4 text-accent">
                  <FileJson size={24} />
               </div>
               <h3 className="text-lg font-bold mb-2">{t('topBar.saveProjectWorkspace')}</h3>
               <p className="text-sm text-foreground-secondary leading-relaxed mb-4">
                  {t('topBar.saveProjectMessage')}
               </p>
               <ul className="space-y-3 mb-6">
                  <li className="flex gap-3 text-xs text-foreground-muted">
                     <CheckCircle2 size={16} className="text-green-600 shrink-0" />
                     <span>{t('topBar.includesHistory')}</span>
                  </li>
                  <li className="flex gap-3 text-xs text-foreground-muted">
                     <CheckCircle2 size={16} className="text-green-600 shrink-0" />
                     <span>{t('topBar.preservesSettings')}</span>
                  </li>
                  <li className="flex gap-3 text-xs text-foreground-muted">
                     <CheckCircle2 size={16} className="text-green-600 shrink-0" />
                     <span>{t('topBar.canBeRestored')}</span>
                  </li>
               </ul>
               <div className="bg-surface-sunken p-3 rounded-lg border border-border-subtle mb-6">
                  <p className="text-[10px] text-foreground-muted uppercase tracking-wider font-bold mb-1">{t('topBar.privacyNotice')}</p>
                  <p className="text-[11px] text-foreground-secondary">
                     {t('topBar.privacyMessage')}
                  </p>
               </div>
               <div className="mb-6">
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-foreground-muted mb-2">
                    {t('topBar.projectNameLabel')}
                  </label>
                  <input
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && canSaveProject) {
                        confirmExportProject();
                      }
                    }}
                    placeholder={t('topBar.projectNamePlaceholder')}
                    className="w-full h-9 px-3 text-xs bg-surface-elevated border border-border rounded-lg text-foreground placeholder:text-foreground-muted focus:outline-none focus:border-accent transition-colors"
                  />
               </div>
               <div className="flex gap-3">
                  <button
                     onClick={() => setShowSaveInfo(false)}
                     className="flex-1 py-2.5 text-xs font-bold text-foreground border border-border rounded-lg hover:bg-surface-sunken transition-colors"
                  >
                     {t('topBar.cancel')}
                  </button>
                  <button
                     onClick={confirmExportProject}
                     disabled={!canSaveProject}
                     className={cn(
                       "flex-1 py-2.5 text-xs font-bold rounded-lg transition-colors shadow-sm",
                       canSaveProject
                         ? "text-white bg-foreground hover:bg-foreground/90"
                         : "text-foreground-muted bg-surface-sunken cursor-not-allowed"
                     )}
                  >
                     {t('topBar.confirmSave')}
                  </button>
               </div>
            </div>
         </div>
      </div>
    )}

    <FeedbackReportDialog
      open={showFeedbackDialog}
      onClose={() => setShowFeedbackDialog(false)}
    />

    <FeedbackAdminDashboard
      open={showAdminDashboard}
      onClose={() => setShowAdminDashboard(false)}
    />
    </>
  );
};
