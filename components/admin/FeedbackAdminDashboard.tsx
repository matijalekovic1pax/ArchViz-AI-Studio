import React, { useEffect, useMemo, useState } from 'react';
import { Download, ExternalLink, FileText, FolderOpen, Loader2, RefreshCw, ShieldCheck, Trash2, XCircle } from 'lucide-react';
import { nanoid } from 'nanoid';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth/AuthGate';
import { useAppStore } from '../../store';
import { feedbackService } from '../../services/feedbackService';
import { appLogService } from '../../services/appLogService';
import { FeedbackImageMarkupCanvas } from '../feedback/FeedbackImageMarkupCanvas';
import { resolveFeedbackAnnotationImageUrl } from '../../lib/feedbackImageAnnotations';
import type { AppGenerationLogSession, AppRequestLogEntry } from '../../services/apiGateway';
import type {
  AppState,
  FeedbackDocumentAttachment,
  FeedbackImageAnnotation,
  FeedbackReportCategory,
  FeedbackReportDetail,
  FeedbackReportPriority,
  FeedbackReportStatus,
  FeedbackReportSummary,
  FeedbackProjectSnapshot,
  GenerationMode,
} from '../../types';

interface FeedbackAdminDashboardProps {
  open: boolean;
  onClose: () => void;
}

const STATUS_OPTIONS: FeedbackReportStatus[] = ['new', 'triaged', 'in_progress', 'resolved', 'closed'];
const PRIORITY_OPTIONS: FeedbackReportPriority[] = ['low', 'normal', 'high', 'urgent'];
const CATEGORY_OPTIONS: Array<FeedbackReportCategory | ''> = ['', 'bug', 'quality', 'ux', 'performance', 'feature_request', 'other'];
const LOG_STATUS_OPTIONS: Array<AppGenerationLogSession['status'] | ''> = ['', 'started', 'running', 'completed', 'failed', 'cancelled'];
const LOG_PROVIDER_OPTIONS = ['', 'gemini', 'openai', 'veo', 'kling', 'convertapi', 'ilovepdf', 'pdf-compression', 'url-fetch'];

const ADMIN_EMAIL = 'matija.lekovic@1pax.com';

const WORKFLOW_LABEL_KEY_BY_MODE: Record<GenerationMode, string> = {
  'generate-text': 'workflows.generateText',
  'render-3d': 'workflows.render3d',
  'scene-compose': 'workflows.sceneCompose',
  'render-cad': 'workflows.renderCad',
  'masterplan': 'workflows.masterplan',
  'visual-edit': 'workflows.visualEdit',
  'angle-change': 'workflows.angleChange',
  'exploded': 'workflows.exploded',
  'section': 'workflows.section',
  'render-sketch': 'workflows.renderSketch',
  'multi-angle': 'workflows.multiAngle',
  'upscale': 'workflows.upscale',
  'img-to-cad': 'workflows.imgToCad',
  'video': 'workflows.video',
  'material-validation': 'workflows.materialValidation',
  'document-translate': 'workflows.documentTranslate',
  'bilingual-contract': 'workflows.bilingualContract',
  'cv-convert': 'workflows.cvConvert',
  'pdf-compression': 'workflows.pdfCompression',
  'headshot': 'workflows.headshot',
  'layers': 'workflows.layers',
};

const downloadJson = (data: unknown, fileName: string) => {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
};

const extractProjectStateFromSnapshot = (snapshot: any): AppState | null => {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const candidate = snapshot?.appState ?? snapshot;
  if (!candidate || typeof candidate !== 'object') return null;
  if (!('workflow' in candidate) || !('mode' in candidate)) return null;
  return candidate as AppState;
};

const estimateDataUrlSize = (dataUrl: string): number => {
  const commaIndex = dataUrl.indexOf(',');
  if (commaIndex === -1) return 0;
  const payload = dataUrl.slice(commaIndex + 1);
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
};

const formatFileSize = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const formatDuration = (durationMs?: number | null): string => {
  if (!Number.isFinite(Number(durationMs)) || !durationMs) return '-';
  if (durationMs < 1000) return `${durationMs} ms`;
  const seconds = durationMs / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.round(seconds % 60);
  return `${minutes}m ${remainder}s`;
};

