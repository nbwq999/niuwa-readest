import type { Book } from '@/types/book';
import type { BookMetadata } from '@/libs/document';
import type { AppService } from '@/types/system';
import type { EnvConfigType } from '@/services/environment';
import { useLibraryStore } from '@/store/libraryStore';
import { md5 } from '@/utils/md5';
import { getCoverFilename } from '@/utils/book';
import {
  novelChapter,
  novelDetail,
  type NovelBook,
  type NovelChapter,
  type NovelSearchItem,
} from '@/utils/novelBridge';
import {
  getOnlineBook,
  loadOnlineShelf,
  onlineBookId,
  upsertOnlineBook,
  type OnlineBookRecord,
} from '@/utils/onlineLibrary';
import { generateCoverSvg } from '@/services/send/conversion/coverGenerator';
import { rasterizeCoverSvg } from '@/services/rss/feedBook';
import { createTextBookFile } from '@/utils/txt';
import { buildNovelEpub } from './novelEpub';
import { parseNovelContent, type NovelBlock } from './novelHtml';
import {
  buildOnlineNovelUrl,
  onlineNovelHash,
  type OnlineNovelRef,
  parseOnlineNovelUrl,
} from './onlineBookUrl';

export const ONLINE_NOVEL_GROUP_NAME = '在线阅读';
const ONLINE_NOVEL_GROUP_ID = md5('niuwa-online-novel-group');

export interface OnlineNovelOpenTarget {
  item: NovelSearchItem;
  book?: NovelBook | null;
  chapters?: NovelChapter[];
  title?: string;
  author?: string;
  description?: string;
  coverUrl?: string;
}

export const prepareOnlineNovelRecord = async (
  target: OnlineNovelOpenTarget,
): Promise<OnlineBookRecord> => {
  const { item } = target;
  let book = target.book || null;
  let chapters = target.chapters?.length ? target.chapters : book?.chapters || [];
  if (!chapters.length) {
    book = await novelDetail(item.key, item.bookId);
    if (!book || book.error || !book.chapters || !book.chapters.length) {
      throw new Error(book?.error || '获取目录失败，请稍后重试');
    }
    chapters = book.chapters;
  }
  const id = onlineBookId(item.key, item.bookId);
  const existing = getOnlineBook(id);
  const record: OnlineBookRecord = {
    id,
    key: item.key,
    sourceName: target.item.sourceName || book?.site || '',
    bookId: item.bookId,
    title: target.title || book?.title || item.title,
    author: target.author || book?.author || item.author || '',
    description: target.description || book?.description || item.description || '',
    coverUrl: target.coverUrl || item.coverUrl || book?.cover_url || existing?.coverUrl || '',
    chapters: chapters.map((c) => ({
      id: c.id,
      title: c.title,
      url: c.url,
      order: c.order,
      volume: c.volume,
      locked: c.locked,
    })),
    chapterIndex: existing?.chapterIndex || 0,
    updatedAt: Date.now(),
  };
  upsertOnlineBook(record);
  return record;
};

const normalizeRemoteCover = (raw?: string): string => {
  const u = (raw || '').trim();
  if (!u) return '';
  if (u.startsWith('//')) return 'https:' + u;
  return u;
};

