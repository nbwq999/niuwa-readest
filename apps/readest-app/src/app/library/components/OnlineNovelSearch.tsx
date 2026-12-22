'use client';

import React, { useEffect, useRef, useState } from 'react';
import Dialog from '@/components/Dialog';
import { useTranslation } from '@/hooks/useTranslation';
import { useEnv } from '@/context/EnvContext';
import { useAppRouter } from '@/hooks/useAppRouter';
import { useLibraryStore } from '@/store/libraryStore';
import { navigateToReader } from '@/utils/nav';
import { createTextBookFile } from '@/utils/txt';
import { buildOnlineNovelBook, ensureOnlineNovelCover } from '@/services/niuwa/onlineNovelLibrary';
import { onlineNovelHash } from '@/services/niuwa/onlineBookUrl';
import {
  hasNovelBridge,
  novelChapter,
  novelDetail,
  novelSearchAll,
  novelSites,
  type NovelBook,
  type NovelSearchItem,
} from '@/utils/novelBridge';

interface OnlineNovelSearchProps {
  query: string;
  onImport: (file: File) => Promise<boolean>;
}

const normalizeSearchCoverUrl = (raw?: string): string => {
  const url = (raw || '').trim();
  if (!url) return '';
  if (url.startsWith('//')) return 'https:' + url;
  return url;
};

/** 书源搜索结果的封面：有真实封面就加载图片，缺失或加载失败时展示首字占位图。 */
const NovelSearchCover: React.FC<{ item: NovelSearchItem }> = ({ item }) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [item.coverUrl]);
  const src = normalizeSearchCoverUrl(item.coverUrl);
  if (src && !failed) {
    return (
      <img
        src={src}
        alt={item.title}
        loading='lazy'
        draggable={false}
        referrerPolicy='no-referrer'
        onError={() => setFailed(true)}
        className='bg-base-200 h-16 w-12 shrink-0 rounded-sm object-cover shadow-sm'
      />
    );
  }
  return (
    <span className='from-primary/80 to-base-300 text-primary-content flex h-16 w-12 shrink-0 flex-col items-center justify-center gap-0.5 rounded-sm bg-gradient-to-br shadow-sm'>
      <span className='text-lg font-bold leading-none'>{item.title.charAt(0)}</span>
      <span className='max-w-full truncate px-0.5 text-[8px] leading-none opacity-80'>
        {item.sourceName}
      </span>
    </span>
  );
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