const formatJson = (value: unknown): string => {
  if (value == null) return '{}';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

const cx = (...classes: Array<string | false | null | undefined>) => classes.filter(Boolean).join(' ');

const LOG_STATUS_STYLES: Record<AppGenerationLogSession['status'], { chip: string; card: string; rail: string; dot: string }> = {
  completed: {
    chip: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    card: 'border-emerald-200 bg-emerald-50/55',
    rail: 'bg-emerald-500',
    dot: 'bg-emerald-500',
  },
  failed: {
    chip: 'border-red-200 bg-red-50 text-red-800',
    card: 'border-red-300 bg-red-50/75',
    rail: 'bg-red-500',
    dot: 'bg-red-500',
  },
  cancelled: {
    chip: 'border-zinc-300 bg-zinc-100 text-zinc-700',
    card: 'border-zinc-300 bg-zinc-100/70',
    rail: 'bg-zinc-400',
    dot: 'bg-zinc-400',
  },
  running: {
    chip: 'border-sky-200 bg-sky-50 text-sky-800',
    card: 'border-sky-200 bg-sky-50/60',
    rail: 'bg-sky-500',
    dot: 'bg-sky-500',
  },
  started: {
    chip: 'border-amber-200 bg-amber-50 text-amber-800',
    card: 'border-amber-200 bg-amber-50/65',
    rail: 'bg-amber-500',
    dot: 'bg-amber-500',
  },
};

const PROVIDER_STYLES: Record<string, string> = {
  openai: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  gemini: 'border-violet-200 bg-violet-50 text-violet-800',
  veo: 'border-fuchsia-200 bg-fuchsia-50 text-fuchsia-800',
  kling: 'border-cyan-200 bg-cyan-50 text-cyan-800',
  convertapi: 'border-orange-200 bg-orange-50 text-orange-800',
  ilovepdf: 'border-rose-200 bg-rose-50 text-rose-800',
  'pdf-compression': 'border-stone-300 bg-stone-100 text-stone-700',
  'url-fetch': 'border-blue-200 bg-blue-50 text-blue-800',
  feedback: 'border-yellow-200 bg-yellow-50 text-yellow-800',
};

const getLogStatusStyle = (status?: AppGenerationLogSession['status'] | null) =>
  LOG_STATUS_STYLES[status || 'running'] || LOG_STATUS_STYLES.running;

const getProviderStyle = (provider?: string | null) =>
  PROVIDER_STYLES[String(provider || '').toLowerCase()] || 'border-border bg-surface text-foreground-secondary';

const getEventStyle = (event: AppRequestLogEntry) => {
  if (event.error_message || event.event_type.includes('failed') || Number(event.status_code) >= 400) {
    return {
      card: 'border-red-200 bg-red-50/70',
      chip: 'border-red-200 bg-red-100 text-red-800',
      rail: 'bg-red-500',
    };
  }
  if (event.event_type.startsWith('generation_')) {
    return {
      card: 'border-indigo-200 bg-indigo-50/65',
      chip: 'border-indigo-200 bg-indigo-100 text-indigo-800',
      rail: 'bg-indigo-500',
    };
  }
  if (event.event_type === 'worker_request' || event.event_type === 'gateway_request') {
    return {
      card: 'border-sky-200 bg-sky-50/60',
      chip: 'border-sky-200 bg-sky-100 text-sky-800',
      rail: 'bg-sky-500',
    };
  }
  return {
    card: 'border-border bg-surface-elevated',
    chip: 'border-border bg-surface text-foreground-secondary',
    rail: 'bg-border-strong',
  };
};

const getStatusCodeStyle = (statusCode?: number | null) => {
  if (!statusCode) return 'border-border bg-surface text-foreground-muted';
  if (statusCode >= 500) return 'border-red-200 bg-red-100 text-red-800';
  if (statusCode >= 400) return 'border-orange-200 bg-orange-100 text-orange-800';
  if (statusCode >= 300) return 'border-amber-200 bg-amber-100 text-amber-800';
  return 'border-emerald-200 bg-emerald-100 text-emerald-800';
};

const getDurationStyle = (durationMs?: number | null) => {
  if (!durationMs) return 'border-border bg-surface text-foreground-muted';
  if (durationMs >= 120_000) return 'border-red-200 bg-red-100 text-red-800';
  if (durationMs >= 30_000) return 'border-amber-200 bg-amber-100 text-amber-800';
  return 'border-sky-200 bg-sky-100 text-sky-800';
};

const getPromptPreview = (prompt?: string | null, maxLength = 180): string => {
  const text = (prompt || '').trim().replace(/\s+/g, ' ');
  if (!text) return '-';
  return text.length > maxLength ? `${text.slice(0, maxLength - 1).trim()}...` : text;
};

const sanitizeImageAnnotations = (value: any): FeedbackImageAnnotation[] => {
  if (!Array.isArray(value)) return [];

  return value
    .map((item, index) => {
      const sourceType = item?.sourceType;
      if (sourceType !== 'source' && sourceType !== 'current' && sourceType !== 'history') return null;
      const previewDataUrl =
        typeof item?.previewDataUrl === 'string' &&
        item.previewDataUrl.startsWith('data:image/') &&
        item.previewDataUrl.length <= 3_000_000
          ? item.previewDataUrl
          : undefined;

      const markups = Array.isArray(item?.markups)
        ? item.markups
            .map((markup: any, markupIndex: number) => {
              if (Array.isArray(markup?.points)) {
                const points = markup.points
                  .map((point: any) => {
                    const x = Number(point?.x);
                    const y = Number(point?.y);
                    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
                    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
                    return { x, y };
                  })
                  .filter(Boolean);

                if (points.length >= 3) {
                  return {
                    id: String(markup?.id || `markup-${index + 1}-${markupIndex + 1}`),
                    points,
                  };
                }
              }

              // Legacy circle fallback
              const x = Number(markup?.x);
              const y = Number(markup?.y);
              const radius = Number(markup?.radius);
              if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius)) return null;
              if (x < 0 || x > 1 || y < 0 || y > 1 || radius <= 0 || radius > 1) return null;
              return {
                id: String(markup?.id || `markup-${index + 1}-${markupIndex + 1}`),
                x,
                y,
                radius,
              };
            })
            .filter(Boolean)
        : [];

      return {
        id: String(item?.id || `annotation-${index + 1}`),
        sourceType,
        label: String(item?.label || `Image ${index + 1}`),
        previewDataUrl,
        historyId: item?.historyId ? String(item.historyId) : null,
        historyIndex: Number.isFinite(Number(item?.historyIndex)) ? Math.floor(Number(item.historyIndex)) : null,
        mode: item?.mode ? String(item.mode) as GenerationMode : null,
        timestamp: Number.isFinite(Number(item?.timestamp)) ? Math.floor(Number(item.timestamp)) : null,
        note: item?.note ? String(item.note) : undefined,
        markups,
      } as FeedbackImageAnnotation;
    })
    .filter(Boolean) as FeedbackImageAnnotation[];
};

const sanitizeDocumentAttachments = (value: any): FeedbackDocumentAttachment[] => {
  if (!Array.isArray(value)) return [];

  return value
    .map((item, index) => {
      const kind = item?.kind === 'translated' ? 'translated' : item?.kind === 'original' ? 'original' : null;
      const name = typeof item?.name === 'string' ? item.name.trim() : '';
      const mimeType = typeof item?.mimeType === 'string' ? item.mimeType.trim() : '';
      const dataUrl =
        typeof item?.dataUrl === 'string' &&
        item.dataUrl.startsWith('data:') &&
        item.dataUrl.length <= 50_000_000
          ? item.dataUrl
          : '';

      if (!kind || !name || !mimeType || !dataUrl) return null;

      const parsedSize = Number(item?.size);
      const size = Number.isFinite(parsedSize) && parsedSize > 0
        ? Math.floor(parsedSize)
        : estimateDataUrlSize(dataUrl);

      return {
        id: String(item?.id || `document-${index + 1}`),
        kind,
        name,
        mimeType,
        size,
        dataUrl,
        sourceDocumentId: item?.sourceDocumentId ? String(item.sourceDocumentId) : null,
      } as FeedbackDocumentAttachment;
    })
    .filter(Boolean) as FeedbackDocumentAttachment[];
};

