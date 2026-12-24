import { md5 } from '@/utils/md5';

/** 牛蛙小说：在线阅读书籍在书库里的无文件描述符。 */
export const ONLINE_NOVEL_SCHEME = 'niuwaonline://';

export interface OnlineNovelRef {
  key: string;
  bookId: string;
  sourceName?: string;
}

export const buildOnlineNovelUrl = (ref: OnlineNovelRef): string =>
  ONLINE_NOVEL_SCHEME +
  encodeURIComponent(
    JSON.stringify({
      key: ref.key,
      bookId: ref.bookId,
      sourceName: ref.sourceName || '',
    }),
  );

export const isOnlineNovelUrl = (url?: string | null): boolean =>
  !!url && url.startsWith(ONLINE_NOVEL_SCHEME);

export const parseOnlineNovelUrl = (url: string): OnlineNovelRef => {
  const raw = JSON.parse(
    decodeURIComponent(url.slice(ONLINE_NOVEL_SCHEME.length)),
  ) as OnlineNovelRef;
  return {
    key: String(raw.key || ''),
    bookId: String(raw.bookId || ''),
    sourceName: String(raw.sourceName || ''),
  };
};

export const onlineNovelHash = (ref: OnlineNovelRef): string => md5(buildOnlineNovelUrl(ref));

export const isOnlineNovelBook = (book: { url?: string | null } | null | undefined): boolean =>
  !!book && isOnlineNovelUrl(book.url);
