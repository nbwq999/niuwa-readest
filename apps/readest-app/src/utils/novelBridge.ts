// 牛蛙小说：41 个 Go 书源渠道（libgojni.so，经 Android WebView 的 NovelBridge 注入）的 JS 桥。
// 非 Android 环境（浏览器/桌面）没有 window.NovelBridge，这里全部安全降级。

export interface NovelSite {
  key: string;
  name: string;
  search: boolean;
  download: boolean;
  login: boolean;
}

export interface NovelSearchItem {
  key: string;
  sourceName: string;
  bookId: string;
  title: string;
  author: string;
  latestChapter: string;
  description: string;
  coverUrl: string;
  url: string;
}

export interface NovelChapter {
  id?: string;
  title?: string;
  url?: string;
  content?: string;
  order?: number;
  volume?: string;
  locked?: boolean;
}

export interface NovelBook {
  site?: string;
  id?: string;
  title?: string;
  author?: string;
  description?: string;
  cover_url?: string;
  source_url?: string;
  tags?: string[];
  chapters?: NovelChapter[];
  error?: string;
}

interface Bridge {
  sites(): string;
  searchAll(keyword: string, keysJson: string, limit: number, timeoutSec: number): string;
  detailAsync(key: string, bookId: string): string;
  chapterAsync(key: string, bookId: string, chapterJson: string): string;
  poll(id: string): string;
  take(id: string): string;
}

const bridge = (): Bridge | undefined =>
  typeof window !== 'undefined'
    ? (window as unknown as { NovelBridge?: Bridge }).NovelBridge
    : undefined;

export const hasNovelBridge = (): boolean => !!bridge() && typeof bridge()!.sites === 'function';

export const novelSites = (): NovelSite[] => {
  const b = bridge();
  if (!b) return [];
  try {
    const arr = JSON.parse(b.sites()) as NovelSite[];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
};

const waitResult = (id: string, timeoutMs: number): Promise<string> =>
  new Promise((resolve) => {
    const b = bridge();
    if (!b || !id) {
      resolve('');
      return;
    }
    const started = Date.now();
    const tick = () => {
      let r = '';
      try {
        r = b.take(id) || '';
      } catch {
        r = '';
      }
      if (r !== '') {
        resolve(r);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        resolve('');
        return;
      }
      setTimeout(tick, 200);
    };
    tick();
  });

export const novelSearchAll = async (keyword: string, limit = 8): Promise<NovelSearchItem[]> => {
  const b = bridge();
  const q = keyword.trim();
  if (!b || !q) return [];
  const keys = novelSites()
    .filter((s) => s.search)
    .map((s) => s.key);
  if (!keys.length) return [];
  let id = '';
  try {
    id = b.searchAll(q, JSON.stringify(keys), limit, 22);
  } catch {
    return [];
  }
  const raw = await waitResult(id, 90000);
  if (!raw) return [];
  const out: NovelSearchItem[] = [];
  try {
    const groups = JSON.parse(raw) as {
      key: string;
      name: string;
      items: Record<string, unknown>[];
    }[];
    for (const g of groups) {
      for (const it of g.items || []) {
        const title = String(it['title'] ?? '').trim();
        if (!title) continue;
        out.push({
          key: g.key,
          sourceName: g.name || g.key,
          bookId: String(it['book_id'] ?? ''),
          title,
          author: String(it['author'] ?? '').trim(),
          latestChapter: String(it['latest_chapter'] ?? '').trim(),
          description: String(it['description'] ?? '').trim(),
          coverUrl: String(it['cover_url'] ?? '').trim(),
          url: String(it['url'] ?? '').trim(),
        });
      }
    }
  } catch {
    return [];
  }
  return out;
};

export const novelDetail = async (key: string, bookId: string): Promise<NovelBook | null> => {
  const b = bridge();
  if (!b) return null;
  let id = '';
  try {
    id = b.detailAsync(key, bookId);
  } catch {
    return null;
  }
  const raw = await waitResult(id, 70000);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as NovelBook;
  } catch {
    return null;
  }
};

export const novelChapter = async (
  key: string,
  bookId: string,
  chapter: NovelChapter,
  timeoutMs = 60000,
): Promise<NovelChapter | null> => {
  const b = bridge();
  if (!b) return null;
  const payload: Record<string, unknown> = {
    id: chapter.id || chapter.url || '',
    title: chapter.title || '',
  };
  if (chapter.url) payload['url'] = chapter.url;
  let id = '';
  try {
    id = b.chapterAsync(key, bookId, JSON.stringify(payload));
  } catch {
    return null;
  }
  const raw = await waitResult(id, timeoutMs);
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as NovelChapter & { error?: string };
    if (o.error) return null;
    return o;
  } catch {
    return null;
  }
};
