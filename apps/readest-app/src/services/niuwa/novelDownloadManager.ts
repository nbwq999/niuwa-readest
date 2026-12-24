import { useSyncExternalStore } from 'react';
import type { Book } from '@/types/book';
import { eventDispatcher } from '@/utils/event';
import { buildOnlineNovelFiles, type NovelDownloadFormat } from './onlineNovelLibrary';

export type NovelDownloadStatus =
  | 'queued'
  | 'downloading'
  | 'paused'
  | 'importing'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface NovelDownloadRecord {
  id: string;
  bookHash: string;
  title: string;
  author: string;
  sourceName: string;
  status: NovelDownloadStatus;
  done: number;
  total: number;
  error?: string;
  savedPath?: string;
  createdAt: number;
  updatedAt: number;
}

export interface NovelDownloadSettings {
  /** 同时下载的小说本数 */
  concurrency: number;
  /** 自定义导出目录；为空表示只导入应用书库 */
  savePath: string;
  /** 是否启用下载限速 */
  speedLimitEnabled: boolean;
  /** 全局限速值，单位 KB/s */
  speedLimitKBps: number;
  /** 下载产出的文件格式 */
  format: NovelDownloadFormat;
}

const SETTINGS_KEY = 'niuwa_novel_download_settings_v1';

const DEFAULT_DOWNLOAD_SETTINGS: NovelDownloadSettings = {
  concurrency: 1,
  savePath: '',
  speedLimitEnabled: false,
  speedLimitKBps: 512,
  format: 'epub',
};

const normalizeDownloadSettings = (
  raw: Partial<NovelDownloadSettings> | null | undefined,
): NovelDownloadSettings => {
  const concurrency = Number(raw?.concurrency);
  const speedLimitKBps = Number(raw?.speedLimitKBps);
  return {
    concurrency: Number.isFinite(concurrency)
      ? Math.min(5, Math.max(1, Math.round(concurrency)))
      : DEFAULT_DOWNLOAD_SETTINGS.concurrency,
    savePath: typeof raw?.savePath === 'string' ? raw.savePath.trim() : '',
    speedLimitEnabled: Boolean(raw?.speedLimitEnabled),
    speedLimitKBps: Number.isFinite(speedLimitKBps)
      ? Math.min(100000, Math.max(1, Math.round(speedLimitKBps)))
      : DEFAULT_DOWNLOAD_SETTINGS.speedLimitKBps,
    format:
      raw?.format === 'txt' || raw?.format === 'epub' || raw?.format === 'html'
        ? raw.format
        : DEFAULT_DOWNLOAD_SETTINGS.format,
  };
};

const loadDownloadSettings = (): NovelDownloadSettings => {
  if (typeof window === 'undefined') return DEFAULT_DOWNLOAD_SETTINGS;
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_DOWNLOAD_SETTINGS;
    return normalizeDownloadSettings(JSON.parse(raw) as Partial<NovelDownloadSettings>);
  } catch {
    return DEFAULT_DOWNLOAD_SETTINGS;
  }
};

let downloadSettings: NovelDownloadSettings = loadDownloadSettings();
const settingsListeners = new Set<() => void>();

const emitSettings = (): void => {
  settingsListeners.forEach((listener) => listener());
};

const subscribeSettings = (listener: () => void): (() => void) => {
  settingsListeners.add(listener);
  return () => settingsListeners.delete(listener);
};

const getSettingsSnapshot = (): NovelDownloadSettings => downloadSettings;
const getServerSettingsSnapshot = (): NovelDownloadSettings => DEFAULT_DOWNLOAD_SETTINGS;

export const getNovelDownloadSettings = (): NovelDownloadSettings => downloadSettings;

export const useNovelDownloadSettings = (): NovelDownloadSettings =>
  useSyncExternalStore(subscribeSettings, getSettingsSnapshot, getServerSettingsSnapshot);

