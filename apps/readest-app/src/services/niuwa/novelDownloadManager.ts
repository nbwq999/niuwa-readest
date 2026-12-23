import { useSyncExternalStore } from 'react';
import type { Book } from '@/types/book';
import { eventDispatcher } from '@/utils/event';
import { buildOnlineNovelTxtFile } from './onlineNovelLibrary';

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
  createdAt: number;
  updatedAt: number;
}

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
let runningId: string | null = null;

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
    const file = await buildOnlineNovelTxtFile(
      task.book,
      (done, total) => {
        // 暂停时仍可能有已在途的章节返回，只更新进度，不改变暂停状态。
        updateRecord(id, { done, total });
      },
      {
        isCancelled: () => task.cancelled,
        isPaused: () => task.paused,
        waitIfPaused: () => waitForResume(task),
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
    const ok = await task.importFile(file);
    if (!ok) throw new Error('导入书库失败');
    if (task.cancelled) throw new Error('NIUWA_NOVEL_DOWNLOAD_CANCELLED');
    const finalRecord = records.find((record) => record.id === id);
    updateRecord(id, { status: 'completed', error: undefined }, true);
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
  if (runningId) return;
  while (queue.length > 0) {
    const nextId = queue.shift()!;
    const task = runtimes.get(nextId);
    if (!task || task.cancelled) {
      runtimes.delete(nextId);
      continue;
    }
    runningId = nextId;
    task.started = true;
    void runTask(task)
      .catch((err) => {
        console.warn('Novel download task crashed:', err);
        updateRecord(nextId, { status: 'failed', error: '下载失败' }, true);
      })
      .finally(() => {
        runtimes.delete(nextId);
        runningId = null;
        pumpQueue();
      });
    return;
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
  const isCurrentlyRunning = runningId === id;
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
  if (runningId !== id) {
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
