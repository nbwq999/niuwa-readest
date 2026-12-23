'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  MdArrowBack,
  MdClose,
  MdDownload,
  MdOutlineLibraryBooks,
  MdRefresh,
  MdSearch,
  MdWhatshot,
} from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import OnlineNovelSearch, { OnlineNovelDetail } from './OnlineNovelSearch';
import ArchiveShelf from './ArchiveShelf';
import MobileBottomNav from '@/components/MobileBottomNav';
import NovelDownloadPanel from './NovelDownloadPanel';
import { useNovelDownloads } from '@/services/niuwa/novelDownloadManager';
import BookCover from '@/components/BookCover';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useRouter } from 'next/navigation';
import { navigateToReader } from '@/utils/nav';
import { isOnlineNovelBook } from '@/services/niuwa/onlineBookUrl';
import { createBookFilter } from '../utils/libraryUtils';
import {
  hasNovelBridge,
  hasNovelDiscovery,
  novelDiscoveryCatalog,
  novelDiscoveryList,
  novelDiscoveryTrending,
  type NovelDiscoveryBook,
  type NovelDiscoveryList,
  type NovelDiscoverySite,
  type NovelSearchItem,
} from '@/utils/novelBridge';

interface HomeScreenProps {
  onImport: (file: File) => Promise<boolean>;
}

type DiscoverSection = 'ranking' | 'booklist';

type DiscoveryListCache = {
  name?: string;
  list?: NovelDiscoveryList;
  books: NovelDiscoveryBook[];
  page?: number;
  total?: number;
  has_more?: boolean;
};

const SITE_LABELS: Record<string, string> = {
  qidian: '起点',
  qqreader: 'QQ阅读',
  weread: '微信读书',
  ciweimao: '刺猬猫',
  faloo: '飞卢',
  fanqienovel: '番茄',
  n17k: '17K',
  sfacg: 'SF轻文',
  ciyuanji: '次元姬',
  kadokado: '角角者',
  alphapolis: '阿尔法',
};

const siteLabel = (key: string, fallback = ''): string => SITE_LABELS[key] || fallback || key;

// 发现页榜单每日缓存：同一份缓存只保留当天数据；跨天后读取会先删除旧缓存，再按需写入新榜单。
const DISCOVERY_DAY_CACHE_KEY = 'niuwa.discovery.day-cache.v1';

type DiscoveryDayCache = {
  day: string;
  entries: Record<string, unknown>;
};

const todayCacheKey = (): string => {
  const now = new Date();
  const month = `${now.getMonth() + 1}`.padStart(2, '0');
  const day = `${now.getDate()}`.padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
};