export const updateNovelDownloadSettings = (
  patch: Partial<NovelDownloadSettings>,
): NovelDownloadSettings => {
  downloadSettings = normalizeDownloadSettings({ ...downloadSettings, ...patch });
  emitSettings();
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(downloadSettings));
    } catch {
      // 存储空间不足时仅当前会话生效
    }
  }
  pumpQueue();
  return downloadSettings;
};

interface RuntimeTask {
  id: string;
  book: Book;
  importFile: (file: File) => Promise<boolean>;
  paused: boolean;
  cancelled: boolean;
  started: boolean;
  resumeResolvers: Set<() => void>;
}

const HISTORY_KEY = 'niuwa_novel_download_history_v1';
const MAX_RECORDS = 100;
const ACTIVE_STATUSES: NovelDownloadStatus[] = ['queued', 'downloading', 'paused', 'importing'];

const isActiveStatus = (status: NovelDownloadStatus): boolean => ACTIVE_STATUSES.includes(status);

const normalizeStoredRecords = (): NovelDownloadRecord[] => {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as NovelDownloadRecord[];
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    return parsed
      .filter((record) => record && typeof record.id === 'string')
      .map((record) =>
        isActiveStatus(record.status)
          ? {
              ...record,
              status: 'cancelled' as NovelDownloadStatus,
              error: '应用重启，下载已中断',
              updatedAt: now,
            }
          : record,
      );
  } catch {
    return [];
  }
};

let records: NovelDownloadRecord[] = normalizeStoredRecords();
const listeners = new Set<() => void>();
let persistTimer: ReturnType<typeof setTimeout> | null = null;

const persistNow = (): void => {
  if (typeof window === 'undefined') return;
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  try {
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(records.slice(0, MAX_RECORDS)));
  } catch {
    // 存储空间不足或不可用时只保留内存中的下载记录
  }
};

const schedulePersist = (): void => {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistNow();
  }, 300);
};

const emit = (): void => {
  listeners.forEach((listener) => listener());
};

const updateRecord = (id: string, patch: Partial<NovelDownloadRecord>, persist = false): void => {
  let changed = false;
  records = records.map((record) => {
    if (record.id !== id) return record;
    changed = true;
    return { ...record, ...patch, updatedAt: Date.now() };
  });
  if (!changed) return;
  emit();
  if (persist) persistNow();
  else schedulePersist();
};

const upsertRecord = (record: NovelDownloadRecord): void => {
  records = [record, ...records.filter((item) => item.id !== record.id)].slice(0, MAX_RECORDS);
  emit();
  persistNow();
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const EMPTY_RECORDS: NovelDownloadRecord[] = [];
const getSnapshot = (): NovelDownloadRecord[] => records;
const getServerSnapshot = (): NovelDownloadRecord[] => EMPTY_RECORDS;

export const useNovelDownloads = (): NovelDownloadRecord[] =>
  useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

const runtimes = new Map<string, RuntimeTask>();
const queue: string[] = [];
const runningIds = new Set<string>();

const waitForResume = (task: RuntimeTask): Promise<void> =>
  new Promise((resolve) => {
    if (!task.paused || task.cancelled) {
      resolve();
      return;
    }
    task.resumeResolvers.add(resolve);
  });

const releaseWaiters = (task: RuntimeTask): void => {
  const resolvers = Array.from(task.resumeResolvers);
  task.resumeResolvers.clear();
  resolvers.forEach((resolve) => resolve());
};

const isNovelCancelledError = (err: unknown): boolean =>
  err instanceof Error && err.message === 'NIUWA_NOVEL_DOWNLOAD_CANCELLED';

let globalThrottleNextAt = 0;

/**
 * 全局章节下载限速：按章节正文 UTF-8 字节数预约发送时隙，
 * 多本书同时下载时也共用同一个限速额度，不会成倍超速。
 */
const throttleTaskBytes = async (task: RuntimeTask, bytes: number): Promise<void> => {
  if (bytes <= 0) return;
  while (true) {
    if (task.cancelled) return;
    if (task.paused) {
      await waitForResume(task);
      continue;
    }
    const current = downloadSettings;
    if (!current.speedLimitEnabled || current.speedLimitKBps <= 0) return;
    const bytesPerSecond = current.speedLimitKBps * 1024;
    const now = Date.now();
    const slotStart = Math.max(now, globalThrottleNextAt);
    const slotEnd = slotStart + (bytes / bytesPerSecond) * 1000;
    globalThrottleNextAt = slotEnd;
    while (Date.now() < slotEnd) {
      if (task.cancelled) return;
      const live = downloadSettings;
      if (!live.speedLimitEnabled || live.speedLimitKBps <= 0) return;
      if (task.paused) {
        await waitForResume(task);
        if (task.cancelled) return;
        continue;
      }
      const remaining = slotEnd - Date.now();
      if (remaining > 0) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(150, remaining)));
      }
    }
    return;
  }
};

