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
  discoveryCatalogAsync?(): string;
  discoveryListAsync?(site: string, listId: string, page: number, pageSize: number): string;
  discoveryTrendingAsync?(limit: number): string;
  poll(id: string): string;
  take(id: string): string;
  progress?(id: string): string;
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

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const parseGroups = (raw: string): NovelSearchItem[] => {
  const out: NovelSearchItem[] = [];
  if (!raw) return out;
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
    return out;
  }
  return out;
};

/** 归一化：小写并去掉空白与标点，便于中文书名匹配。 */
const normalize = (text: string): string =>
  (text || '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '')
    .replace(/[（(【\[《「『].*?[）)】\]》」』]/g, '');

const isSubsequence = (needle: string, haystack: string): boolean => {
  let i = 0;
  for (let j = 0; j < haystack.length && i < needle.length; j++) {
    if (haystack[j] === needle[i]) i++;
  }
  return i === needle.length;
};

/**
 * 搜索结果排序：精确命中书名（完全相等 > 前缀 > 包含）排最前，
 * 作者命中其次，模糊（按顺序包含关键字各字）排后面，其余放最后。
 */
export const rankNovelResults = (items: NovelSearchItem[], keyword: string): NovelSearchItem[] => {
  const qn = normalize(keyword);
  if (!qn) return items;
  const scored = items.map((item, idx) => {
    const tn = normalize(item.title);
    const an = normalize(item.author);
    let bucket = 5;
    let pos = tn.length;
    if (tn === qn) {
      bucket = 0;
      pos = 0;
    } else if (tn.startsWith(qn)) {
      bucket = 1;
      pos = 0;
    } else if (tn.includes(qn)) {
      bucket = 2;
      pos = tn.indexOf(qn);
    } else if (an === qn || an.includes(qn)) {
      bucket = 3;
      pos = 0;
    } else if (isSubsequence(qn, tn)) {
      bucket = 4;
      pos = 0;
    }
    return { item, idx, bucket, pos, len: tn.length };
  });
  scored.sort((a, b) => {
    if (a.bucket !== b.bucket) return a.bucket - b.bucket;
    if (a.bucket === 2 && a.pos !== b.pos) return a.pos - b.pos;
    if (a.bucket <= 2 && a.len !== b.len) return a.len - b.len;
    return a.idx - b.idx;
  });
  return scored.map((x) => x.item);
};

/**
 * 并发搜索所有支持搜索的书源。Kotlin 侧边搜边写进度，这里每 250ms 读一次增量结果，
 * 一有结果就通过 onUpdate 回调刷新界面；最多等 maxWaitMs 后返回当前已收到的结果，不再死等慢源。
 */
export const novelSearchAll = async (
  keyword: string,
  limit = 8,
  onUpdate?: (items: NovelSearchItem[]) => void,
  maxWaitMs = 12000,
): Promise<NovelSearchItem[]> => {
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
  if (!id) return [];
  const started = Date.now();
  let latest: NovelSearchItem[] = [];
  let lastRaw = '';
  const pullPartial = (): boolean => {
    let p = '';
    try {
      p = b.progress ? b.progress(id) || '' : '';
    } catch {
      p = '';
    }
    if (p && p !== lastRaw) {
      lastRaw = p;
      latest = rankNovelResults(parseGroups(p), q);
      onUpdate?.(latest);
      return true;
    }
    return false;
  };
  while (Date.now() - started < maxWaitMs) {
    await sleep(250);
    let done = false;
    try {
      done = !!b.poll(id);
    } catch {
      done = false;
    }
    if (done) {
      let raw = '';
      try {
        raw = b.take(id) || '';
      } catch {
        raw = '';
      }
      if (raw) {
        latest = rankNovelResults(parseGroups(raw), q);
        onUpdate?.(latest);
      }
      return latest;
    }
    pullPartial();
  }
  // 超时：把已经完成的部分先给界面，后台任务继续跑完会被清理
  let raw = '';
  try {
    raw = b.take(id) || '';
  } catch {
    raw = '';
  }
  if (raw) {
    latest = rankNovelResults(parseGroups(raw), q);
    onUpdate?.(latest);
  } else {
    pullPartial();
  }
  return latest;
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

export interface NovelDiscoveryList {
  id: string;
  name: string;
  description?: string;
  kind: string;
  cover_url?: string;
  update_frequency?: string;
  book_count?: number;
}

export interface NovelDiscoverySite {
  site: string;
  name: string;
  lists: NovelDiscoveryList[];
}

export interface NovelDiscoveryCatalog {
  sites: NovelDiscoverySite[];
  warnings?: { site: string; error: string }[];
}

export interface NovelDiscoveryBook {
  site: string;
  book_id: string;
  title: string;
  author?: string;
  description?: string;
  url?: string;
  latest_chapter?: string;
  cover_url?: string;
}

export interface NovelDiscoveryListResponse {
  site: string;
  name: string;
  list: NovelDiscoveryList;
  books: NovelDiscoveryBook[];
  page: number;
  page_size: number;
  total?: number;
  has_more: boolean;
}

export interface NovelDiscoveryTrendingResponse {
  books: NovelDiscoveryBook[];
  warnings?: { site: string; error: string }[];
}

export const hasNovelDiscovery = (): boolean =>
  !!bridge() &&
  typeof bridge()!.discoveryCatalogAsync === 'function' &&
  typeof bridge()!.discoveryTrendingAsync === 'function' &&
  typeof bridge()!.discoveryListAsync === 'function';

export const novelDiscoveryCatalog = async (): Promise<NovelDiscoveryCatalog | null> => {
  const b = bridge();
  if (!b || typeof b.discoveryCatalogAsync !== 'function') return null;
  let id = '';
  try {
    id = b.discoveryCatalogAsync();
  } catch {
    return null;
  }
  const raw = await waitResult(id, 30000);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as NovelDiscoveryCatalog & { error?: string };
    if (parsed.error) return null;
    return parsed;
  } catch {
    return null;
  }
};

export const novelDiscoveryTrending = async (
  limit = 30,
): Promise<NovelDiscoveryTrendingResponse | null> => {
  const b = bridge();
  if (!b || typeof b.discoveryTrendingAsync !== 'function') return null;
  let id = '';
  try {
    id = b.discoveryTrendingAsync(limit);
  } catch {
    return null;
  }
  const raw = await waitResult(id, 20000);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as NovelDiscoveryTrendingResponse & { error?: string };
    if (parsed.error) return null;
    return parsed;
  } catch {
    return null;
  }
};

export const novelDiscoveryList = async (
  site: string,
  listId: string,
  page = 1,
  pageSize = 30,
): Promise<NovelDiscoveryListResponse | null> => {
  const b = bridge();
  if (!b || typeof b.discoveryListAsync !== 'function') return null;
  let id = '';
  try {
    id = b.discoveryListAsync(site, listId, page, pageSize);
  } catch {
    return null;
  }
  const raw = await waitResult(id, 35000);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as NovelDiscoveryListResponse & { error?: string };
    if (parsed.error) return null;
    return parsed;
  } catch {
    return null;
  }
};