const readDiscoveryDayCache = (): DiscoveryDayCache | null => {
  try {
    const raw = window.localStorage.getItem(DISCOVERY_DAY_CACHE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as DiscoveryDayCache;
    if (!data || data.day !== todayCacheKey() || !data.entries) {
      // 昨天的榜单直接删掉，次日只展示新获取的内容。
      window.localStorage.removeItem(DISCOVERY_DAY_CACHE_KEY);
      return null;
    }
    return data;
  } catch {
    try {
      window.localStorage.removeItem(DISCOVERY_DAY_CACHE_KEY);
    } catch {
      // ignore
    }
    return null;
  }
};

const readDiscoveryCache = <T,>(key: string): T | null => {
  const cache = readDiscoveryDayCache();
  if (!cache) return null;
  return (cache.entries[key] as T) ?? null;
};

const writeDiscoveryCache = (key: string, value: unknown): void => {
  try {
    const day = todayCacheKey();
    let cache = readDiscoveryDayCache();
    if (!cache) {
      cache = { day, entries: {} };
    }
    cache.entries[key] = value;
    window.localStorage.setItem(DISCOVERY_DAY_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // 存储不可用时不影响正常联网加载
  }
};

const TRENDING_CACHE_KEY = 'trending';
const CATALOG_CACHE_KEY = 'catalog';
const listCacheKey = (site: string, listId: string, page: number): string =>
  `list:${site}:${listId}:${page}`;

const normalizeCover = (raw?: string): string => {
  const url = (raw || '').trim();
  if (!url) return '';
  if (url.startsWith('//')) return 'https:' + url;
  return url;
};

const toSearchItem = (book: NovelDiscoveryBook): NovelSearchItem => ({
  key: book.site,
  sourceName: siteLabel(book.site),
  bookId: book.book_id,
  title: book.title || book.book_id || '未命名小说',
  author: (book.author || '').trim(),
  latestChapter: (book.latest_chapter || '').trim(),
  description: (book.description || '').trim(),
  coverUrl: normalizeCover(book.cover_url),
  url: book.url || '',
});

const DiscoveryCover: React.FC<{ book: NovelDiscoveryBook; rank?: number }> = ({ book, rank }) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [book.cover_url]);
  const src = normalizeCover(book.cover_url);
  const title = book.title || book.book_id || '书';
  return (
    <div className='bg-base-200 relative aspect-[3/4] w-full overflow-hidden rounded-lg shadow-sm'>
      {src && !failed ? (
        <img
          src={src}
          alt={title}
          loading='lazy'
          draggable={false}
          referrerPolicy='no-referrer'
          onError={() => setFailed(true)}
          className='h-full w-full object-cover'
        />
      ) : (
        <div className='from-primary/75 to-base-300 text-primary-content flex h-full w-full flex-col items-center justify-center gap-1 bg-gradient-to-br'>
          <span className='text-2xl font-bold leading-none'>{title.charAt(0)}</span>
          <span className='max-w-full truncate px-1 text-[9px] opacity-85'>
            {siteLabel(book.site)}
          </span>
        </div>
      )}
      {rank != null && (
        <span className='bg-black/65 absolute left-1.5 top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[10px] font-bold text-white'>
          {rank}
        </span>
      )}
      <span className='bg-black/55 absolute bottom-1 right-1 max-w-[80%] truncate rounded px-1 py-0.5 text-[9px] leading-none text-white'>
        {siteLabel(book.site)}
      </span>
    </div>
  );
};

const DiscoveryBookGrid: React.FC<{
  books: NovelDiscoveryBook[];
  rankOffset?: number;
  onSelect: (book: NovelDiscoveryBook) => void;
}> = ({ books, rankOffset = 0, onSelect }) => (
  <div className='grid grid-cols-3 gap-x-2.5 gap-y-3 px-3 pb-2'>
    {books.map((book, index) => (
      <button
        key={`${book.site}-${book.book_id}-${index}`}
        type='button'
        className='group flex min-w-0 flex-col text-left active:opacity-80'
        onClick={() => onSelect(book)}
      >
        <DiscoveryCover book={book} rank={rankOffset + index + 1} />
        <span className='text-base-content mt-1 line-clamp-2 text-xs font-semibold leading-tight'>
          {book.title || book.book_id || '未命名小说'}
        </span>
        <span className='text-base-content/55 mt-0.5 truncate text-[10px]'>
          {book.author || '未知作者'}
        </span>
      </button>
    ))}
  </div>
);