const sanitizeFilename = (name: string): string => {
  const cleaned = (name || '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || '未命名小说';
};

const exportNovelFileToSavePath = async (
  task: RuntimeTask,
  file: File,
): Promise<string | undefined> => {
  const savePath = downloadSettings.savePath.trim();
  if (!savePath) return undefined;
  const { default: env } = await import('@/services/environment');
  const appService = await env.getAppService();
  if (!appService) throw new Error('保存文件服务不可用');
  const author = (task.book.author || '').trim();
  const ext = (/\.([a-z0-9]+)$/i.exec(file.name)?.[1] || 'txt').toLowerCase();
  const filename = `${sanitizeFilename(task.book.title || '未命名小说')}${author ? `-${sanitizeFilename(author)}` : ''}.${ext}`;
  const dir = savePath.replace(/[\\/]+$/g, '');
  const fullPath = `${dir}/${filename}`;
  try {
    await appService.createDir(dir, 'None', true).catch(() => {});
    await appService.writeFile(fullPath, 'None', file);
    return fullPath;
  } catch (err) {
    const reason = err instanceof Error ? err.message : '未知错误';
    throw new Error(`保存到所选目录失败：${reason}`);
  }
};

const runTask = async (task: RuntimeTask): Promise<void> => {
  const id = task.id;
  if (task.cancelled) {
    updateRecord(id, { status: 'cancelled', error: undefined }, true);
    return;
  }
  if (task.paused) {
    updateRecord(id, { status: 'paused' }, true);
    await waitForResume(task);
    if (task.cancelled) {
      updateRecord(id, { status: 'cancelled', error: undefined }, true);
      return;
    }
  }
  updateRecord(id, { status: 'downloading', error: undefined }, true);
  try {
    const { file } = await buildOnlineNovelFiles(
      task.book,
      downloadSettings.format,
      (done, total) => {
        // 暂停时仍可能有已在途的章节返回，只更新进度，不改变暂停状态。
        updateRecord(id, { done, total });
      },
      {
        isCancelled: () => task.cancelled,
        isPaused: () => task.paused,
        waitIfPaused: () => waitForResume(task),
        throttle: (bytes) => throttleTaskBytes(task, bytes),
      },
    );
    if (task.cancelled) throw new Error('NIUWA_NOVEL_DOWNLOAD_CANCELLED');
    const latest = records.find((record) => record.id === id);
    updateRecord(
      id,
      {
        status: 'importing',
        done: latest?.total || latest?.done || 0,
        total: latest?.total || latest?.done || 0,
      },
      true,
    );
    const savedPath = await exportNovelFileToSavePath(task, file);
    if (task.cancelled) throw new Error('NIUWA_NOVEL_DOWNLOAD_CANCELLED');
    const ok = await task.importFile(file);
    if (!ok) throw new Error('导入书库失败');
    if (task.cancelled) throw new Error('NIUWA_NOVEL_DOWNLOAD_CANCELLED');
    const finalRecord = records.find((record) => record.id === id);
    updateRecord(id, { status: 'completed', error: undefined, savedPath }, true);
    eventDispatcher.dispatch('toast', {
      type: 'success',
      message: `《${finalRecord?.title || task.book.title || '小说'}》已下载到书库`,
      timeout: 2600,
    });
  } catch (err) {
    if (task.cancelled || isNovelCancelledError(err)) {
      updateRecord(id, { status: 'cancelled', error: undefined }, true);
    } else {
      const message = err instanceof Error && err.message ? err.message : '下载失败';
      updateRecord(id, { status: 'failed', error: message }, true);
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: `《${task.book.title || '小说'}》下载失败`,
        timeout: 3000,
      });
    }
  }
};

