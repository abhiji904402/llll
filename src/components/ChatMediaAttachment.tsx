import React, { useEffect, useState } from 'react';
import {
  Download,
  ExternalLink,
  Eye,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Film,
  Loader2,
  Maximize2,
  Mic,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  fetchAuthenticatedMediaBlob,
  getCachedMediaBlob,
  triggerBlobDownload,
} from '../lib/api';
import { isSafeHttpUrl } from './InboxModals';
import type { Message } from '../types';

export interface MediaPreviewPayload {
  url: string;
  fileName: string;
  mimeType: string;
  kind: 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'other';
  size?: number;
  textContent?: string;
}

function formatFileSize(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getFileExtension(fileName?: string): string {
  if (!fileName) return '';
  const clean = fileName.split('?')[0].split('#')[0];
  const parts = clean.split('.');
  if (parts.length < 2) return '';
  const ext = parts.pop()?.trim().toLowerCase() || '';
  return ext.length <= 6 ? ext : '';
}

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic']);
const VIDEO_EXTS = new Set(['mp4', '3gp', 'webm', 'mov', 'mkv', 'm4v', 'ogv']);
const AUDIO_EXTS = new Set(['ogg', 'opus', 'mp3', 'm4a', 'aac', 'wav', 'amr', 'flac']);
const TEXT_EXTS = new Set(['txt', 'csv', 'json', 'xml', 'md', 'log', 'yaml', 'yml', 'ini', 'tsv']);
const SHEET_EXTS = new Set(['xls', 'xlsx', 'ods', 'csv']);
const ARCHIVE_EXTS = new Set(['zip', 'rar', '7z', 'tar', 'gz']);

function resolvePreviewKind(
  msgType: Message['type'],
  mimeType: string,
  fileName: string
): MediaPreviewPayload['kind'] {
  const cleanMime = (mimeType || '').split(';')[0].trim().toLowerCase();
  const ext = getFileExtension(fileName);

  if (cleanMime.startsWith('image/') && cleanMime !== 'image/svg+xml') return 'image';
  if (cleanMime.startsWith('video/')) return 'video';
  if (cleanMime.startsWith('audio/')) return 'audio';
  if (cleanMime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (
    cleanMime === 'text/plain' ||
    cleanMime === 'text/csv' ||
    cleanMime === 'application/json' ||
    cleanMime === 'application/xml' ||
    cleanMime === 'text/xml' ||
    TEXT_EXTS.has(ext)
  ) {
    return 'text';
  }

  if (IMAGE_EXTS.has(ext)) return 'image';
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (AUDIO_EXTS.has(ext)) return 'audio';

  if (msgType === 'image') return 'image';
  if (msgType === 'video') return 'video';
  if (msgType === 'audio') return 'audio';
  return 'other';
}

function defaultFileNameForType(type: Message['type'], mimeType?: string): string {
  const cleanMime = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (cleanMime === 'application/pdf') return 'Document.pdf';
  if (cleanMime === 'image/png') return 'Image.png';
  if (cleanMime === 'image/webp') return 'Sticker.webp';
  if (cleanMime.startsWith('image/')) return 'Image.jpg';
  if (cleanMime.startsWith('video/')) return 'Video.mp4';
  if (cleanMime === 'audio/mpeg') return 'Audio.mp3';
  if (cleanMime.startsWith('audio/')) return 'Voice_Note.ogg';
  if (type === 'image') return 'Image.jpg';
  if (type === 'video') return 'Video.mp4';
  if (type === 'audio') return 'Voice_Note.ogg';
  return 'Attachment';
}

interface ChatMediaAttachmentProps {
  msg: Message;
  onOpenPreview: (payload: MediaPreviewPayload) => void;
}

export const ChatMediaAttachment: React.FC<ChatMediaAttachmentProps> = ({
  msg,
  onOpenPreview,
}) => {
  const rawMediaUrl =
    (isSafeHttpUrl(msg.mediaUrl) ? msg.mediaUrl!.trim() : '') ||
    (msg.mediaId ? `/api/whatsapp/media/${encodeURIComponent(msg.mediaId)}` : '');

  const isProxyPath = rawMediaUrl.startsWith('/api/whatsapp/media/');
  const initialCached = isProxyPath ? getCachedMediaBlob(rawMediaUrl) : null;

  const [resolvedUrl, setResolvedUrl] = useState<string>(
    isProxyPath ? initialCached?.blobUrl || '' : rawMediaUrl
  );
  const [resolvedMime, setResolvedMime] = useState<string>(initialCached?.mimeType || '');
  const [resolvedSize, setResolvedSize] = useState<number>(initialCached?.size || 0);
  const [resolvedBlob, setResolvedBlob] = useState<Blob | null>(initialCached?.blob || null);
  const [loading, setLoading] = useState<boolean>(Boolean(isProxyPath && !initialCached));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState<number>(0);

  useEffect(() => {
    if (!rawMediaUrl) {
      setResolvedUrl('');
      setResolvedMime('');
      setResolvedSize(0);
      setResolvedBlob(null);
      setLoading(false);
      setLoadError(null);
      return;
    }

    if (!isProxyPath) {
      setResolvedUrl(rawMediaUrl);
      setResolvedMime('');
      setResolvedSize(0);
      setResolvedBlob(null);
      setLoading(false);
      setLoadError(null);
      return;
    }

    const cached = getCachedMediaBlob(rawMediaUrl);
    if (cached) {
      setResolvedUrl(cached.blobUrl);
      setResolvedMime(cached.mimeType);
      setResolvedSize(cached.size);
      setResolvedBlob(cached.blob);
      setLoading(false);
      setLoadError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadError(null);

    void fetchAuthenticatedMediaBlob(rawMediaUrl)
      .then((entry) => {
        if (cancelled) return;
        setResolvedUrl(entry.blobUrl);
        setResolvedMime(entry.mimeType);
        setResolvedSize(entry.size);
        setResolvedBlob(entry.blob);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : 'Unable to load media');
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [rawMediaUrl, isProxyPath, retryTick]);

  const fileName = msg.mediaName?.trim() || defaultFileNameForType(msg.type, resolvedMime);
  const ext = getFileExtension(fileName);
  const previewKind = resolvePreviewKind(msg.type, resolvedMime, fileName);

  const handleDownload = async (e?: React.MouseEvent): Promise<void> => {
    if (e) e.stopPropagation();
    if (!resolvedUrl && !rawMediaUrl) return;
    if (resolvedUrl.startsWith('blob:') || resolvedUrl.startsWith('data:')) {
      triggerBlobDownload(resolvedUrl, fileName);
      return;
    }
    try {
      const resp = await fetch(resolvedUrl);
      if (resp.ok) {
        const blob = await resp.blob();
        const dlUrl = URL.createObjectURL(blob);
        triggerBlobDownload(dlUrl, fileName);
        window.setTimeout(() => URL.revokeObjectURL(dlUrl), 10000);
        return;
      }
    } catch {
      // Cross-origin direct download fallback
    }
    triggerBlobDownload(resolvedUrl, fileName);
  };

  const handleOpenInChat = async (): Promise<void> => {
    if (!resolvedUrl) return;
    let textContent: string | undefined;
    if (previewKind === 'text' && resolvedBlob && resolvedBlob.size <= 512 * 1024) {
      try {
        textContent = await resolvedBlob.text();
      } catch {
        textContent = undefined;
      }
    }
    onOpenPreview({
      url: resolvedUrl,
      fileName,
      mimeType: resolvedMime,
      kind: previewKind,
      size: resolvedSize || undefined,
      textContent,
    });
  };

  // No media URL available (e.g., older messages received before media ID syncing)
  if (!rawMediaUrl) {
    return (
      <div className="mb-2 p-2.5 bg-slate-900/5 border border-slate-200/90 rounded-xl text-xs text-slate-700 dark:text-slate-300 flex items-center gap-2.5">
        {msg.type === 'video' ? (
          <Film className="w-5 h-5 text-sky-600 dark:text-sky-400 shrink-0" />
        ) : msg.type === 'image' ? (
          <FileImage className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
        ) : msg.type === 'audio' ? (
          <Mic className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
        ) : (
          <FileText className="w-5 h-5 text-sky-600 dark:text-sky-400 shrink-0" />
        )}
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-slate-800 dark:text-slate-200 truncate">{fileName}</p>
          <p className="text-[10px] text-slate-500 dark:text-slate-400">
            Earlier media message (before media sync) — new files sent by customers will load, play, and download here.
          </p>
        </div>
      </div>
    );
  }

  // Loading state while fetching authenticated media bytes from Meta proxy
  if (loading) {
    return (
      <div className="mb-2 p-3 bg-white/80 dark:bg-[#11192A]/80 border border-[#E2EBF5] dark:border-slate-800/80 rounded-xl flex items-center gap-2.5 text-xs text-slate-600 dark:text-slate-400 min-w-[220px]">
        <Loader2 className="w-4 h-4 animate-spin text-sky-600 dark:text-sky-400 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-slate-800 dark:text-slate-200 truncate">{fileName}</p>
          <p className="text-[10px] text-slate-500 dark:text-slate-400">Loading WhatsApp media...</p>
        </div>
      </div>
    );
  }

  // Error state with instant Retry button
  if (loadError || !resolvedUrl) {
    return (
      <div className="mb-2 p-2.5 bg-amber-50/90 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-500/40 rounded-xl flex items-center gap-2.5 text-xs text-amber-900 dark:text-amber-200 min-w-[220px]">
        <FileText className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold truncate">{fileName}</p>
          <p className="text-[10px] text-amber-700 dark:text-amber-400 truncate">{loadError || 'Unable to load file'}</p>
        </div>
        <button
          type="button"
          onClick={() => setRetryTick((n) => n + 1)}
          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold bg-white dark:bg-[#11192A] border border-amber-300 dark:border-amber-500/45 text-amber-800 dark:text-amber-300 hover:bg-amber-100 rounded-md shrink-0 cursor-pointer"
        >
          <RefreshCw className="w-3 h-3" />
          Retry
        </button>
      </div>
    );
  }

  // 1. IMAGE / STICKER (including HD images sent as WhatsApp Document)
  if (previewKind === 'image') {
    return (
      <div className="mb-2">
        <button
          type="button"
          onClick={() => void handleOpenInChat()}
          className="block group relative overflow-hidden rounded-xl border border-[#E2EBF5] dark:border-slate-800/80 bg-slate-100 dark:bg-slate-800/80 cursor-pointer text-left"
          title="Click to view full size in chat"
        >
          <img
            src={resolvedUrl}
            alt={fileName}
            referrerPolicy="no-referrer"
            className="w-64 max-h-60 object-cover group-hover:scale-[1.01] transition-transform"
          />
          <span className="absolute top-2 right-2 p-1.5 rounded-lg bg-slate-900/60 text-white opacity-0 group-hover:opacity-100 transition-opacity">
            <Maximize2 className="w-3.5 h-3.5" />
          </span>
        </button>
        <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
          <span className="text-slate-600 dark:text-slate-400 truncate font-medium">
            {fileName}
            {resolvedSize > 0 ? ` · ${formatFileSize(resolvedSize)}` : ''}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleOpenInChat()}
              className="text-sky-700 dark:text-sky-300 hover:text-sky-800 dark:hover:text-sky-300 font-semibold inline-flex items-center gap-0.5 cursor-pointer"
            >
              <Eye className="w-3 h-3" />
              View
            </button>
            <button
              type="button"
              onClick={(e) => void handleDownload(e)}
              className="text-emerald-700 dark:text-emerald-300 hover:text-emerald-800 dark:hover:text-emerald-300 font-semibold inline-flex items-center gap-0.5 cursor-pointer"
            >
              <Download className="w-3 h-3" />
              Download
            </button>
          </div>
        </div>
      </div>
    );
  }

  // 2. VIDEO (including uncompressed videos sent as WhatsApp Document)
  if (previewKind === 'video') {
    return (
      <div className="mb-2">
        <video
          controls
          playsInline
          preload="metadata"
          src={resolvedUrl}
          className="w-72 max-w-full max-h-64 rounded-xl border border-[#E2EBF5] dark:border-slate-800/80 bg-slate-950 mb-1.5"
        />
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="text-slate-700 dark:text-slate-300 truncate font-medium">
            {fileName}
            {resolvedSize > 0 ? ` · ${formatFileSize(resolvedSize)}` : ''}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleOpenInChat()}
              className="text-sky-700 dark:text-sky-300 hover:text-sky-800 dark:hover:text-sky-300 font-semibold inline-flex items-center gap-0.5 cursor-pointer"
            >
              <Maximize2 className="w-3 h-3" />
              Expand
            </button>
            <button
              type="button"
              onClick={(e) => void handleDownload(e)}
              className="text-emerald-700 dark:text-emerald-300 hover:text-emerald-800 dark:hover:text-emerald-300 font-semibold inline-flex items-center gap-0.5 cursor-pointer"
            >
              <Download className="w-3 h-3" />
              Download
            </button>
          </div>
        </div>
      </div>
    );
  }

  // 3. AUDIO / VOICE NOTE
  if (previewKind === 'audio') {
    return (
      <div className="mb-2 min-w-[230px] space-y-1.5">
        <audio controls preload="metadata" src={resolvedUrl} className="w-full h-9" />
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="text-slate-600 dark:text-slate-400 truncate font-medium">
            {fileName}
            {resolvedSize > 0 ? ` · ${formatFileSize(resolvedSize)}` : ''}
          </span>
          <button
            type="button"
            onClick={(e) => void handleDownload(e)}
            className="text-emerald-700 dark:text-emerald-300 hover:text-emerald-800 dark:hover:text-emerald-300 font-semibold inline-flex items-center gap-0.5 shrink-0 cursor-pointer"
          >
            <Download className="w-3 h-3" />
            Download
          </button>
        </div>
      </div>
    );
  }

  // 4. DOCUMENT / PDF / TEXT / OFFICE / ARCHIVE / ANY FILE FORMAT
  const badgeLabel = ext ? `${ext.toUpperCase()} File` : resolvedMime || 'File Attachment';
  const IconComp = SHEET_EXTS.has(ext)
    ? FileSpreadsheet
    : ARCHIVE_EXTS.has(ext)
    ? FileArchive
    : TEXT_EXTS.has(ext)
    ? FileCode2
    : previewKind === 'pdf'
    ? FileText
    : FileText;

  return (
    <div className="flex items-center gap-2.5 p-2.5 mb-2 bg-white/90 dark:bg-[#11192A]/90 border border-[#E2EBF5] dark:border-slate-800/80 rounded-xl min-w-[240px]">
      <div className="w-9 h-9 rounded-lg bg-sky-50 dark:bg-sky-950/45 border border-sky-100 dark:border-sky-500/30 flex items-center justify-center shrink-0">
        <IconComp className="w-5 h-5 text-sky-600 dark:text-sky-400" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate" title={fileName}>
          {fileName}
        </p>
        <p className="text-[10px] text-slate-500 dark:text-slate-400">
          {badgeLabel}
          {resolvedSize > 0 ? ` · ${formatFileSize(resolvedSize)}` : ''}
        </p>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={() => void handleOpenInChat()}
          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/45 hover:bg-sky-100 dark:hover:bg-sky-900/55 rounded-md cursor-pointer"
          title="Open file in chat"
        >
          <Eye className="w-3 h-3" />
          Open
        </button>
        <button
          type="button"
          onClick={(e) => void handleDownload(e)}
          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/45 hover:bg-emerald-100 rounded-md cursor-pointer"
          title="Download file"
        >
          <Download className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
};

interface MediaPreviewModalProps {
  preview: MediaPreviewPayload | null;
  onClose: () => void;
}

export const MediaPreviewModal: React.FC<MediaPreviewModalProps> = ({ preview, onClose }) => {
  useEffect(() => {
    if (!preview) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [preview, onClose]);

  if (!preview) return null;

  const handleDownload = (): void => {
    triggerBlobDownload(preview.url, preview.fileName);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[90vh] bg-white dark:bg-[#11192A] rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 bg-slate-50 dark:bg-[#0E1626]">
          <div className="min-w-0 flex items-center gap-2.5">
            {preview.kind === 'video' ? (
              <FileVideo className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
            ) : preview.kind === 'audio' ? (
              <FileAudio className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            ) : preview.kind === 'image' ? (
              <FileImage className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <FileText className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
            )}
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                {preview.fileName}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {preview.mimeType || preview.kind.toUpperCase()}
                {preview.size ? ` · ${formatFileSize(preview.size)}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Download
            </button>
            <a
              href={preview.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300 bg-white dark:bg-[#11192A] border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800/75 rounded-lg"
            >
              New Tab
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 rounded-lg cursor-pointer"
              aria-label="Close preview"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-auto bg-slate-950/95 flex items-center justify-center p-4">
          {preview.kind === 'image' && (
            <img
              src={preview.url}
              alt={preview.fileName}
              className="max-w-full max-h-[75vh] object-contain rounded-lg"
            />
          )}

          {preview.kind === 'video' && (
            <video
              controls
              autoPlay
              playsInline
              src={preview.url}
              className="max-w-full max-h-[75vh] rounded-lg bg-black"
            />
          )}

          {preview.kind === 'audio' && (
            <div className="w-full max-w-md bg-white dark:bg-[#11192A] rounded-xl p-6 text-center space-y-4">
              <FileAudio className="w-10 h-10 text-amber-600 dark:text-amber-400 mx-auto" />
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-200 break-all">{preview.fileName}</p>
              <audio controls autoPlay src={preview.url} className="w-full" />
            </div>
          )}

          {preview.kind === 'pdf' && (
            <iframe
              src={preview.url}
              title={preview.fileName}
              className="w-full h-[75vh] bg-white dark:bg-[#11192A] rounded-lg border-0"
            />
          )}

          {preview.kind === 'text' && (
            <div className="w-full h-[75vh] bg-white dark:bg-[#11192A] rounded-lg p-4 overflow-auto">
              {preview.textContent !== undefined ? (
                <pre className="text-xs font-mono text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words">
                  {preview.textContent}
                </pre>
              ) : (
                <iframe
                  src={preview.url}
                  title={preview.fileName}
                  sandbox=""
                  className="w-full h-full border-0"
                />
              )}
            </div>
          )}

          {preview.kind === 'other' && (
            <div className="w-full max-w-md bg-white dark:bg-[#11192A] rounded-xl p-6 text-center space-y-4">
              <div className="w-14 h-14 rounded-2xl bg-sky-50 dark:bg-sky-950/45 border border-sky-100 dark:border-sky-500/30 flex items-center justify-center mx-auto">
                <FileText className="w-7 h-7 text-sky-600 dark:text-sky-400" />
              </div>
              <div>
                <p className="text-sm font-bold text-slate-900 dark:text-slate-100 break-all">{preview.fileName}</p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  {preview.mimeType || 'File attachment'}
                  {preview.size ? ` · ${formatFileSize(preview.size)}` : ''}
                </p>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Download or open this file in a new tab to view it in its native app.
              </p>
              <div className="flex items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleDownload}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  Download File
                </button>
                <a
                  href={preview.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/45 hover:bg-sky-100 dark:hover:bg-sky-900/55 rounded-lg"
                >
                  Open File
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