export const ensureOnlineNovelCover = async (
  appService: Pick<
    AppService,
    'exists' | 'createDir' | 'writeFile' | 'generateCoverImageUrl' | 'updateCoverImage'
  >,
  book: Book,
): Promise<string | undefined> => {
  try {
    const coverFilename = getCoverFilename(book);
    const online = book.metadata?.onlineNovel;
    const remote = normalizeRemoteCover(online?.coverUrl);
    let hasCover = await appService.exists(coverFilename, 'Books');

    // 优先下载书源提供的真实封面；旧版生成的占位封面也会在拿到真实地址后自动替换。
    if (remote && online && (!hasCover || online.coverUrlSynced !== remote)) {
      try {
        await appService.createDir(book.hash, 'Books', true);
        await appService.updateCoverImage(book, remote);
        if (await appService.exists(coverFilename, 'Books')) {
          online.coverUrlSynced = remote;
          hasCover = true;
        }
      } catch (e) {
        console.warn('Failed to download online novel cover:', remote, e);
      }
    }

    if (!hasCover) {
      const svg = generateCoverSvg({
        title: book.title,
        siteName: online?.sourceName || '在线阅读',
        author: book.author || online?.sourceName || '',
      });
      const png = await rasterizeCoverSvg(svg);
      await appService.createDir(book.hash, 'Books', true);
      await appService.writeFile(coverFilename, 'Books', png);
    }
    return await appService.generateCoverImageUrl(book);
  } catch (e) {
    console.warn('Failed to generate online novel cover:', e);
    return undefined;
  }
};

const CN_NUM = '零一二三四五六七八九';
const chineseNumber = (n: number): string => {
  if (n <= 10) return n === 10 ? '十' : CN_NUM[n]!;
  if (n < 20) return '十' + CN_NUM[n % 10]!;
  if (n < 100) return CN_NUM[Math.floor(n / 10)]! + '十' + (n % 10 ? CN_NUM[n % 10]! : '');
  return String(n);
};
const chapterHeading = (index: number, title: string): string => {
  const t = (title || '').trim();
  if (/^第[0-9零一二三四五六七八九十百千万两]+[章节回卷]/.test(t)) return t;
  return `第${chineseNumber(index + 1)}章 ${t || '未命名'}`;
};

export interface NovelDownloadControl {
  isCancelled?: () => boolean;
  isPaused?: () => boolean;
  waitIfPaused?: () => Promise<void>;
  /** 按下载字节数执行全局限速，多本书共用 */
  throttle?: (bytes: number) => Promise<void>;
}

const NOVEL_DOWNLOAD_CANCELLED = 'NIUWA_NOVEL_DOWNLOAD_CANCELLED';

/**
 * 把在线阅读书的全本抓取成一个 TXT 文件，用于批量「下载」到本地书库离线阅读。
 * 6 路并发抓章节，失败章节写入提示占位，不中断整本下载。
 * 支持通过 control 实时暂停、继续和取消。
 */
export type NovelDownloadFormat = 'txt' | 'epub' | 'html';

export const NOVEL_DOWNLOAD_FORMATS: { value: NovelDownloadFormat; label: string; hint: string }[] =
  [
    { value: 'epub', label: 'EPUB', hint: '带插图，阅读器直接打开，推荐' },
    { value: 'txt', label: 'TXT', hint: '纯文本，兼容性最好，图片只保留地址' },
    { value: 'html', label: 'HTML', hint: '单文件网页，图片仍从源站加载' },
  ];

export interface OnlineNovelDownloadFile {
  file: File;
  format: NovelDownloadFormat;
}