const pumpQueue = (): void => {
  const maxConcurrent = Math.max(1, downloadSettings.concurrency || 1);
  while (runningIds.size < maxConcurrent && queue.length > 0) {
    const nextId = queue.shift()!;
    const task = runtimes.get(nextId);
    if (!task || task.cancelled) {
      runtimes.delete(nextId);
      continue;
    }
    runningIds.add(nextId);
    task.started = true;
    void runTask(task)
      .catch((err) => {
        console.warn('Novel download task crashed:', err);
        updateRecord(nextId, { status: 'failed', error: '下载失败' }, true);
      })
      .finally(() => {
        runtimes.delete(nextId);
        runningIds.delete(nextId);
        pumpQueue();
      });
  }
};

/**
 * 把一本在线阅读小说加入全本下载队列。同一本书再次下载会复用同一条记录。
 */
export const enqueueNovelDownload = (
  book: Book,
  importFile: (file: File) => Promise<boolean>,
): string => {
  const id = book.hash || `${book.url || book.title || Date.now()}`;
  if (runtimes.has(id)) return id;
  const online = book.metadata?.onlineNovel;
  const now = Date.now();
  const record: NovelDownloadRecord = {
    id,
    bookHash: book.hash || id,
    title: book.title || online?.bookId || '未命名小说',
    author: (book.author || '').trim(),
    sourceName: (online?.sourceName || '').trim() || '网络书源',
    status: 'queued',
    done: 0,
    total: 0,
    createdAt: now,
    updatedAt: now,
  };
  upsertRecord(record);
  const task: RuntimeTask = {
    id,
    book,
    importFile,
    paused: false,
    cancelled: false,
    started: false,
    resumeResolvers: new Set(),
  };
  runtimes.set(id, task);
  queue.push(id);
  pumpQueue();
  return id;
};

export const pauseNovelDownload = (id: string): void => {
  const task = runtimes.get(id);
  if (!task || task.cancelled) return;
  task.paused = true;
  updateRecord(id, { status: 'paused' }, true);
};

export const resumeNovelDownload = (id: string): void => {
  const task = runtimes.get(id);
  if (!task || task.cancelled) return;
  task.paused = false;
  const isCurrentlyRunning = runningIds.has(id);
  updateRecord(id, { status: isCurrentlyRunning ? 'downloading' : 'queued' }, true);
  releaseWaiters(task);
};

export const cancelNovelDownload = (id: string): void => {
  const task = runtimes.get(id);
  if (!task || task.cancelled) return;
  task.cancelled = true;
  task.paused = false;
  releaseWaiters(task);
  updateRecord(id, { status: 'cancelled', error: undefined }, true);
  if (!runningIds.has(id)) {
    const idx = queue.indexOf(id);
    if (idx >= 0) queue.splice(idx, 1);
    runtimes.delete(id);
  }
};

export const deleteNovelDownloadRecord = (id: string): void => {
  const task = runtimes.get(id);
  if (task && !task.cancelled) return;
  records = records.filter((record) => record.id !== id);
  emit();
  persistNow();
};

export const clearFinishedNovelDownloads = (): void => {
  const activeIds = new Set(
    records.filter((record) => isActiveStatus(record.status)).map((record) => record.id),
  );
  records = records.filter((record) => activeIds.has(record.id));
  emit();
  persistNow();
};
