import type { Book } from '@/types/book';
import type { BookDoc, SectionItem } from '@/libs/document';
import { CFI } from '@/libs/document';
import { novelChapter, novelDetail, type NovelChapter } from '@/utils/novelBridge';
import {
  getOnlineBook,
  onlineBookId,
  upsertOnlineBook,
  type OnlineBookRecord,
} from '@/utils/onlineLibrary';
import { parseOnlineNovelUrl } from './onlineBookUrl';
import { blocksToHtml, parseNovelContent } from './novelHtml';

const XHTML_NS = 'http://www.w3.org/1999/xhtml';

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const CHAPTER_STYLE = `
.chapter-title { font-size: 1.35em; font-weight: 700; line-height: 1.5; margin: 0.4em 0 1em; text-align: center; }
.chapter-body p { font-size: 1em; line-height: 1.85; margin: 0.55em 0; text-indent: 2em; }
.chapter-error { margin: 2em 0; padding: 1em; border: 1px solid #999; border-radius: 0.6em; line-height: 1.8; }
.chapter-error h3 { font-size: 1.05em; margin: 0 0 0.5em; }
.novel-image { margin: 1em 0; text-align: center; }
.novel-image img { max-width: 100%; height: auto; }
.novel-image-alt { text-indent: 0 !important; text-align: center; color: #888; }
`;

const wrapXhtml = (inner: string): string =>
  '<?xml version="1.0" encoding="utf-8"?>\n' +
  `<html xmlns="${XHTML_NS}"><head><meta charset="utf-8"/><title>chapter</title><style>${CHAPTER_STYLE}</style></head><body>${inner}</body></html>`;

const buildChapterHtml = (title: string, content: string, baseUrl?: string): string => {
  // 书源正文可能是纯文本，也可能夹着 <p>/<br>/<img> 或 Markdown 图片语法；
  // 统一解析成段落 + 图片块，图片渲染成真正的图片而不是一串标签字符。
  const blocks = parseNovelContent(content, baseUrl);
  const inner = blocksToHtml(blocks);
  return wrapXhtml(
    `<h2 class="chapter-title">${escapeHtml(title)}</h2><div class="chapter-body">${inner}</div>`,
  );
};

const buildErrorHtml = (title: string, reason: string): string =>
  wrapXhtml(
    `<h2 class="chapter-title">${escapeHtml(title)}</h2>` +
      `<div class="chapter-error"><h3>本章暂时无法加载</h3>` +
      `<p>${escapeHtml(reason)}</p>` +
      `<p>可能是该接口需要登录、本章为付费章节或源站暂时不可用。可以返回书架换一个书源，稍后重新打开本书也会自动重试。</p></div>`,
  );

interface CachedChapter {
  promise: Promise<string>;
  touched: number;
}

// 章节正文缓存（纯文本），上限 18 章；预取相邻章节让翻页更顺。
const chapterCache = new Map<string, CachedChapter>();
const MAX_CACHE = 18;

const cacheKey = (record: OnlineBookRecord, index: number, ref: NovelChapter): string =>
  `${record.id}#${index}#${ref.id || ref.url || ''}`;

const touchAndTrim = (key: string, entry: CachedChapter) => {
  entry.touched = Date.now();
  chapterCache.set(key, entry);
  if (chapterCache.size > MAX_CACHE) {
    const oldest = [...chapterCache.entries()].sort((a, b) => a[1].touched - b[1].touched);
    for (let i = 0; i < oldest.length && chapterCache.size > MAX_CACHE; i++) {
      chapterCache.delete(oldest[i]![0]);
    }
  }
};

const fetchChapterHtml = (
  record: OnlineBookRecord,
  index: number,
  onChapterLoaded?: (index: number) => void,
): Promise<string> => {
  const ref = record.chapters[index]!;
  const title = ref.title || `第${index + 1}章`;
  const ckey = cacheKey(record, index, ref);
  const hit = chapterCache.get(ckey);
  if (hit) {
    touchAndTrim(ckey, hit);
    return hit.promise;
  }
  const entry: CachedChapter = {
    promise: novelChapter(record.key, record.bookId, ref, 45000)
      .then((c) => {
        if (c && c.content && c.content.trim()) {
          const html = buildChapterHtml(
            c.title || title,
            c.content.trim(),
            ref.url || record.chapters[index]?.url,
          );
          onChapterLoaded?.(index);
          return html;
        }
        return buildErrorHtml(title, '书源没有返回本章正文。');
      })
      .catch(() => buildErrorHtml(title, '请求书源失败或超时。')),
    touched: Date.now(),
  };
  touchAndTrim(ckey, entry);
  return entry.promise;
};