export const FeedbackAdminDashboard: React.FC<FeedbackAdminDashboardProps> = ({ open, onClose }) => {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { dispatch } = useAppStore();

  const [isLoading, setIsLoading] = useState(false);
  const [reports, setReports] = useState<FeedbackReportSummary[]>([]);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<FeedbackReportDetail | null>(null);
  const [activity, setActivity] = useState<any[]>([]);
  const [isDetailLoading, setIsDetailLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isCommenting, setIsCommenting] = useState(false);
  const [isOpeningSnapshot, setIsOpeningSnapshot] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [selectedSnapshot, setSelectedSnapshot] = useState<FeedbackProjectSnapshot | null>(null);
  const [isSnapshotLoading, setIsSnapshotLoading] = useState(false);
  const [comment, setComment] = useState('');
  const [updateNote, setUpdateNote] = useState('');

  const [statusFilter, setStatusFilter] = useState<FeedbackReportStatus | ''>('');
  const [priorityFilter, setPriorityFilter] = useState<FeedbackReportPriority | ''>('');
  const [categoryFilter, setCategoryFilter] = useState<FeedbackReportCategory | ''>('');
  const [search, setSearch] = useState('');

  const [activeView, setActiveView] = useState<'feedback' | 'logs'>('feedback');
  const [logSessions, setLogSessions] = useState<AppGenerationLogSession[]>([]);
  const [selectedLogTraceId, setSelectedLogTraceId] = useState<string | null>(null);
  const [selectedLogSession, setSelectedLogSession] = useState<AppGenerationLogSession | null>(null);
  const [selectedLogEvents, setSelectedLogEvents] = useState<AppRequestLogEntry[]>([]);
  const [isLogLoading, setIsLogLoading] = useState(false);
  const [isLogDetailLoading, setIsLogDetailLoading] = useState(false);
  const [logSearch, setLogSearch] = useState('');
  const [logStatusFilter, setLogStatusFilter] = useState<AppGenerationLogSession['status'] | ''>('');
  const [logProviderFilter, setLogProviderFilter] = useState('');
  const [logModeFilter, setLogModeFilter] = useState('');

  const isAdmin = (user?.email || '').toLowerCase() === ADMIN_EMAIL;

  const imageAnnotations = useMemo(
    () => sanitizeImageAnnotations(selectedDetail?.metadata?.imageFeedback),
    [selectedDetail]
  );

  const annotationViews = useMemo(
    () =>
      imageAnnotations.map((annotation) => ({
        ...annotation,
        imageUrl: resolveFeedbackAnnotationImageUrl(annotation, selectedSnapshot),
      })),
    [imageAnnotations, selectedSnapshot]
  );

  const documentAttachments = useMemo(
    () => sanitizeDocumentAttachments(selectedDetail?.metadata?.documentFeedback),
    [selectedDetail]
  );

  const getModeLabel = (mode: string | null | undefined): string => {
    if (!mode) return '-';
    const key = WORKFLOW_LABEL_KEY_BY_MODE[mode as GenerationMode];
    return key ? t(key) : mode;
  };

  const getFeatureLabel = (report: FeedbackReportDetail | null): string => {
    if (!report) return '-';
    const metadataLabel = typeof report.metadata?.reportedFeatureLabel === 'string' ? report.metadata.reportedFeatureLabel.trim() : '';
    if (metadataLabel) return metadataLabel;
    return getModeLabel(report.mode);
  };

  const loadSnapshotForReport = async (reportId: string) => {
    if (!isAdmin) return;
    setIsSnapshotLoading(true);
    try {
      const snapshotResult = await feedbackService.getSnapshot(reportId);
      setSelectedSnapshot(snapshotResult.snapshot || null);
    } catch {
      setSelectedSnapshot(null);
    } finally {
      setIsSnapshotLoading(false);
    }
  };

  const loadReports = async (opts?: { forceSelectFirst?: boolean }) => {
    if (!open || !isAdmin) return;
    setIsLoading(true);
    try {
      const result = await feedbackService.list({
        limit: 100,
        status: statusFilter,
        priority: priorityFilter,
        category: categoryFilter,
        search: search.trim() || undefined,
      });
      const nextReports = result.reports || [];
      setReports(nextReports);
      if (nextReports.length === 0) {
        setSelectedReportId(null);
        setSelectedDetail(null);
        setSelectedSnapshot(null);
        setActivity([]);
      } else if (
        opts?.forceSelectFirst ||
        !selectedReportId ||
        !nextReports.some((item) => item.id === selectedReportId)
      ) {
        setSelectedReportId(nextReports[0].id);
      }
    } catch (error: any) {
      dispatch({
        type: 'SET_APP_ALERT',
        payload: {
          id: nanoid(),
          tone: 'error',
          message: error?.message || t('feedback.admin.loadError'),
        },
      });
    } finally {
      setIsLoading(false);
    }
  };

  const loadLogs = async (opts?: { forceSelectFirst?: boolean }) => {
    if (!open || !isAdmin) return;
    setIsLogLoading(true);
    try {
      const result = await appLogService.list({
        limit: 100,
        status: logStatusFilter,
        provider: logProviderFilter || undefined,
        mode: logModeFilter.trim() || undefined,
        search: logSearch.trim() || undefined,
      });
      const nextSessions = result.sessions || [];
      setLogSessions(nextSessions);
      if (nextSessions.length === 0) {
        setSelectedLogTraceId(null);
        setSelectedLogSession(null);
        setSelectedLogEvents([]);
      } else if (
        opts?.forceSelectFirst ||
        !selectedLogTraceId ||
        !nextSessions.some((item) => item.trace_id === selectedLogTraceId)
      ) {
        setSelectedLogTraceId(nextSessions[0].trace_id);
      }
    } catch (error: any) {
      dispatch({
        type: 'SET_APP_ALERT',
        payload: {
          id: nanoid(),
          tone: 'error',
          message: error?.message || 'Failed to load generation logs.',
        },
      });
    } finally {
      setIsLogLoading(false);
    }
  };

  const loadDetail = async (reportId: string) => {
    setIsDetailLoading(true);
    setSelectedSnapshot(null);
    try {
      const detail = await feedbackService.get(reportId);
      setSelectedDetail(detail.report);
      setActivity(detail.activity || []);
      setUpdateNote('');
      setComment('');

      const needsSnapshotImageFallback = sanitizeImageAnnotations(detail.report?.metadata?.imageFeedback).some(
        (item) => !item.previewDataUrl
      );
      if (needsSnapshotImageFallback) {
        void loadSnapshotForReport(reportId);
      }
    } catch (error: any) {
      dispatch({
        type: 'SET_APP_ALERT',
        payload: {
          id: nanoid(),
          tone: 'error',
          message: error?.message || t('feedback.admin.detailError'),
        },
      });
    } finally {
      setIsDetailLoading(false);
    }
  };

  const loadLogDetail = async (traceId: string) => {
    setIsLogDetailLoading(true);
    try {
      const detail = await appLogService.get(traceId);
      setSelectedLogSession(detail.session);
      setSelectedLogEvents(detail.events || []);
    } catch (error: any) {
      dispatch({
        type: 'SET_APP_ALERT',
        payload: {
          id: nanoid(),
          tone: 'error',
          message: error?.message || 'Failed to load generation log details.',
        },
      });
    } finally {
      setIsLogDetailLoading(false);
    }
  };

  useEffect(() => {
    if (!open || activeView !== 'feedback') return;
    loadReports();
  }, [open, activeView, statusFilter, priorityFilter, categoryFilter]);

  useEffect(() => {
    if (!open || activeView !== 'feedback' || !selectedReportId || !isAdmin) return;
    loadDetail(selectedReportId);
  }, [open, activeView, selectedReportId, isAdmin]);

  useEffect(() => {
    if (!open || activeView !== 'logs') return;
    loadLogs();
  }, [open, activeView, logStatusFilter, logProviderFilter, logModeFilter]);

  useEffect(() => {
    if (!open || activeView !== 'logs' || !selectedLogTraceId || !isAdmin) return;
    loadLogDetail(selectedLogTraceId);
  }, [open, activeView, selectedLogTraceId, isAdmin]);

  if (!open) return null;

  const handleSave = async () => {
    if (!selectedDetail) return;
    setIsSaving(true);
    try {
      await feedbackService.update(selectedDetail.id, {
        status: selectedDetail.status,
        priority: selectedDetail.priority,
        note: updateNote.trim() || undefined,
      });
      await loadDetail(selectedDetail.id);
      await loadReports();
      dispatch({
        type: 'SET_APP_ALERT',
        payload: { id: nanoid(), tone: 'info', message: t('feedback.admin.saveSuccess') },
      });
    } catch (error: any) {
      dispatch({
        type: 'SET_APP_ALERT',
        payload: { id: nanoid(), tone: 'error', message: error?.message || t('feedback.admin.saveError') },
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleAddComment = async () => {
    if (!selectedDetail || !comment.trim()) return;
    setIsCommenting(true);
    try {
      await feedbackService.addActivity(selectedDetail.id, { message: comment.trim() });
      setComment('');
      await loadDetail(selectedDetail.id);
    } catch (error: any) {
      dispatch({
        type: 'SET_APP_ALERT',
        payload: { id: nanoid(), tone: 'error', message: error?.message || t('feedback.admin.commentError') },
      });
    } finally {
      setIsCommenting(false);
    }
  };

  const handleDownloadSnapshot = async () => {
    if (!selectedDetail) return;
    try {
      const result = await feedbackService.getSnapshot(selectedDetail.id);
      downloadJson(result.snapshot, `feedback-snapshot-${selectedDetail.id}.json`);
    } catch (error: any) {
      dispatch({
        type: 'SET_APP_ALERT',
        payload: { id: nanoid(), tone: 'error', message: error?.message || t('feedback.admin.snapshotError') },
      });
    }
  };

  const handleOpenSnapshotInApp = async () => {
    if (!selectedDetail) return;
    setIsOpeningSnapshot(true);
    try {
      const snapshot = selectedSnapshot || (await feedbackService.getSnapshot(selectedDetail.id)).snapshot;
      const projectState = extractProjectStateFromSnapshot(snapshot);
      if (!projectState) {
        throw new Error(t('feedback.admin.openSnapshotInvalid'));
      }

      dispatch({ type: 'LOAD_PROJECT', payload: projectState });
      onClose();
      dispatch({
        type: 'SET_APP_ALERT',
        payload: { id: nanoid(), tone: 'info', message: t('feedback.admin.openSnapshotSuccess') },
      });
    } catch (error: any) {
      dispatch({
        type: 'SET_APP_ALERT',
        payload: { id: nanoid(), tone: 'error', message: error?.message || t('feedback.admin.openSnapshotError') },
      });
    } finally {
      setIsOpeningSnapshot(false);
    }
  };

  const handleDeleteReport = async () => {
    if (!selectedDetail) return;
    const confirmed = window.confirm(t('feedback.admin.deleteConfirmBody'));
    if (!confirmed) return;

    setIsDeleting(true);
    try {
      await feedbackService.remove(selectedDetail.id);
      dispatch({
        type: 'SET_APP_ALERT',
        payload: { id: nanoid(), tone: 'info', message: t('feedback.admin.deleteSuccess') },
      });
      await loadReports({ forceSelectFirst: true });
    } catch (error: any) {
      dispatch({
        type: 'SET_APP_ALERT',
        payload: { id: nanoid(), tone: 'error', message: error?.message || t('feedback.admin.deleteError') },
      });
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[95] bg-black/65 backdrop-blur-sm animate-fade-in">
      <div className="h-full w-full bg-background/95">
        <div className="h-16 border-b border-border px-4 lg:px-6 flex items-center justify-between">
          <div className="flex items-center gap-3 min-w-0">
            <ShieldCheck size={18} className="text-accent" />
            <h2 className="text-base lg:text-lg font-bold text-foreground shrink-0">{t('feedback.admin.title')}</h2>
            {isAdmin && (
              <div className="hidden sm:flex h-9 rounded-lg border border-border bg-surface p-1">
                <button
                  type="button"
                  onClick={() => setActiveView('feedback')}
                  className={`px-3 rounded-md text-sm transition-colors ${
                    activeView === 'feedback'
                      ? 'bg-foreground text-background'
                      : 'text-foreground-muted hover:text-foreground hover:bg-surface-elevated'
                  }`}
                >
                  Feedback
                </button>
                <button
                  type="button"
                  onClick={() => setActiveView('logs')}
                  className={`px-3 rounded-md text-sm transition-colors ${
                    activeView === 'logs'
                      ? 'bg-foreground text-background'
                      : 'text-foreground-muted hover:text-foreground hover:bg-surface-elevated'
                  }`}
                >
                  Generation Logs
                </button>
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => activeView === 'logs' ? loadLogs() : loadReports()}
              className="h-9 px-3 rounded-lg border border-border text-foreground hover:bg-surface-sunken transition-colors flex items-center gap-2"
            >
              <RefreshCw size={14} />
              <span className="text-sm">{t('feedback.admin.refresh')}</span>
            </button>
            <button
              onClick={onClose}
              className="h-9 w-9 rounded-full border border-border text-foreground-muted hover:text-foreground hover:bg-surface-sunken transition-colors"
            >
              <XCircle size={16} className="mx-auto" />
            </button>
          </div>
        </div>

        {!isAdmin ? (
          <div className="h-[calc(100%-4rem)] flex items-center justify-center text-center px-4">
            <div>
              <p className="text-lg font-bold text-foreground">{t('feedback.admin.noAccessTitle')}</p>
              <p className="text-sm text-foreground-muted mt-2">{t('feedback.admin.noAccessBody')}</p>
            </div>
          </div>
        ) : activeView === 'feedback' ? (
          <div className="h-[calc(100%-4rem)] grid grid-cols-1 lg:grid-cols-[380px_1fr]">
            <div className="border-r border-border p-4 flex flex-col gap-3 overflow-hidden">
              <div className="sm:hidden h-9 rounded-lg border border-border bg-surface p-1 grid grid-cols-2">
                <button
                  type="button"
                  onClick={() => setActiveView('feedback')}
                  className="rounded-md bg-foreground text-background text-sm"
                >
                  Feedback
                </button>
                <button
                  type="button"
                  onClick={() => setActiveView('logs')}
                  className="rounded-md text-sm text-foreground-muted hover:text-foreground"
                >
                  Logs
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as FeedbackReportStatus | '')}
                  className="h-9 px-2 rounded-lg border border-border bg-surface-elevated text-sm"
                >
                  <option value="">{t('feedback.admin.allStatuses')}</option>
                  {STATUS_OPTIONS.map((value) => (
                    <option key={value} value={value}>{t(`feedback.status.${value}`)}</option>
                  ))}
                </select>

                <select
                  value={priorityFilter}
                  onChange={(e) => setPriorityFilter(e.target.value as FeedbackReportPriority | '')}
                  className="h-9 px-2 rounded-lg border border-border bg-surface-elevated text-sm"
                >
                  <option value="">{t('feedback.admin.allPriorities')}</option>
                  {PRIORITY_OPTIONS.map((value) => (
                    <option key={value} value={value}>{t(`feedback.priority.${value}`)}</option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-[1fr_120px] gap-2">
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('feedback.admin.searchPlaceholder')}
                  className="h-9 px-3 rounded-lg border border-border bg-surface-elevated text-sm"
                />
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value as FeedbackReportCategory | '')}
                  className="h-9 px-2 rounded-lg border border-border bg-surface-elevated text-sm"
                >
                  <option value="">{t('feedback.admin.allCategories')}</option>
                  {CATEGORY_OPTIONS.filter(Boolean).map((value) => (
                    <option key={value} value={value}>{t(`feedback.category.${value}`)}</option>
                  ))}
                </select>
              </div>

              <button
                onClick={() => loadReports()}
                className="h-9 px-3 rounded-lg bg-foreground text-background text-sm font-semibold"
              >
                {t('feedback.admin.applyFilters')}
              </button>

              <div className="flex-1 overflow-y-auto custom-scrollbar pr-1">
                {isLoading ? (
                  <div className="py-8 flex items-center justify-center"><Loader2 className="animate-spin" size={18} /></div>
                ) : reports.length === 0 ? (
                  <div className="text-sm text-foreground-muted py-8 text-center">{t('feedback.admin.noReports')}</div>
                ) : (
                  <div className="space-y-2">
                    {reports.map((report) => (
                      <button
                        key={report.id}
                        onClick={() => setSelectedReportId(report.id)}
                        className={`w-full text-left p-3 rounded-xl border transition-colors ${
                          report.id === selectedReportId
                            ? 'border-foreground bg-surface-elevated'
                            : 'border-border bg-surface hover:bg-surface-elevated'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-xs uppercase tracking-wider text-foreground-muted">{t(`feedback.status.${report.status}`)}</span>
                          <span className="text-[11px] text-foreground-muted">{new Date(report.created_at).toLocaleString()}</span>
                        </div>
                        <p className="mt-1 text-sm font-semibold text-foreground line-clamp-2">{report.title}</p>
                        <div className="mt-2 text-[11px] text-foreground-muted flex items-center justify-between gap-2">
                          <span>{report.reporter_email}</span>
                          <span>{getModeLabel(report.mode)}</span>
                          <span>{t(`feedback.priority.${report.priority}`)}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="p-4 lg:p-6 overflow-y-auto custom-scrollbar">
              {!selectedReportId ? (
                <div className="h-full flex items-center justify-center text-foreground-muted">{t('feedback.admin.selectReport')}</div>
              ) : isDetailLoading ? (
                <div className="h-full flex items-center justify-center"><Loader2 className="animate-spin" size={22} /></div>
              ) : !selectedDetail ? (
                <div className="h-full flex items-center justify-center text-foreground-muted">{t('feedback.admin.detailUnavailable')}</div>
              ) : (
                <div className="space-y-5">
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    <label className="text-sm space-y-1">
                      <span className="text-foreground-muted">{t('feedback.admin.status')}</span>
                      <select
                        value={selectedDetail.status}
                        onChange={(e) => setSelectedDetail((prev) => prev ? { ...prev, status: e.target.value as FeedbackReportStatus } : prev)}
                        className="w-full h-10 px-3 rounded-lg border border-border bg-surface-elevated"
                      >
                        {STATUS_OPTIONS.map((value) => (
                          <option key={value} value={value}>{t(`feedback.status.${value}`)}</option>
                        ))}
                      </select>
                    </label>

                    <label className="text-sm space-y-1">
                      <span className="text-foreground-muted">{t('feedback.admin.priority')}</span>
                      <select
                        value={selectedDetail.priority}
                        onChange={(e) => setSelectedDetail((prev) => prev ? { ...prev, priority: e.target.value as FeedbackReportPriority } : prev)}
                        className="w-full h-10 px-3 rounded-lg border border-border bg-surface-elevated"
                      >
                        {PRIORITY_OPTIONS.map((value) => (
                          <option key={value} value={value}>{t(`feedback.priority.${value}`)}</option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div className="rounded-xl border border-border p-4 space-y-2 bg-surface">
                    <h3 className="text-lg font-semibold text-foreground">{selectedDetail.title}</h3>
                    <p className="text-sm text-foreground-secondary whitespace-pre-wrap">{selectedDetail.description}</p>
                    {!!selectedDetail.reproduction_steps && (
                      <div>
                        <p className="text-xs uppercase text-foreground-muted mb-1">{t('feedback.stepsLabel')}</p>
                        <p className="text-sm text-foreground-secondary whitespace-pre-wrap">{selectedDetail.reproduction_steps}</p>
                      </div>
                    )}
                    {!!selectedDetail.expected_behavior && (
                      <div>
                        <p className="text-xs uppercase text-foreground-muted mb-1">{t('feedback.expectedLabel')}</p>
                        <p className="text-sm text-foreground-secondary whitespace-pre-wrap">{selectedDetail.expected_behavior}</p>
                      </div>
                    )}
                    <div className="pt-2 grid grid-cols-1 md:grid-cols-2 gap-2 text-xs text-foreground-muted">
                      <span>{t('feedback.admin.reporter')}: {selectedDetail.reporter_email}</span>
                      <span>{t('feedback.admin.feature')}: {getFeatureLabel(selectedDetail)}</span>
                      <span>{t('feedback.admin.mode')}: {selectedDetail.mode || '-'}</span>
                      <span>{t('feedback.admin.project')}: {selectedDetail.project_name || '-'}</span>
                      <span>{t('feedback.admin.historyCount')}: {selectedDetail.history_count ?? 0}</span>
                    </div>
                  </div>

                  <div className="rounded-xl border border-border p-4 bg-surface space-y-3">
                    <p className="text-sm font-semibold text-foreground">{t('feedback.admin.imageMarkupTitle')}</p>
                    {isSnapshotLoading ? (
                      <div className="h-20 flex items-center justify-center"><Loader2 size={18} className="animate-spin" /></div>
                    ) : annotationViews.length === 0 && documentAttachments.length === 0 ? (
                      <p className="text-sm text-foreground-muted">{t('feedback.admin.mediaMarkupEmpty')}</p>
                    ) : (
                      <div className="space-y-4 max-h-[520px] overflow-y-auto custom-scrollbar pr-1">
                        {documentAttachments.map((item) => (
                          <div key={item.id} className="rounded-lg border border-border-subtle bg-surface-elevated p-3 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-semibold text-foreground truncate" title={item.name}>{item.name}</span>
                              <span className="text-[11px] text-foreground-muted">
                                {item.kind === 'original' ? t('feedback.documentOriginal') : t('feedback.documentTranslated')}
                              </span>
                            </div>
                            <div className="rounded-md border border-border-subtle bg-surface h-[140px] flex flex-col items-center justify-center gap-2">
                              <FileText size={22} className="text-foreground-muted" />
                              <span className="text-[11px] text-foreground-muted uppercase tracking-wide">
                                {(item.mimeType.split('/')[1] || 'file').toUpperCase()}
                              </span>
                            </div>
                            <div className="flex items-center justify-between text-[11px] text-foreground-muted gap-2">
                              <span>{formatFileSize(item.size)}</span>
                              <span className="truncate" title={item.mimeType}>{item.mimeType}</span>
                            </div>
                            <div className="flex items-center gap-2">
                              <a
                                href={item.dataUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-xs px-2 py-1 rounded-md border border-border text-foreground hover:bg-surface-sunken inline-flex items-center gap-1"
                              >
                                <ExternalLink size={12} />
                                <span>{t('feedback.documentOpen')}</span>
                              </a>
                              <a
                                href={item.dataUrl}
                                download={item.name}
                                className="text-xs px-2 py-1 rounded-md border border-border text-foreground hover:bg-surface-sunken inline-flex items-center gap-1"
                              >
                                <Download size={12} />
                                <span>{t('feedback.documentDownload')}</span>
                              </a>
                            </div>
                          </div>
                        ))}
                        {annotationViews.map((item) => (
                          <div key={item.id} className="rounded-lg border border-border-subtle bg-surface-elevated p-3 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-semibold text-foreground truncate" title={item.label}>{item.label}</span>
                              {!!item.mode && (
                                <span className="text-[11px] text-foreground-muted">{getModeLabel(item.mode)}</span>
                              )}
                            </div>
                            {item.imageUrl ? (
                              <FeedbackImageMarkupCanvas
                                imageUrl={item.imageUrl}
                                markups={item.markups}
                                readOnly
                              />
                            ) : (
                              <p className="text-xs text-foreground-muted">{t('feedback.admin.imageMarkupImageMissing')}</p>
                            )}
                            <div className="flex items-center justify-between text-[11px] text-foreground-muted gap-2">
                              <span>{t('feedback.imageMarkupCount', { count: item.markups.length })}</span>
                              {!!item.timestamp && <span>{new Date(item.timestamp).toLocaleString()}</span>}
                            </div>
                            {!!item.note && (
                              <div className="rounded-md border border-border bg-surface px-2.5 py-2">
                                <p className="text-xs text-foreground-muted mb-1">{t('feedback.imageSpecificFeedback')}</p>
                                <p className="text-sm text-foreground-secondary whitespace-pre-wrap">{item.note}</p>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-border p-4 bg-surface space-y-3">
                    <p className="text-sm font-semibold text-foreground">{t('feedback.admin.internalNote')}</p>
                    <textarea
                      value={updateNote}
                      onChange={(e) => setUpdateNote(e.target.value)}
                      placeholder={t('feedback.admin.internalNotePlaceholder')}
                      className="w-full min-h-[90px] px-3 py-2 rounded-lg border border-border bg-surface-elevated"
                    />
                    <div className="flex flex-wrap gap-2">
                      <button
                        onClick={handleSave}
                        disabled={isSaving}
                        className="h-10 px-4 rounded-lg bg-foreground text-background text-sm font-semibold disabled:opacity-50 flex items-center gap-2"
                      >
                        {isSaving && <Loader2 size={14} className="animate-spin" />}
                        {t('common.save')}
                      </button>
                      <button
                        onClick={handleDownloadSnapshot}
                        className="h-10 px-4 rounded-lg border border-border text-sm hover:bg-surface-elevated"
                      >
                        {t('feedback.admin.downloadSnapshot')}
                      </button>
                      <button
                        onClick={handleOpenSnapshotInApp}
                        disabled={isOpeningSnapshot}
                        className="h-10 px-4 rounded-lg border border-border text-sm hover:bg-surface-elevated disabled:opacity-50 flex items-center gap-2"
                      >
                        {isOpeningSnapshot ? <Loader2 size={14} className="animate-spin" /> : <FolderOpen size={14} />}
                        {t('feedback.admin.openSnapshotInApp')}
                      </button>
                      <button
                        onClick={handleDeleteReport}
                        disabled={isDeleting}
                        className="h-10 px-4 rounded-lg border border-red-200 text-red-700 text-sm hover:bg-red-50 disabled:opacity-50 flex items-center gap-2"
                      >
                        {isDeleting ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                        {t('feedback.admin.deleteReport')}
                      </button>
                    </div>
                  </div>

                  <div className="rounded-xl border border-border p-4 bg-surface space-y-3">
                    <p className="text-sm font-semibold text-foreground">{t('feedback.admin.timeline')}</p>
                    <div className="space-y-2 max-h-[260px] overflow-y-auto custom-scrollbar pr-1">
                      {activity.length === 0 ? (
                        <p className="text-sm text-foreground-muted">{t('feedback.admin.noActivity')}</p>
                      ) : (
                        activity.map((item) => (
                          <div key={item.id} className="rounded-lg border border-border-subtle bg-surface-elevated p-2.5">
                            <div className="text-[11px] text-foreground-muted flex justify-between gap-2">
                              <span>{item.actor_email}</span>
                              <span>{new Date(item.created_at).toLocaleString()}</span>
                            </div>
                            <p className="text-sm text-foreground mt-1 whitespace-pre-wrap">{item.message}</p>
                          </div>
                        ))
                      )}
                    </div>
                    <div className="flex gap-2">
                      <textarea
                        value={comment}
                        onChange={(e) => setComment(e.target.value)}
                        placeholder={t('feedback.admin.commentPlaceholder')}
                        className="flex-1 min-h-[70px] px-3 py-2 rounded-lg border border-border bg-surface-elevated"
                      />
                      <button
                        onClick={handleAddComment}
                        disabled={!comment.trim() || isCommenting}
                        className="h-10 self-end px-4 rounded-lg bg-foreground text-background text-sm font-semibold disabled:opacity-50"
                      >
                        {isCommenting ? <Loader2 size={14} className="animate-spin" /> : t('feedback.admin.addComment')}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="h-[calc(100%-4rem)] grid grid-cols-1 lg:grid-cols-[420px_1fr]">
            <div className="border-r border-border p-4 flex flex-col gap-3 overflow-hidden">
              <div className="sm:hidden h-9 rounded-lg border border-border bg-surface p-1 grid grid-cols-2">
                <button
                  type="button"
                  onClick={() => setActiveView('feedback')}
                  className="rounded-md text-sm text-foreground-muted hover:text-foreground"
                >
                  Feedback
                </button>
                <button
                  type="button"
                  onClick={() => setActiveView('logs')}
                  className="rounded-md bg-foreground text-background text-sm"
                >
                  Logs
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <select
                  value={logStatusFilter}
                  onChange={(e) => setLogStatusFilter(e.target.value as AppGenerationLogSession['status'] | '')}
                  className="h-9 px-2 rounded-lg border border-border bg-surface-elevated text-sm"
                >
                  {LOG_STATUS_OPTIONS.map((value) => (
                    <option key={value || 'all'} value={value}>
                      {value ? value : 'All statuses'}
                    </option>
                  ))}
                </select>
                <select
                  value={logProviderFilter}
                  onChange={(e) => setLogProviderFilter(e.target.value)}
                  className="h-9 px-2 rounded-lg border border-border bg-surface-elevated text-sm"
                >
                  {LOG_PROVIDER_OPTIONS.map((value) => (
                    <option key={value || 'all'} value={value}>
                      {value ? value : 'All providers'}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-[1fr_120px] gap-2">
                <input
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  placeholder="Search prompts, users, models..."
                  className="h-9 px-3 rounded-lg border border-border bg-surface-elevated text-sm"
                />
                <input
                  value={logModeFilter}
                  onChange={(e) => setLogModeFilter(e.target.value)}
                  placeholder="Mode"
                  className="h-9 px-3 rounded-lg border border-border bg-surface-elevated text-sm"
                />
              </div>

              <button
                onClick={() => loadLogs()}
                className="h-9 px-3 rounded-lg bg-foreground text-background text-sm font-semibold"
              >
                Search Logs
              </button>

              <div className="flex-1 overflow-y-auto custom-scrollbar pr-1">
                {isLogLoading ? (
                  <div className="py-8 flex items-center justify-center"><Loader2 className="animate-spin" size={18} /></div>
                ) : logSessions.length === 0 ? (
                  <div className="text-sm text-foreground-muted py-8 text-center">No generation logs found.</div>
                ) : (
                  <div className="space-y-2">
                    {logSessions.map((session) => {
                      const statusStyle = getLogStatusStyle(session.status);
                      const selected = session.trace_id === selectedLogTraceId;
                      return (
                        <button
                          key={session.trace_id}
                          onClick={() => setSelectedLogTraceId(session.trace_id)}
                          className={cx(
                            'relative w-full text-left p-3 pl-4 rounded-xl border transition-colors overflow-hidden',
                            selected ? `${statusStyle.card} shadow-sm ring-1 ring-foreground/10` : 'border-border bg-surface hover:bg-surface-elevated'
                          )}
                        >
                          <span className={cx('absolute inset-y-0 left-0 w-1', statusStyle.rail)} />
                          <div className="flex items-center justify-between gap-3">
                            <span className={cx('inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider', statusStyle.chip)}>
                              <span className={cx('h-1.5 w-1.5 rounded-full', statusStyle.dot)} />
                              {session.status}
                            </span>
                            <span className="text-[11px] text-foreground-muted">{new Date(session.created_at).toLocaleString()}</span>
                          </div>
                          <p className="mt-2 text-sm font-semibold text-foreground line-clamp-2">{getPromptPreview(session.prompt)}</p>
                          <div className="mt-2 text-[11px] text-foreground-muted grid grid-cols-3 gap-2">
                            <span className="truncate" title={session.user_email || ''}>{session.user_email || '-'}</span>
                            <span className="truncate">{session.mode || '-'}</span>
                            <span className={cx('justify-self-end rounded-full border px-2 py-0.5 font-medium', getDurationStyle(session.duration_ms))}>
                              {formatDuration(session.duration_ms)}
                            </span>
                          </div>
                          <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
                            <span className={cx('max-w-[48%] truncate rounded-full border px-2 py-0.5 font-semibold', getProviderStyle(session.provider))}>
                              {session.provider || '-'}
                            </span>
                            <span className="truncate text-foreground-muted">{session.model || '-'}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            <div className="p-4 lg:p-6 overflow-y-auto custom-scrollbar">
              {!selectedLogTraceId ? (
                <div className="h-full flex items-center justify-center text-foreground-muted">Select a generation log to inspect details.</div>
              ) : isLogDetailLoading ? (
                <div className="h-full flex items-center justify-center"><Loader2 className="animate-spin" size={22} /></div>
              ) : !selectedLogSession ? (
                <div className="h-full flex items-center justify-center text-foreground-muted">Generation log unavailable.</div>
              ) : (
                <div className="space-y-5">
                  <div className={cx('rounded-xl border p-4 space-y-3', getLogStatusStyle(selectedLogSession.status).card)}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-xs uppercase tracking-wider text-foreground-muted">Trace</p>
                        <h3 className="text-lg font-semibold text-foreground break-all">{selectedLogSession.trace_id}</h3>
                      </div>
                      <span className={cx('inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-bold uppercase tracking-wider', getLogStatusStyle(selectedLogSession.status).chip)}>
                        <span className={cx('h-1.5 w-1.5 rounded-full', getLogStatusStyle(selectedLogSession.status).dot)} />
                        {selectedLogSession.status}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
                      <div className="rounded-lg border border-white/70 bg-white/60 px-3 py-2">
                        <p className="text-[10px] uppercase tracking-wider text-foreground-muted">User</p>
                        <p className="mt-0.5 truncate font-medium text-foreground" title={selectedLogSession.user_email || ''}>{selectedLogSession.user_email || '-'}</p>
                      </div>
                      <div className="rounded-lg border border-white/70 bg-white/60 px-3 py-2">
                        <p className="text-[10px] uppercase tracking-wider text-foreground-muted">Mode</p>
                        <p className="mt-0.5 truncate font-medium text-foreground">{selectedLogSession.mode || '-'}</p>
                      </div>
                      <div className={cx('rounded-lg border px-3 py-2', getDurationStyle(selectedLogSession.duration_ms))}>
                        <p className="text-[10px] uppercase tracking-wider opacity-70">Duration</p>
                        <p className="mt-0.5 font-bold">{formatDuration(selectedLogSession.duration_ms)}</p>
                      </div>
                      <div className={cx('rounded-lg border px-3 py-2', getProviderStyle(selectedLogSession.provider))}>
                        <p className="text-[10px] uppercase tracking-wider opacity-70">Provider</p>
                        <p className="mt-0.5 truncate font-bold">{selectedLogSession.provider || '-'}</p>
                      </div>
                      <div className="rounded-lg border border-white/70 bg-white/60 px-3 py-2">
                        <p className="text-[10px] uppercase tracking-wider text-foreground-muted">Model</p>
                        <p className="mt-0.5 truncate font-medium text-foreground">{selectedLogSession.model || '-'}</p>
                      </div>
                      <div className="rounded-lg border border-white/70 bg-white/60 px-3 py-2">
                        <p className="text-[10px] uppercase tracking-wider text-foreground-muted">Events</p>
                        <p className="mt-0.5 font-bold text-foreground">{selectedLogEvents.length}</p>
                      </div>
                    </div>
                    {selectedLogSession.error_message && (
                      <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 whitespace-pre-wrap">
                        {selectedLogSession.error_message}
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-border p-4 bg-surface space-y-2">
                    <p className="text-sm font-semibold text-foreground">Prompt</p>
                    <pre className="max-h-[260px] overflow-auto custom-scrollbar whitespace-pre-wrap rounded-lg border border-border-subtle bg-surface-elevated p-3 text-xs leading-relaxed text-foreground-secondary">
                      {selectedLogSession.prompt || 'No prompt captured.'}
                    </pre>
                    {selectedLogSession.prompt_hash && (
                      <p className="text-[11px] text-foreground-muted break-all">SHA-256: {selectedLogSession.prompt_hash}</p>
                    )}
                  </div>

                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                    <div className="rounded-xl border border-blue-100 p-4 bg-blue-50/35 space-y-2">
                      <p className="text-sm font-semibold text-blue-900">Input Summary</p>
                      <pre className="max-h-[320px] overflow-auto custom-scrollbar rounded-lg border border-border-subtle bg-surface-elevated p-3 text-xs text-foreground-secondary">
                        {formatJson(selectedLogSession.input_summary)}
                      </pre>
                    </div>
                    <div className="rounded-xl border border-emerald-100 p-4 bg-emerald-50/35 space-y-2">
                      <p className="text-sm font-semibold text-emerald-900">Output Summary</p>
                      <pre className="max-h-[320px] overflow-auto custom-scrollbar rounded-lg border border-border-subtle bg-surface-elevated p-3 text-xs text-foreground-secondary">
                        {formatJson(selectedLogSession.output_summary)}
                      </pre>
                    </div>
                  </div>

                  <div className="rounded-xl border border-border p-4 bg-surface space-y-3">
                    <p className="text-sm font-semibold text-foreground">Request Timeline</p>
                    <div className="space-y-2">
                      {selectedLogEvents.length === 0 ? (
                        <p className="text-sm text-foreground-muted">No events captured for this trace.</p>
                      ) : (
                        selectedLogEvents.map((event) => {
                          const eventStyle = getEventStyle(event);
                          return (
                          <div key={event.id} className={cx('relative rounded-lg border p-3 pl-4 space-y-2 overflow-hidden', eventStyle.card)}>
                            <span className={cx('absolute inset-y-0 left-0 w-1', eventStyle.rail)} />
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className={cx('inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider', eventStyle.chip)}>
                                {event.event_type}
                              </span>
                              <span className="text-[11px] text-foreground-muted">{new Date(event.created_at).toLocaleString()}</span>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-4 gap-2 text-xs">
                              <span className={cx('truncate rounded-full border px-2 py-1 font-semibold', getProviderStyle(event.provider))}>{event.provider || '-'}</span>
                              <span className="truncate rounded-full border border-border bg-white/70 px-2 py-1 text-foreground-secondary">{event.model || event.action || '-'}</span>
                              <span className={cx('rounded-full border px-2 py-1 font-semibold', getStatusCodeStyle(event.status_code))}>
                                {event.method || '-'} {event.status_code || ''}
                              </span>
                              <span className={cx('rounded-full border px-2 py-1 font-semibold', getDurationStyle(event.duration_ms))}>{formatDuration(event.duration_ms)}</span>
                            </div>
                            {event.path && (
                              <p className="rounded-md border border-white/70 bg-white/65 px-2.5 py-2 text-xs text-foreground-secondary break-all">{event.path}</p>
                            )}
                            {event.prompt && event.prompt !== selectedLogSession.prompt && (
                              <div className="rounded-md border border-border bg-surface px-2.5 py-2">
                                <p className="text-[11px] text-foreground-muted mb-1">Event Prompt</p>
                                <p className="text-xs text-foreground-secondary whitespace-pre-wrap">{event.prompt}</p>
                              </div>
                            )}
                            {event.error_message && (
                              <p className="rounded-md border border-red-200 bg-red-50 px-2.5 py-2 text-xs text-red-800 whitespace-pre-wrap">
                                {event.error_message}
                              </p>
                            )}
                            <details className="rounded-md border border-border bg-surface">
                              <summary className="cursor-pointer px-3 py-2 text-xs font-semibold text-foreground">Payload summaries</summary>
                              <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 p-3 pt-0">
                                <pre className="max-h-[300px] overflow-auto custom-scrollbar rounded-md bg-surface-elevated p-3 text-[11px] text-foreground-secondary">
                                  {formatJson(event.request_summary)}
                                </pre>
                                <pre className="max-h-[300px] overflow-auto custom-scrollbar rounded-md bg-surface-elevated p-3 text-[11px] text-foreground-secondary">
                                  {formatJson(event.response_summary)}
                                </pre>
                              </div>
                            </details>
                          </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