export const OnlineNovelDetail: React.FC<{
  item: NovelSearchItem | null;
  onClose: () => void;
  onImport: (file: File) => Promise<boolean>;
}> = ({ item, onClose, onImport }) => {
  const _ = useTranslation();
  const router = useAppRouter();
  const { appService, envConfig } = useEnv();
  const [book, setBook] = useState<NovelBook | null>(null);
  const [openingOnline, setOpeningOnline] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [total, setTotal] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const cancelRef = useRef(false);

  useEffect(() => {
    if (!item) return;
    cancelRef.current = false;
    setBook(null);
    setError(null);
    setBusy(false);
    setDone(0);
    setTotal(0);
    setMessage(null);
    setOpeningOnline(false);
    setLoading(true);
    novelDetail(item.key, item.bookId)
      .then((b) => {
        if (cancelRef.current) return;
        if (!b || b.error) {
          setError(b?.error || '详情加载失败');
        } else {
          setBook(b);
        }
      })
      .finally(() => setLoading(false));
    return () => {
      cancelRef.current = true;
    };
  }, [item]);

  const startDownload = async () => {
    if (!item || !book || busy) return;
    const chapters = book.chapters || [];
    if (!chapters.length) {
      setError('该书籍没有可下载的章节');
      return;
    }
    cancelRef.current = false;
    setBusy(true);
    setError(null);
    setMessage(null);
    setTotal(chapters.length);
    setDone(0);
    const texts = new Array<string>(chapters.length).fill('');
    let cursor = 0;
    let finished = 0;
    let failed = 0;
    const worker = async () => {
      while (!cancelRef.current) {
        const i = cursor++;
        if (i >= chapters.length) return;
        const ch = chapters[i]!;
        const c = await novelChapter(item.key, item.bookId, ch);
        if (c && c.content && c.content.trim()) {
          texts[i] = `${chapterHeading(i, c.title || ch.title || '')}\n\n${c.content.trim()}\n`;
        } else {
          failed++;
          texts[i] = `${chapterHeading(i, ch.title || '')}\n\n（本章抓取失败，请稍后在源站阅读）\n`;
        }
        finished++;
        setDone(finished);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
    if (cancelRef.current) {
      setBusy(false);
      setMessage('已取消下载');
      return;
    }
    const body =
      `${book.title || item.title}\n作者：${book.author || item.author || '佚名'}\n\n` +
      texts.join('\n');
    try {
      const file = createTextBookFile(
        body,
        `${book.title || item.title} - ${book.author || item.author || ''}`.trim(),
        '网络小说',
      );
      const ok = await onImport(file);
      if (cancelRef.current) return;
      if (ok) {
        setMessage(
          '已加入书库，可在书架中打开阅读' + (failed > 0 ? `（${failed} 章抓取失败）` : ''),
        );
      } else {
        setError('导入书库失败');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入书库失败');
    } finally {
      setBusy(false);
    }
  };

  const startOnlineRead = async () => {
    if (!item || !book || openingOnline) return;
    setOpeningOnline(true);
    setError(null);
    try {
      const ref = { key: item.key, bookId: item.bookId, sourceName: item.sourceName };
      const existing = useLibraryStore.getState().getBookByHash(onlineNovelHash(ref)) || null;
      const { book: onlineBook } = await buildOnlineNovelBook(
        {
          item,
          book,
          title: book.title || item.title,
          author: book.author || item.author || '',
          description: book.description || item.description || '',
        },
        existing,
      );
      if (appService) {
        const cover = await ensureOnlineNovelCover(appService, onlineBook);
        if (cover) {
          onlineBook.coverImageUrl = cover;
          onlineBook.coverDownloadedAt = Date.now();
        }
      }
      await useLibraryStore.getState().updateBooks(envConfig, [onlineBook]);
      onClose();
      setTimeout(() => {
        navigateToReader(router, [onlineBook.hash]);
      }, 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : '打开在线阅读失败');
      setOpeningOnline(false);
    }
  };

  const chapters = book?.chapters || [];
  return (
    <Dialog
      isOpen={!!item}
      onClose={() => {
        if (!busy && !openingOnline) onClose();
      }}
      title={item?.title || ''}
      boxClassName='sm:w-[560px]! sm:max-w-[560px]! sm:h-auto! sm:max-h-[82vh]!'
    >
      <div className='flex flex-col gap-3 pb-6 pt-2'>
        <div className='text-base-content/70 text-sm'>
          {item?.sourceName} · {book?.author || item?.author || '佚名'}
        </div>
        {loading && <div className='text-base-content/70 text-sm'>正在获取详情与目录…</div>}
        {error && <div className='text-error text-sm'>{error}</div>}
        {book && (
          <>
            {book.description && (
              <div className='text-base-content/80 max-h-32 overflow-y-auto text-sm leading-relaxed whitespace-pre-wrap'>
                {book.description}
              </div>
            )}
            <div className='text-base-content/70 text-sm'>
              共 {chapters.length} 章 · {book.title}
            </div>
            {busy && (
              <div className='flex flex-col gap-1'>
                <div className='text-base-content/80 text-sm'>
                  正在下载并生成书籍 {done} / {total} 章
                </div>
                <progress
                  className='progress progress-success w-full'
                  value={done}
                  max={Math.max(1, total)}
                />
              </div>
            )}
            {message && <div className='text-success text-sm'>{message}</div>}
            <div className='flex flex-wrap justify-end gap-2 pt-2'>
              {busy ? (
                <button
                  type='button'
                  className='btn btn-outline btn-sm'
                  onClick={() => {
                    cancelRef.current = true;
                  }}
                >
                  取消下载
                </button>
              ) : (
                <>
                  <button type='button' className='btn btn-ghost btn-sm' onClick={onClose}>
                    关闭
                  </button>
                  <button
                    type='button'
                    className='btn btn-outline btn-sm'
                    onClick={() => void startDownload()}
                    disabled={!chapters.length}
                  >
                    {message ? '重新下载到书库' : '下载全本到书库'}
                  </button>
                  <button
                    type='button'
                    className='btn btn-primary btn-sm'
                    onClick={() => void startOnlineRead()}
                    disabled={openingOnline || !chapters.length}
                  >
                    {openingOnline ? '正在打开阅读器…' : '在线阅读'}
                  </button>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
};

/**
 * 牛蛙小说：书库搜索框输入时，同时用内置的 41 个 Go 书源接口搜索网络小说。
 * 仅 Android 壳（window.NovelBridge）下有结果；点进详情后可一键抓取全本生成书籍导入书库。
 */
const OnlineNovelSearch: React.FC<OnlineNovelSearchProps> = ({ query, onImport }) => {
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<NovelSearchItem[]>([]);
  const [sourceCount, setSourceCount] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [selected, setSelected] = useState<NovelSearchItem | null>(null);
  const reqRef = useRef(0);

  useEffect(() => {
    const q = query.trim();
    if (!q || !hasNovelBridge()) {
      setItems([]);
      setLoading(false);
      return;
    }
    const req = ++reqRef.current;
    setLoading(true);
    setItems([]);
    const allSites = novelSites();
    setTotalCount(allSites.length);
    setSourceCount(allSites.filter((s) => s.search).length);
    const timer = setTimeout(() => {
      novelSearchAll(q, 8, (partial) => {
        if (req !== reqRef.current) return;
        // 边搜边显示：先按精确度排好序的增量结果，慢源继续在后台补
        setItems(partial);
      })
        .then((res) => {
          if (req !== reqRef.current) return;
          setItems(res);
        })
        .finally(() => {
          if (req === reqRef.current) setLoading(false);
        });
    }, 350);
    return () => clearTimeout(timer);
  }, [query]);

  if (!hasNovelBridge() || !query.trim()) return null;

  return (
    <div className='border-base-200 bg-base-100 mx-2 mb-2 shrink-0 rounded-xl border px-3 py-2'>
      <div className='text-base-content/70 flex items-center justify-between pb-1 text-xs font-semibold'>
        <span>
          网络书源（内置 {totalCount || 41} 个接口，{sourceCount || 31} 个支持搜索）
        </span>
        <span>
          {loading
            ? items.length > 0
              ? `找到 ${items.length} 本，继续搜索中…`
              : '正在并发搜索…'
            : `找到 ${items.length} 本`}
        </span>
      </div>
      {loading && <progress className='progress progress-success mb-1 h-1 w-full' />}
      {!loading && items.length === 0 && (
        <div className='text-base-content/50 py-2 text-xs'>
          网络书源暂无结果，可换个关键词或稍后重试
        </div>
      )}
      {items.length > 0 && (
        <div className='max-h-[40vh] overflow-y-auto'>
          {items.map((it, idx) => (
            <button
              key={`${it.key}-${it.bookId}-${idx}`}
              type='button'
              className='hover:bg-base-200 flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left'
              onClick={() => setSelected(it)}
            >
              <NovelSearchCover item={it} />
              <span className='flex min-w-0 flex-1 flex-col'>
                <span className='text-base-content truncate text-sm font-semibold'>{it.title}</span>
                <span className='text-base-content/60 truncate text-xs'>
                  {it.author || '佚名'} · {it.sourceName}
                </span>
                {it.latestChapter && (
                  <span className='text-base-content/50 truncate text-[11px]'>
                    最新：{it.latestChapter}
                  </span>
                )}
              </span>
              <span className='text-primary shrink-0 text-xs font-medium'>详情 ›</span>
            </button>
          ))}
        </div>
      )}
      <OnlineNovelDetail item={selected} onClose={() => setSelected(null)} onImport={onImport} />
    </div>
  );
};

export default OnlineNovelSearch;