/**
 * 牛蛙小说在线书籍：用 Readest 原生阅读器的虚拟 BookDoc（与 RSS 订阅书同一套机制）。
 * 目录一次性构建好，但每章正文只在真正翻到该章时才向书源请求，不需要先下载全本。
 */
export async function makeOnlineNovelBookDoc(book: Book): Promise<BookDoc> {
  const ref = parseOnlineNovelUrl(book.url || '');
  const id = onlineBookId(ref.key, ref.bookId);
  let record = getOnlineBook(id);
  if (!record || !record.chapters?.length) {
    const detail = await novelDetail(ref.key, ref.bookId);
    if (!detail || detail.error || !detail.chapters || detail.chapters.length === 0) {
      throw new Error(detail?.error || 'Failed to load online chapters');
    }
    record = {
      id,
      key: ref.key,
      sourceName: ref.sourceName || detail.site || ref.sourceName || '',
      bookId: ref.bookId,
      title: detail.title || book.title,
      author: detail.author || book.author || '',
      description: detail.description || '',
      chapters: detail.chapters.map((c) => ({
        id: c.id,
        title: c.title,
        url: c.url,
        order: c.order,
        volume: c.volume,
        locked: c.locked,
      })),
      chapterIndex: 0,
      updatedAt: Date.now(),
    };
    upsertOnlineBook(record);
  }
  const current = record;
  const chapters = current.chapters;
  const urls: (string | undefined)[] = new Array(chapters.length).fill(undefined);
  const loaded = new Set<number>();

  const prefetchAround = (index: number) => {
    const next = index + 1;
    if (next < chapters.length) {
      const nextRef = chapters[next]!;
      if (!chapterCache.has(cacheKey(current, next, nextRef))) {
        void fetchChapterHtml(current, next, (i) => loaded.add(i));
      }
    }
  };

  const loadHtml = (index: number): Promise<string> => {
    const p = fetchChapterHtml(current, index, (i) => {
      loaded.add(i);
      prefetchAround(i);
    });
    void p.then(() => {
      if (!loaded.has(index)) {
        loaded.add(index);
        prefetchAround(index);
      }
    });
    return p;
  };

  const sections: SectionItem[] = chapters.map((_chapter, index) => {
    const sectionId = String(index);
    return {
      id: sectionId,
      cfi: CFI.fake.fromIndex(index),
      size: 6000,
      linear: 'yes',
      loadText: async () => loadHtml(index),
      createDocument: async () => {
        const html = await loadHtml(index);
        const doc = new DOMParser().parseFromString(html, 'application/xhtml+xml');
        if (doc.querySelector('parsererror')) {
          return new DOMParser().parseFromString(html, 'text/html');
        }
        return doc;
      },
      // foliate-js 的 paginator 通过 load() 取章节内容 URL；这里按需生成 blob URL 并按章缓存。
      load: async () => {
        if (!urls[index]) {
          const html = await loadHtml(index);
          urls[index] = URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }));
        }
        return urls[index]!;
      },
    } as SectionItem & { load: () => Promise<string> };
  });

  const toc = chapters.map((c, i) => ({
    label: c.title || `第${i + 1}章`,
    href: String(i),
  }));

  const onlineBook = {
    metadata: {
      title: current.title || book.title,
      author: current.author || book.author || '',
      language: 'zh',
      identifier: book.url || id,
      description: current.description || '',
    },
    rendition: { layout: 'reflowable' as const },
    dir: 'ltr',
    toc,
    sections,
    splitTOCHref: (href: string): string[] => (href ? href.split('#') : []),
    getTOCFragment: (doc: Document, id: string): Element | null => doc.getElementById(id),
    resolveHref: (href: string) => {
      const [sectionId, anchorId] = href.split('#');
      const index = Number(sectionId);
      if (!Number.isInteger(index) || index < 0 || index >= sections.length) return null;
      return { index, anchor: (doc: Document) => (anchorId ? doc.getElementById(anchorId) : null) };
    },
    resolveCFI: (cfi: string) => {
      const parts = CFI.parse(cfi);
      const index = Number(CFI.fake.toIndex((parts.parent ?? parts).shift()));
      return {
        index: index >= 0 && index < sections.length ? index : 0,
        anchor: (doc: Document) => CFI.toRange(doc, parts),
      };
    },
    isExternal: (uri: string): boolean => /^(?:https?|mailto|tel):/i.test(uri),
    getCover: async (): Promise<Blob | null> => null,
    destroy: () => {
      for (const url of urls) if (url) URL.revokeObjectURL(url);
    },
  };

  return onlineBook as unknown as BookDoc;
}
