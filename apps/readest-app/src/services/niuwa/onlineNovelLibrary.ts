import type { Book } from '@/types/book';
import type { BookMetadata } from '@/libs/document';
import type { AppService } from '@/types/system';
import type { EnvConfigType } from '@/services/environment';
import { useLibraryStore } from '@/store/libraryStore';
import { md5 } from '@/utils/md5';
import { getCoverFilename } from '@/utils/book';
import { novelDetail, type NovelBook, type NovelChapter, type NovelSearchItem } from '@/utils/novelBridge';
import {
  getOnlineBook,
  loadOnlineShelf,
  onlineBookId,
  upsertOnlineBook,
  type OnlineBookRecord,
} from '@/utils/onlineLibrary';
import { generateCoverSvg } from '@/services/send/conversion/coverGenerator';
import { rasterizeCoverSvg } from '@/services/rss/feedBook';
import { buildOnlineNovelUrl, onlineNovelHash, type OnlineNovelRef } from './onlineBookUrl';

export const ONLINE_NOVEL_GROUP_NAME = '在线阅读';
const ONLINE_NOVEL_GROUP_ID = md5('niuwa-online-novel-group');

export interface OnlineNovelOpenTarget {
  item: NovelSearchItem;
  book?: NovelBook | null;
  chapters?: NovelChapter[];
  title?: string;
  author?: string;
  description?: string;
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

export const ensureOnlineNovelCover = async (
  appService: Pick<AppService, 'exists' | 'createDir' | 'writeFile' | 'generateCoverImageUrl'>,
  book: Book,
): Promise<string | undefined> => {
  try {
    const coverFilename = getCoverFilename(book);
    if (!(await appService.exists(coverFilename, 'Books'))) {
      const svg = generateCoverSvg({
        title: book.title,
        siteName: '在线阅读',
        author: book.author || book.metadata?.onlineNovel?.sourceName || '',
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
  appService: Pick<AppService, 'exists' | 'createDir' | 'writeFile' | 'generateCoverImageUrl'>,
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
        item: { key: rec.key, sourceName: rec.sourceName, bookId: rec.bookId, title: rec.title, author: rec.author },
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
