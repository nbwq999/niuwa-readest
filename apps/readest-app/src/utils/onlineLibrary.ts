// 牛蛙小说：在线阅读书架（本地 localStorage 持久化书名、目录与阅读进度）
export interface OnlineChapterRef {
  id?: string;
  title?: string;
  url?: string;
  order?: number;
  volume?: string;
  locked?: boolean;
}

export interface OnlineBookRecord {
  id: string;
  key: string;
  sourceName: string;
  bookId: string;
  title: string;
  author: string;
  description?: string;
  coverUrl?: string;
  chapters: OnlineChapterRef[];
  chapterIndex: number;
  updatedAt: number;
}

const SHELF_KEY = 'niuwa_online_shelf_v1';
export const ONLINE_SHELF_EVENT = 'niuwa-online-shelf-changed';

export const onlineBookId = (key: string, bookId: string): string => `${key}|${bookId}`;

export const loadOnlineShelf = (): OnlineBookRecord[] => {
  try {
    const raw = localStorage.getItem(SHELF_KEY);
    const arr = raw ? (JSON.parse(raw) as OnlineBookRecord[]) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
};

export const saveOnlineShelf = (list: OnlineBookRecord[]): void => {
  try {
    localStorage.setItem(SHELF_KEY, JSON.stringify(list));
    window.dispatchEvent(new Event(ONLINE_SHELF_EVENT));
  } catch {
    /* ignore quota */
  }
};

export const getOnlineBook = (id: string): OnlineBookRecord | null =>
  loadOnlineShelf().find((b) => b.id === id) || null;

export const upsertOnlineBook = (rec: OnlineBookRecord): void => {
  const list = loadOnlineShelf();
  const i = list.findIndex((x) => x.id === rec.id);
  if (i >= 0) {
    // 保留已有进度（若新记录未带进度）
    const prev = list[i]!;
    list[i] = {
      ...rec,
      chapterIndex: rec.chapterIndex || prev.chapterIndex || 0,
    };
  } else {
    list.unshift(rec);
  }
  saveOnlineShelf(list);
};

export const updateOnlineProgress = (id: string, chapterIndex: number): void => {
  const list = loadOnlineShelf();
  const b = list.find((x) => x.id === id);
  if (b) {
    b.chapterIndex = chapterIndex;
    b.updatedAt = Date.now();
    list.sort((a, b2) => b2.updatedAt - a.updatedAt);
    saveOnlineShelf(list);
  }
};

export const removeOnlineBook = (id: string): void => {
  saveOnlineShelf(loadOnlineShelf().filter((x) => x.id !== id));
};