const buildHtmlBook = (
  title: string,
  author: string,
  sourceName: string,
  chapters: { title: string; blocks: NovelBlock[] }[],
): File => {
  const esc = (text: string) =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const body = chapters
    .map((chapter) => {
      const inner = chapter.blocks
        .map((block) =>
          block.type === 'p'
            ? `<p>${esc(block.text)}</p>`
            : `<div class="novel-image"><img src="${esc(block.src)}" alt="${esc(block.alt)}" loading="lazy"/></div>`,
        )
        .join('');
      return `<section><h2>${esc(chapter.title)}</h2>${inner}</section>`;
    })
    .join('\n');
  const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${esc(title)}</title>
<style>
body{max-width:46em;margin:0 auto;padding:1em;line-height:1.75;font-family:system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;}
h1{font-size:1.5em;text-align:center;}
h2{font-size:1.15em;margin:2em 0 1em;}
p{text-indent:2em;margin:.5em 0;}
.novel-image{text-align:center;margin:1em 0;}
.novel-image img{max-width:100%;height:auto;}
.meta{text-align:center;color:#666;font-size:.9em;}
</style></head>
<body><h1>${esc(title)}</h1>
<p class="meta">${esc(author || '佚名')} · ${esc(sourceName || '网络书源')}</p>
${body}</body></html>`;
  return new File([html], `${title}.html`, { type: 'text/html' });
};

export const buildOnlineNovelFiles = async (
  book: Book,
  format: NovelDownloadFormat = 'epub',
  onProgress?: (done: number, total: number) => void,
  control?: NovelDownloadControl,
): Promise<OnlineNovelDownloadFile> => {
  const ref = parseOnlineNovelUrl(book.url || '');
  const id = onlineBookId(ref.key, ref.bookId);
  let record = getOnlineBook(id);
  if (!record || !record.chapters?.length) {
    const detail = await novelDetail(ref.key, ref.bookId);
    if (!detail || detail.error || !detail.chapters?.length) {
      throw new Error(detail?.error || '获取目录失败，无法下载');
    }
    record = {
      id,
      key: ref.key,
      sourceName: ref.sourceName || detail.site || '',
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
  }
  const chapters = record.chapters;
  if (!chapters.length) throw new Error('该书籍没有可下载的章节');
  if (control?.isCancelled?.()) throw new Error(NOVEL_DOWNLOAD_CANCELLED);
  const contents = new Array<string>(chapters.length).fill('');
  const chapterTitles = new Array<string>(chapters.length).fill('');
  const chapterUrls = new Array<string>(chapters.length).fill('');
  let cursor = 0;
  let finished = 0;
  const worker = async () => {
    while (true) {
      if (control?.isCancelled?.()) return;
      if (control?.isPaused?.()) {
        await control.waitIfPaused?.();
        continue;
      }
      const i = cursor++;
      if (i >= chapters.length) return;
      const ch = chapters[i]!;
      let chapterText = '';
      let title = chapterHeading(i, ch.title || '');
      try {
        const c = await novelChapter(record!.key, record!.bookId, ch);
        if (c && c.content && c.content.trim()) {
          title = chapterHeading(i, c.title || ch.title || '');
          chapterText = c.content.trim();
        } else {
          chapterText = '（本章抓取失败，请稍后在源站阅读）';
        }
      } catch {
        if (control?.isCancelled?.()) return;
        chapterText = '（本章抓取失败，请稍后在源站阅读）';
      }
      if (control?.isCancelled?.()) return;
      if (control?.throttle) {
        let bytes = chapterText.length * 2;
        try {
          bytes = new TextEncoder().encode(chapterText).length;
        } catch {
          // 极端环境下退回近似字节数
        }
        await control.throttle(Math.max(1, bytes));
      }
      if (control?.isCancelled?.()) return;
      contents[i] = chapterText;
      chapterTitles[i] = title;
      chapterUrls[i] = ch.url || '';
      finished++;
      onProgress?.(finished, chapters.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
  if (control?.isCancelled?.()) throw new Error(NOVEL_DOWNLOAD_CANCELLED);
  const title = record.title || book.title;
  const author = record.author || book.author || '';
  const sourceName = record.sourceName || '网络书源';

  if (format === 'txt') {
    const body = chapters.map((_, i) => `${chapterTitles[i]}\n\n${contents[i]}\n`).join('\n');
    const header = `${title}\n作者：${author || '佚名'}\n来源：${sourceName}\n\n`;
    return {
      format,
      file: createTextBookFile(
        `${header}${body}`,
        `《${title}》${author ? `作者：${author}` : ''}`,
        '网络小说',
      ),
    };
  }

  const parsed = chapters.map((_, i) => ({
    title: chapterTitles[i] || `第${i + 1}章`,
    blocks: parseNovelContent(contents[i] || '', chapterUrls[i] || undefined),
  }));

  if (format === 'html') {
    return { format, file: buildHtmlBook(title, author, sourceName, parsed) };
  }

  const epub = await buildNovelEpub(
    {
      title,
      author: author || '佚名',
      sourceName,
      chapters: parsed,
    },
    {
      referer: chapterUrls.find((url) => !!url),
      isCancelled: control?.isCancelled,
    },
  );
  return { format, file: epub };
};

/**
 * 把一本网络小说加入书库为「在线阅读」分组下的虚拟书籍：
 * 不需要本地文件，正文由阅读器按章从书源拉取，阅读进度与页面设置走 Readest 原生书籍配置。
 */
export const buildOnlineNovelBook = async (
  target: OnlineNovelOpenTarget,
  existingBook?: Book | null,
): Promise<{ book: Book; record: OnlineBookRecord }> => {
  const record = await prepareOnlineNovelRecord(target);
  const ref: OnlineNovelRef = {
    key: record.key,
    bookId: record.bookId,
    sourceName: record.sourceName,
  };
  const now = Date.now();
  const hash = onlineNovelHash(ref);
  const url = buildOnlineNovelUrl(ref);
  const metadata: BookMetadata = {
    ...(existingBook?.metadata || {}),
    title: record.title,
    author: record.author,
    language: 'zh',
    description: record.description,
    identifier: url,
    onlineNovel: {
      key: record.key,
      bookId: record.bookId,
      sourceName: record.sourceName,
      coverUrl: record.coverUrl || '',
      coverUrlSynced:
        existingBook?.metadata?.onlineNovel?.coverUrl === record.coverUrl
          ? existingBook.metadata.onlineNovel.coverUrlSynced
          : undefined,
    },
  };
  const book: Book = {
    ...(existingBook || {}),
    hash,
    url,
    format: 'EPUB',
    title: record.title,
    author: record.author,
    metadata,
    groupId: ONLINE_NOVEL_GROUP_ID,
    groupName: ONLINE_NOVEL_GROUP_NAME,
    createdAt: existingBook?.createdAt || now,
    updatedAt: now,
    downloadedAt: existingBook?.downloadedAt || now,
    uploadedAt: null,
    deletedAt: null,
  };
  return { book, record };
};

const legacyMigrationAttempted = new Set<string>();

/**
 * 把 v1.3 旧在线书架（localStorage）里浏览过的书记录迁移进书库的「在线阅读」分组，
 * 避免老用户升级后历史小说消失。迁移是幂等的，按 hash 去重。
 */
export const migrateLegacyOnlineShelf = async (
  envConfig: EnvConfigType,
  appService: Pick<
    AppService,
    'exists' | 'createDir' | 'writeFile' | 'generateCoverImageUrl' | 'updateCoverImage'
  >,
  existingBooks: Book[],
): Promise<void> => {
  let records: OnlineBookRecord[] = [];
  try {
    records = loadOnlineShelf();
  } catch {
    return;
  }
  if (!records.length) return;
  const existingHashes = new Set(existingBooks.map((b) => b.hash));
  for (const rec of records) {
    const ref: OnlineNovelRef = { key: rec.key, bookId: rec.bookId, sourceName: rec.sourceName };
    const hash = onlineNovelHash(ref);
    if (existingHashes.has(hash) || legacyMigrationAttempted.has(hash)) continue;
    legacyMigrationAttempted.add(hash);
    try {
      const { book } = await buildOnlineNovelBook({
        item: {
          key: rec.key,
          sourceName: rec.sourceName,
          bookId: rec.bookId,
          title: rec.title,
          author: rec.author,
        },
        chapters: rec.chapters as unknown as NovelChapter[],
        title: rec.title,
        author: rec.author,
        description: rec.description,
      });
      book.coverImageUrl = await ensureOnlineNovelCover(appService, book);
      await useLibraryStore.getState().updateBooks(envConfig, [book]);
    } catch (e) {
      console.warn('Failed to migrate legacy online novel:', rec.title, e);
    }
  }
};