const DiscoverySection: React.FC<{ onSelect: (book: NovelDiscoveryBook) => void }> = ({
  onSelect,
}) => {
  const [section, setSection] = useState<DiscoverSection>('ranking');
  const isDarkMode = useThemeStore((state) => state.isDarkMode);
  const [trendingBooks, setTrendingBooks] = useState<NovelDiscoveryBook[]>([]);
  const [trendingLoading, setTrendingLoading] = useState(false);
  const [trendingError, setTrendingError] = useState('');
  const trendingLoadedRef = useRef(false);

  const [catalog, setCatalog] = useState<NovelDiscoverySite[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState('');
  const catalogLoadedRef = useRef(false);

  const [activeSite, setActiveSite] = useState('');
  const [activeList, setActiveList] = useState<
    (NovelDiscoveryList & { site: string; siteName: string }) | null
  >(null);
  const [books, setBooks] = useState<NovelDiscoveryBook[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const listReqRef = useRef(0);

  const loadTrending = useCallback(async (force = false) => {
    if (!hasNovelDiscovery()) return;
    if (trendingLoadedRef.current && !force) return;
    if (!force) {
      const cached = readDiscoveryCache<NovelDiscoveryBook[]>(TRENDING_CACHE_KEY);
      if (cached && Array.isArray(cached) && cached.length > 0) {
        setTrendingBooks(cached);
        setTrendingError('');
        setTrendingLoading(false);
        trendingLoadedRef.current = true;
        return;
      }
    }
    setTrendingLoading(true);
    setTrendingError('');
    const res = await novelDiscoveryTrending(30);
    if (!res) {
      setTrendingError('正在读榜单加载失败，请检查网络后重试');
    } else {
      const nextBooks = res.books || [];
      if (nextBooks.length > 0) {
        writeDiscoveryCache(TRENDING_CACHE_KEY, nextBooks);
      }
      setTrendingBooks(nextBooks);
      trendingLoadedRef.current = true;
    }
    setTrendingLoading(false);
  }, []);

  const loadCatalog = useCallback(async (force = false) => {
    if (!hasNovelDiscovery()) return;
    if (catalogLoadedRef.current && !force) return;
    if (!force) {
      const cached = readDiscoveryCache<NovelDiscoverySite[]>(CATALOG_CACHE_KEY);
      if (cached && Array.isArray(cached) && cached.length > 0) {
        setCatalog(cached);
        setCatalogError('');
        setCatalogLoading(false);
        catalogLoadedRef.current = true;
        return;
      }
    }
    setCatalogLoading(true);
    setCatalogError('');
    const res = await novelDiscoveryCatalog();
    if (!res) {
      setCatalogError('榜单目录加载失败，请检查网络后重试');
    } else {
      const nextSites = res.sites || [];
      if (nextSites.length > 0) {
        writeDiscoveryCache(CATALOG_CACHE_KEY, nextSites);
      }
      setCatalog(nextSites);
      catalogLoadedRef.current = true;
    }
    setCatalogLoading(false);
  }, []);

  useEffect(() => {
    if (!hasNovelDiscovery()) return;
    void loadTrending();
    void loadCatalog();
  }, [loadTrending, loadCatalog]);

  useEffect(() => {
    if (!hasNovelDiscovery()) return;
    void loadCatalog();
  }, [section, loadCatalog]);

  const sitesForSection = useMemo(
    () =>
      catalog.filter((source) =>
        (source.lists || []).some(
          (list) => list.kind === (section === 'booklist' ? 'booklist' : 'ranking'),
        ),
      ),
    [catalog, section],
  );

  const effectiveSite = sitesForSection.some((source) => source.site === activeSite)
    ? activeSite
    : sitesForSection[0]?.site || '';

  const activeSource = sitesForSection.find((source) => source.site === effectiveSite);
  const listsForSite = activeSource
    ? (activeSource.lists || []).filter(
        (list) => list.kind === (section === 'booklist' ? 'booklist' : 'ranking'),
      )
    : [];

  const openList = async (
    source: NovelDiscoverySite,
    list: NovelDiscoveryList,
    requestedPage = 1,
  ) => {
    const token = ++listReqRef.current;
    const pageSize = 30;
    setActiveList({ ...list, site: source.site, siteName: source.name || siteLabel(source.site) });
    setPage(requestedPage);
    setListError('');
    if (requestedPage <= 1) {
      setBooks([]);
      setTotal(0);
      setHasMore(false);
    }
    const cached = readDiscoveryCache<DiscoveryListCache>(
      listCacheKey(source.site, list.id, requestedPage),
    );
    if (cached && Array.isArray(cached.books) && cached.books.length > 0) {
      setActiveList({
        ...(cached.list || list),
        site: source.site,
        siteName: cached.name || source.name || siteLabel(source.site),
      });
      setBooks(cached.books);
      setPage(Math.max(1, Number(cached.page) || requestedPage));
      setTotal(Number(cached.total) || 0);
      setHasMore(Boolean(cached.has_more));
      setListLoading(false);
      return;
    }
    setListLoading(true);
    const res = await novelDiscoveryList(source.site, list.id, requestedPage, pageSize);
    if (token !== listReqRef.current) return;
    if (!res) {
      setListError(`${source.name || siteLabel(source.site)}榜单加载失败，请稍后重试`);
    } else {
      const nextBooks = res.books || [];
      if (nextBooks.length > 0) {
        writeDiscoveryCache(listCacheKey(source.site, list.id, requestedPage), {
          name: res.name,
          list: res.list,
          books: nextBooks,
          page: res.page,
          total: res.total,
          has_more: res.has_more,
        } as DiscoveryListCache);
      }
      setActiveList({
        ...(res.list || list),
        site: source.site,
        siteName: res.name || source.name || siteLabel(source.site),
      });
      setBooks(nextBooks);
      setPage(Math.max(1, Number(res.page) || requestedPage));
      setTotal(Number(res.total) || 0);
      setHasMore(Boolean(res.has_more));
    }
    setListLoading(false);
  };

  const closeList = () => {
    listReqRef.current += 1;
    setActiveList(null);
    setBooks([]);
    setPage(1);
    setTotal(0);
    setHasMore(false);
    setListLoading(false);
    setListError('');
  };

  const switchSection = (next: DiscoverSection) => {
    if (next === section) return;
    listReqRef.current += 1;
    setSection(next);
    setActiveList(null);
    setBooks([]);
    setPage(1);
    setListError('');
  };

  const renderStatus = (text: string, isError = false, onRetry?: () => void) => (
    <div className='flex flex-col items-center gap-2 px-4 py-8 text-center'>
      <span className={clsx('text-xs', isError ? 'text-error' : 'text-base-content/55')}>
        {text}
      </span>
      {onRetry && (
        <button type='button' className='btn btn-ghost btn-xs gap-1' onClick={onRetry}>
          <MdRefresh className='h-3.5 w-3.5' /> 重试
        </button>
      )}
    </div>
  );

  return (
    <section className='mt-2 flex flex-col'>
      <div className='flex items-center justify-between px-4 pb-1'>
        <div className='flex items-center gap-1.5'>
          <MdWhatshot className='text-primary h-5 w-5' />
          <h2 className='text-base-content text-base font-bold'>大家都在读</h2>
        </div>
        <span className='text-base-content/50 text-[11px]'>
          {trendingLoading ? '正在汇总…' : `${trendingBooks.length} 本`}
        </span>
      </div>
      <div className='flex items-end justify-between px-4 pb-1'>
        <span className='text-base-content/45 text-[10px] font-semibold tracking-widest'>
          TRENDING NOW · 全站正在读
        </span>
        {trendingBooks.length > 0 && (
          <span className='text-base-content/40 text-[10px]'>左右滑动翻书 · 点中间看详情</span>
        )}
      </div>

      <div className='pb-1'>
        {trendingLoading && trendingBooks.length === 0 && renderStatus('正在汇总各渠道热读作品…')}
        {!trendingLoading &&
          trendingError &&
          renderStatus(trendingError, true, () => void loadTrending(true))}
        {!trendingLoading &&
          !trendingError &&
          trendingBooks.length === 0 &&
          renderStatus('暂时没有可展示的热读作品。')}
        {trendingBooks.length > 0 && (
          <ArchiveShelf
            books={trendingBooks}
            onSelect={onSelect}
            sourceLabel={(book) => siteLabel(book.site)}
            dark={isDarkMode}
          />
        )}
      </div>

      <div className='mt-3 flex items-center justify-between px-4 pb-2'>
        <div className='flex items-center gap-1.5'>
          <MdOutlineLibraryBooks className='text-primary h-4 w-4' />
          <h2 className='text-base-content text-base font-bold'>全网推荐榜单</h2>
        </div>
        <span className='text-base-content/45 text-[10px]'>来自原站公开榜单</span>
      </div>

      {!hasNovelDiscovery() && renderStatus('当前环境未接入发现页书源')}

      {hasNovelDiscovery() && (
        <div className='bg-base-200/80 mx-4 mb-3 flex rounded-2xl p-1'>
          {(
            [
              ['ranking', '排行榜'],
              ['booklist', '书单推荐'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type='button'
              onClick={() => switchSection(key)}
              className={clsx(
                'flex-1 rounded-xl py-2 text-xs font-semibold transition-colors',
                section === key ? 'bg-base-100 text-primary shadow-sm' : 'text-base-content/60',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {hasNovelDiscovery() && !activeList && (
        <div>
          <div className='px-3 pb-2'>
            <div className='text-base-content/45 text-[10px] font-semibold tracking-widest'>
              CURATED BY SOURCE
            </div>
            <div className='text-base-content text-sm font-bold'>
              {section === 'booklist' ? '书单推荐' : '排行榜'}
            </div>
            <div className='text-base-content/50 mt-0.5 text-[11px]'>
              {section === 'booklist'
                ? '只展示渠道公开维护的真实书单，不拼接或伪造内容。'
                : '选择渠道，再进入榜单查看当前热门作品。'}
            </div>
          </div>

          {catalogLoading && renderStatus('正在读取渠道榜单…')}
          {!catalogLoading &&
            catalogError &&
            renderStatus(catalogError, true, () => void loadCatalog(true))}

          {sitesForSection.length > 0 && (
            <div className='scrollbar-none flex gap-2 overflow-x-auto px-3 pb-3'>
              {sitesForSection.map((source) => {
                const listCount = (source.lists || []).filter(
                  (list) => list.kind === (section === 'booklist' ? 'booklist' : 'ranking'),
                ).length;
                const active = source.site === effectiveSite;
                return (
                  <button
                    key={source.site}
                    type='button'
                    onClick={() => setActiveSite(source.site)}
                    className={clsx(
                      'flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
                      active
                        ? 'border-primary bg-primary text-primary-content'
                        : 'border-base-200 bg-base-100 text-base-content/75',
                    )}
                  >
                    <span>{siteLabel(source.site, source.name)}</span>
                    <span
                      className={clsx(
                        'text-[10px]',
                        active ? 'opacity-80' : 'text-base-content/45',
                      )}
                    >
                      {listCount}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {!catalogLoading &&
            !catalogError &&
            sitesForSection.length === 0 &&
            renderStatus(
              section === 'booklist' ? '当前渠道暂未公开书单。' : '当前没有可用的榜单渠道。',
            )}

          <div className='flex flex-col gap-2.5 px-3 pb-3'>
            {listsForSite.map((list, index) => (
              <button
                key={list.id}
                type='button'
                className='border-base-200 bg-base-100 flex w-full items-center gap-3 rounded-xl border p-2.5 text-left active:opacity-80'
                onClick={() => activeSource && void openList(activeSource, list)}
              >
                <div className='from-primary/80 to-base-300 text-primary-content relative flex h-[68px] w-[54px] shrink-0 flex-col items-center justify-center overflow-hidden rounded-lg bg-gradient-to-br'>
                  {list.cover_url && (
                    <img
                      src={normalizeCover(list.cover_url)}
                      alt={list.name}
                      loading='lazy'
                      referrerPolicy='no-referrer'
                      className='absolute inset-0 h-full w-full object-cover'
                    />
                  )}
                  <span className='relative text-xl font-bold leading-none'>
                    {list.kind === 'booklist' ? '单' : '榜'}
                  </span>
                  <span className='bg-black/55 absolute bottom-0 left-0 right-0 truncate px-0.5 text-center text-[8px] leading-4 text-white'>
                    {activeSource ? siteLabel(activeSource.site, activeSource.name) : ''}
                  </span>
                </div>
                <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
                  <span className='flex items-center gap-1.5'>
                    <span className='text-base-content truncate text-sm font-bold'>
                      {list.name || '未命名榜单'}
                    </span>
                    <span className='text-base-content/35 shrink-0 text-[10px]'>
                      {String(index + 1).padStart(2, '0')}
                    </span>
                  </span>
                  <span className='text-base-content/60 line-clamp-2 text-[11px] leading-snug'>
                    {list.description || '查看原站公开内容'}
                  </span>
                  <span className='text-base-content/45 truncate text-[10px]'>
                    {[list.update_frequency, list.book_count ? `${list.book_count} 本` : '']
                      .filter(Boolean)
                      .join(' · ') || '原站实时内容'}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {hasNovelDiscovery() && activeList && (
        <div>
          <button
            type='button'
            className='text-base-content/70 hover:text-base-content mx-3 mb-2 flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium'
            onClick={closeList}
          >
            <MdArrowBack className='h-4 w-4' /> 返回榜单
          </button>
          <div className='border-base-200 bg-base-100 mx-3 mb-3 flex gap-3 rounded-xl border p-3'>
            <div className='from-primary/80 to-base-300 text-primary-content relative flex h-[78px] w-[62px] shrink-0 flex-col items-center justify-center overflow-hidden rounded-lg bg-gradient-to-br'>
              {activeList.cover_url && (
                <img
                  src={normalizeCover(activeList.cover_url)}
                  alt={activeList.name}
                  referrerPolicy='no-referrer'
                  className='absolute inset-0 h-full w-full object-cover'
                />
              )}
              <span className='relative text-2xl font-bold leading-none'>
                {activeList.kind === 'booklist' ? '单' : '榜'}
              </span>
            </div>
            <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
              <span className='text-primary text-[10px] font-semibold uppercase tracking-wide'>
                {activeList.siteName} · {activeList.kind === 'booklist' ? 'BOOKLIST' : 'RANKING'}
              </span>
              <span className='text-base-content truncate text-sm font-bold'>
                {activeList.name || '榜单详情'}
              </span>
              <span className='text-base-content/55 line-clamp-2 text-[11px] leading-snug'>
                {activeList.description || '以下内容直接来自原站公开页面。'}
              </span>
              <span className='text-base-content/45 mt-0.5 flex flex-wrap gap-1.5 text-[10px]'>
                {activeList.update_frequency && <span>{activeList.update_frequency}</span>}
                {(total > 0 || books.length > 0) && (
                  <span>{total > 0 ? `共 ${total} 本` : `${books.length} 本`}</span>
                )}
              </span>
            </div>
          </div>

          {listLoading && books.length === 0 && renderStatus('正在加载榜单…')}
          {!listLoading && listError && (
            <div className='flex justify-center'>
              <button
                type='button'
                className='btn btn-ghost btn-xs gap-1'
                onClick={() =>
                  activeList &&
                  void openList(
                    { site: activeList.site, name: activeList.siteName, lists: [] },
                    activeList,
                    page,
                  )
                }
              >
                <MdRefresh className='h-3.5 w-3.5' /> 重试
              </button>
            </div>
          )}
          {listError && <div className='text-error px-4 pb-3 text-center text-xs'>{listError}</div>}
          {!listLoading &&
            !listError &&
            books.length === 0 &&
            renderStatus('这个榜单暂时没有可展示的作品。')}
          {books.length > 0 && (
            <DiscoveryBookGrid books={books} rankOffset={(page - 1) * 30} onSelect={onSelect} />
          )}
          {(page > 1 || hasMore) && (
            <div className='flex items-center justify-between px-4 pb-4 pt-1'>
              <button
                type='button'
                className='btn btn-outline btn-xs'
                disabled={page <= 1 || listLoading}
                onClick={() =>
                  activeList &&
                  void openList(
                    { site: activeList.site, name: activeList.siteName, lists: [] },
                    activeList,
                    page - 1,
                  )
                }
              >
                上一页
              </button>
              <span className='text-base-content/50 text-[11px]'>
                第 {page} 页{total > 0 ? ` · 共 ${total} 本` : ''}
              </span>
              <button
                type='button'
                className='btn btn-outline btn-xs'
                disabled={!hasMore || listLoading}
                onClick={() =>
                  activeList &&
                  void openList(
                    { site: activeList.site, name: activeList.siteName, lists: [] },
                    activeList,
                    page + 1,
                  )
                }
              >
                下一页
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
};

const HomeScreen: React.FC<HomeScreenProps> = ({ onImport }) => {
  const { appService } = useEnv();
  const { safeAreaInsets, systemUIVisible, statusBarHeight } = useThemeStore();
  const router = useRouter();
  const libraryBooks = useLibraryStore((state) => state.library);
  const libraryLoaded = useLibraryStore((state) => state.libraryLoaded);
  const setLibrary = useLibraryStore((state) => state.setLibrary);
  const hasReadSettings = useSettingsStore((state) => !!state.settings.globalReadSettings);
  const setSettings = useSettingsStore((state) => state.setSettings);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<NovelSearchItem | null>(null);
  const [downloadPanelOpen, setDownloadPanelOpen] = useState(false);
  const downloadRecords = useNovelDownloads();
  const activeDownloadCount = downloadRecords.filter(
    (record) =>
      record.status === 'queued' ||
      record.status === 'downloading' ||
      record.status === 'paused' ||
      record.status === 'importing',
  ).length;
  const inputRef = useRef<HTMLInputElement>(null);

  const topInset = appService?.hasSafeAreaInset
    ? Math.max(safeAreaInsets?.top || 0, systemUIVisible ? statusBarHeight : 0)
    : 0;

  // 冷启动直接进入首页时也要先加载书架和阅读设置，否则进入阅读器时会被设置未就绪门控拦成空白页。
  useEffect(() => {
    if (!appService) return;
    let cancelled = false;
    if (!libraryLoaded) {
      void appService
        .loadLibraryBooks()
        .then((books) => {
          if (!cancelled) setLibrary(books);
        })
        .catch((err) => {
          console.warn('Failed to load library for home search:', err);
        });
    }
    if (!hasReadSettings) {
      void appService
        .loadSettings()
        .then((settings) => {
          if (!cancelled) setSettings(settings);
        })
        .catch((err) => {
          console.warn('Failed to load settings for home reader:', err);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [appService, libraryLoaded, hasReadSettings, setLibrary, setSettings]);

  const searchQuery = query.trim();
  const shelfMatches = useMemo(() => {
    if (!searchQuery) return [];
    const matches = createBookFilter(searchQuery);
    return libraryBooks.filter((book) => matches(book));
  }, [libraryBooks, searchQuery]);

  const openShelfBook = (bookHash: string) => {
    navigateToReader(router, [bookHash]);
  };

  return (
    <div className='home-page bg-base-100 text-base-content relative flex min-h-0 flex-1 flex-col overflow-hidden'>
      <div
        className='scroll-container min-h-0 flex-1 overflow-y-auto'
        style={{ paddingBottom: 'calc(76px + env(safe-area-inset-bottom))' }}
      >
        <header className='px-4 pb-2 pt-3' style={{ marginTop: topInset }}>
          <div className='flex items-center justify-between pb-3'>
            <div className='flex items-center gap-2'>
              <div className='bg-primary text-primary-content flex h-8 w-8 items-center justify-center rounded-xl text-base font-black shadow-sm'>
                牛
              </div>
              <div className='flex flex-col leading-tight'>
                <span className='text-base-content text-lg font-extrabold tracking-tight'>
                  牛蛙小说
                </span>
                <span className='text-base-content/50 text-[10px]'>全网书源 · 免费阅读</span>
              </div>
            </div>
            <div className='flex items-center gap-2'>
              <span className='bg-primary/10 text-primary rounded-full px-2.5 py-1 text-[10px] font-semibold'>
                41 个接口
              </span>
              <button
                type='button'
                onClick={() => setDownloadPanelOpen(true)}
                aria-label='小说下载进度与记录'
                title='小说下载进度与记录'
                className='bg-base-200/90 text-base-content/65 active:opacity-70 relative flex h-8 w-8 items-center justify-center rounded-full'
              >
                <MdDownload className='h-[18px] w-[18px]' />
                {activeDownloadCount > 0 && (
                  <span className='bg-primary text-primary-content absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-bold leading-none'>
                    {activeDownloadCount > 99 ? '99+' : activeDownloadCount}
                  </span>
                )}
              </button>
            </div>
          </div>

          <div className='relative flex items-center'>
            <MdSearch className='text-base-content/45 pointer-events-none absolute left-3.5 h-5 w-5' />
            <input
              ref={inputRef}
              type='text'
              inputMode='search'
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder='搜索书架藏书、全网小说…'
              enterKeyHint='search'
              className='bg-base-200/90 text-base-content placeholder:text-base-content/40 h-11 w-full rounded-2xl border-0 pr-10 pl-10 text-sm outline-none focus:ring-2 focus:ring-primary/35'
            />
            {query && (
              <button
                type='button'
                aria-label='清空搜索'
                className='text-base-content/50 absolute right-3 flex h-6 w-6 items-center justify-center rounded-full'
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
              >
                <MdClose className='h-4 w-4' />
              </button>
            )}
          </div>
          {hasNovelBridge() && !searchQuery && (
            <div className='text-base-content/45 mt-2 flex items-center gap-1 px-1 text-[10px]'>
              <MdOutlineLibraryBooks className='h-3.5 w-3.5' />
              先搜书架藏书（含在线阅读），再搜内置全网书源
            </div>
          )}
        </header>

        {searchQuery && (
          <div className='mb-2'>
            <section className='px-4 pb-3'>
              <div className='flex items-center justify-between pb-2'>
                <div className='text-base-content text-sm font-bold'>书架中的匹配</div>
                <span className='text-base-content/50 text-[11px]'>
                  {shelfMatches.length > 0 ? `${shelfMatches.length} 本` : '书架藏书（含在线阅读）'}
                </span>
              </div>
              {shelfMatches.length === 0 ? (
                <div className='border-base-200 bg-base-100 text-base-content/50 rounded-xl border px-3 py-4 text-center text-xs'>
                  书架中没有匹配的书籍，可从下方全网书源中查找
                </div>
              ) : (
                <div className='grid grid-cols-3 gap-x-3 gap-y-4'>
                  {shelfMatches.map((book) => {
                    const online = isOnlineNovelBook(book);
                    const onlineSource = book.metadata?.onlineNovel?.sourceName?.trim() || '';
                    const percent =
                      book.progress && book.progress[1] > 0
                        ? Math.round((book.progress[0] / book.progress[1]) * 100)
                        : null;
                    return (
                      <button
                        key={book.hash}
                        type='button'
                        onClick={() => openShelfBook(book.hash)}
                        className='active:opacity-80 flex min-w-0 flex-col text-left'
                      >
                        <span className='border-base-200 bg-base-200/70 relative block aspect-[28/41] w-full overflow-hidden rounded-lg border shadow-sm'>
                          <BookCover
                            mode='grid'
                            book={book}
                            coverFit='crop'
                            showSpine={false}
                            imageClassName='rounded-lg'
                          />
                          {(online || percent !== null) && (
                            <span className='pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-1 bg-gradient-to-t from-black/70 to-transparent px-1 pb-1 pt-4 text-[9px] text-white'>
                              {online ? (
                                <span className='max-w-full truncate'>
                                  {onlineSource ? `在线阅读 · ${onlineSource}` : '在线阅读'}
                                </span>
                              ) : (
                                <span />
                              )}
                              {percent !== null && <span className='shrink-0'>{percent}%</span>}
                            </span>
                          )}
                        </span>
                        <span className='text-base-content mt-1.5 line-clamp-2 text-xs font-semibold leading-snug'>
                          {book.title || '未命名书籍'}
                        </span>
                        <span className='text-base-content/55 mt-0.5 truncate text-[10px]'>
                          {(book.author || '').trim() || '未知作者'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            <div className='text-base-content px-4 pb-1 text-sm font-bold'>全网搜索</div>
            <OnlineNovelSearch query={searchQuery} onImport={onImport} />
          </div>
        )}

        <DiscoverySection onSelect={(book) => setSelected(toSearchItem(book))} />
      </div>

      <OnlineNovelDetail item={selected} onClose={() => setSelected(null)} onImport={onImport} />

      <NovelDownloadPanel open={downloadPanelOpen} onClose={() => setDownloadPanelOpen(false)} />

      <MobileBottomNav active='home' />
    </div>
  );
};

export default HomeScreen;
