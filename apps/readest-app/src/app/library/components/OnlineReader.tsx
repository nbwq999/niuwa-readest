'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { novelChapter, novelDetail, type NovelBook, type NovelSearchItem } from '@/utils/novelBridge';
import {
  onlineBookId,
  upsertOnlineBook,
  updateOnlineProgress,
  type OnlineBookRecord,
} from '@/utils/onlineLibrary';

interface CachedChapter {
  title: string;
  content: string;
}

const FONT_KEY = 'niuwa_online_font_size';

/**
 * 牛蛙小说：在线读书器。
 * 点搜索结果「在线阅读」即可直接看，不需要先下载全本；按章拉取正文并在后台预取下一章，
 * 阅读进度写入本地在线书架（localStorage），下次从原章节续读。
 */
const OnlineReaderHost: React.FC = () => {
  const [record, setRecord] = useState<OnlineBookRecord | null>(null);
  const [chapterIdx, setChapterIdx] = useState(0);
  const [chapter, setChapter] = useState<CachedChapter | null>(null);
  const [loading, setLoading] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCatalog, setShowCatalog] = useState(false);
  const [fontSize, setFontSize] = useState(18);
  const [night, setNight] = useState(false);
  const cacheRef = useRef<Map<string, CachedChapter>>(new Map());
  const contentRef = useRef<HTMLDivElement | null>(null);
  const reqRef = useRef(0);
  const recordRef = useRef<OnlineBookRecord | null>(null);
  const idxRef = useRef(0);

  useEffect(() => {
    recordRef.current = record;
    idxRef.current = chapterIdx;
  }, [record, chapterIdx]);

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(FONT_KEY));
      if (saved >= 12 && saved <= 30) setFontSize(saved);
    } catch {
      /* ignore */
    }
  }, []);

  const closeReader = useCallback(() => {
    reqRef.current++;
    if (recordRef.current) updateOnlineProgress(recordRef.current.id, idxRef.current);
    setRecord(null);
    setChapter(null);
    setShowCatalog(false);
    setError(null);
    cacheRef.current.clear();
  }, []);

  const prefetch = useCallback((rec: OnlineBookRecord, idx: number) => {
    if (idx < 0 || idx >= rec.chapters.length) return;
    const ckey = `${rec.id}#${idx}`;
    if (cacheRef.current.has(ckey)) return;
    const ref = rec.chapters[idx]!;
    novelChapter(rec.key, rec.bookId, ref, 45000)
      .then((c) => {
        if (c && c.content && c.content.trim()) {
          cacheRef.current.set(ckey, {
            title: c.title || ref.title || '',
            content: c.content.trim(),
          });
          // 缓存增长限制
          if (cacheRef.current.size > 12) {
            const first = cacheRef.current.keys().next().value;
            if (first && first !== ckey) cacheRef.current.delete(first);
          }
        }
      })
      .catch(() => {});
  }, []);

  const loadChapter = useCallback(
    async (rec: OnlineBookRecord, idx: number) => {
      if (idx < 0 || idx >= rec.chapters.length) return;
      const req = ++reqRef.current;
      const ckey = `${rec.id}#${idx}`;
      const ref = rec.chapters[idx]!;
      const cached = cacheRef.current.get(ckey);
      if (cached) {
        setChapter(cached);
        setLoading(false);
        setError(null);
        prefetch(rec, idx + 1);
        prefetch(rec, Math.max(0, idx - 1));
        return;
      }
      setLoading(true);
      setError(null);
      setChapter(null);
      try {
        const c = await novelChapter(rec.key, rec.bookId, ref, 45000);
        if (req !== reqRef.current) return;
        if (c && c.content && c.content.trim()) {
          const cc: CachedChapter = { title: c.title || ref.title || '', content: c.content.trim() };
          cacheRef.current.set(ckey, cc);
          setChapter(cc);
          prefetch(rec, idx + 1);
          prefetch(rec, Math.max(0, idx - 1));
        } else {
          setError('本章加载失败，可重试或切换其他章节');
        }
      } catch {
        if (req === reqRef.current) setError('本章加载失败，可重试或切换其他章节');
      } finally {
        if (req === reqRef.current) setLoading(false);
      }
      // todo: prefetch called inside branches; also prefetch next even on slow? keep
    },
    [prefetch],
  );

  // 监听来自搜索详情 / 在线书架的打开事件
  useEffect(() => {
    const openFromSearch = async (ev: Event) => {
      const { item, book } = (ev as CustomEvent<{ item: NovelSearchItem; book?: NovelBook | null }>).detail || {};
      if (!item) return;
      const id = onlineBookId(item.key, item.bookId);
      cacheRef.current.clear();
      setShowCatalog(false);
      setChapter(null);
      setError(null);
      const fromBook = (b: NovelBook | null | undefined): OnlineBookRecord => ({
        id,
        key: item.key,
        sourceName: item.sourceName,
        bookId: item.bookId,
        title: b?.title || item.title,
        author: b?.author || item.author || '',
        description: b?.description || item.description || '',
        chapters: (b?.chapters || []).map((c) => ({ id: c.id, title: c.title, url: c.url, order: c.order })),
        chapterIndex: 0,
        updatedAt: Date.now(),
      });
      if (book && book.chapters && book.chapters.length) {
        const existing = (() => {
          try {
            const raw = localStorage.getItem('niuwa_online_shelf_v1');
            const arr = raw ? (JSON.parse(raw) as OnlineBookRecord[]) : [];
            return arr.find((x) => x.id === id) || null;
          } catch {
            return null;
          }
        })();
        const rec = fromBook(book);
        const resumeIdx = existing && existing.chapterIndex < rec.chapters.length ? existing.chapterIndex : 0;
        rec.chapterIndex = resumeIdx;
        upsertOnlineBook(rec);
        setRecord(rec);
        setChapterIdx(resumeIdx);
        return;
      }
      // 没有目录：先显示加载态，再向书源取详情
      const placeholder: OnlineBookRecord = {
        id,
        key: item.key,
        sourceName: item.sourceName,
        bookId: item.bookId,
        title: item.title,
        author: item.author || '',
        description: item.description || '',
        chapters: [],
        chapterIndex: 0,
        updatedAt: Date.now(),
      };
      setRecord(placeholder);
      setOpening(true);
      setChapterIdx(0);
      try {
        const b = await novelDetail(item.key, item.bookId);
        if (!b || b.error || !b.chapters || !b.chapters.length) {
          setError(b?.error || '获取目录失败，请返回重试');
          setOpening(false);
          return;
        }
        const rec = fromBook(b);
        let existing: OnlineBookRecord | null = null;
        try {
          const raw = localStorage.getItem('niuwa_online_shelf_v1');
          const arr = raw ? (JSON.parse(raw) as OnlineBookRecord[]) : [];
          existing = arr.find((x) => x.id === id) || null;
        } catch {
          existing = null;
        }
        const resumeIdx = existing && existing.chapterIndex < rec.chapters.length ? existing.chapterIndex : 0;
        rec.chapterIndex = resumeIdx;
        upsertOnlineBook(rec);
        setRecord(rec);
        setChapterIdx(resumeIdx);
        setOpening(false);
      } catch {
        setError('获取目录失败，请返回重试');
        setOpening(false);
      }
    };
    const resumeRecord = (ev: Event) => {
      const rec = (ev as CustomEvent<OnlineBookRecord>).detail;
      if (!rec || !rec.chapters?.length) return;
      cacheRef.current.clear();
      setShowCatalog(false);
      setChapter(null);
      setError(null);
      const start = Math.min(Math.max(0, rec.chapterIndex || 0), rec.chapters.length - 1);
      const fresh = { ...rec, chapterIndex: start };
      upsertOnlineBook(fresh);
      setRecord(fresh);
      setChapterIdx(start);
    };
    window.addEventListener('niuwa-open-online', openFromSearch as EventListener);
    window.addEventListener('niuwa-open-online-record', resumeRecord as EventListener);
    return () => {
      window.removeEventListener('niuwa-open-online', openFromSearch as EventListener);
      window.removeEventListener('niuwa-open-online-record', resumeRecord as EventListener);
    };
  }, []);

  // 章节变化时拉取正文并记录进度
  useEffect(() => {
    if (!record || !record.chapters.length || opening) return;
    void loadChapter(record, chapterIdx);
    updateOnlineProgress(record.id, chapterIdx);
    contentRef.current?.scrollTo({ top: 0 });
  }, [record, chapterIdx, opening, loadChapter]);

  const goChapter = (idx: number) => {
    if (!record || !record.chapters.length) return;
    const next = Math.min(Math.max(0, idx), record.chapters.length - 1);
    if (next === chapterIdx) return;
    setChapterIdx(next);
    setShowCatalog(false);
  };

  const changeFont = (delta: number) => {
    setFontSize((prev) => {
      const v = Math.min(30, Math.max(12, prev + delta));
      try {
        localStorage.setItem(FONT_KEY, String(v));
      } catch {
        /* ignore */
      }
      return v;
    });
  };

  if (!record || typeof document === 'undefined') return null;
  const total = record.chapters.length;
  const chapterTitle = chapter?.title || record.chapters[chapterIdx]?.title || '';

  const reader = (
    <div
      className={`fixed inset-0 z-[9999] flex flex-col ${night ? 'bg-neutral-900 text-neutral-100' : 'bg-base-100 text-base-content'}`}
    >
      <div
        className={`flex shrink-0 items-center gap-2 border-b px-3 py-2 ${night ? 'border-neutral-700' : 'border-base-200'}`}
      >
        <button type='button' className='shrink-0 rounded px-2 py-1 text-sm font-medium' onClick={closeReader}>
          ‹ 返回
        </button>
        <div className='min-w-0 flex-1 text-center'>
          <div className='truncate text-sm font-semibold'>{record.title}</div>
          <div className='truncate text-[11px] opacity-60'>{record.sourceName}</div>
        </div>
        <button
          type='button'
          className='shrink-0 rounded px-2 py-1 text-xs'
          onClick={() => setNight((v) => !v)}
          title='夜间模式'
        >
          {night ? '☀' : '☾'}
        </button>
        <button type='button' className='shrink-0 rounded px-2 py-1 text-xs' onClick={() => setShowCatalog(true)}>
          目录
        </button>
      </div>

      <div ref={contentRef} className='flex-1 overflow-y-auto px-5 py-4'>
        {opening && <div className='py-10 text-center text-sm opacity-70'>正在获取目录…</div>}
        {!opening && error && (
          <div className='flex flex-col items-center gap-3 py-10 text-center'>
            <div className={`text-sm ${night ? 'text-red-300' : 'text-error'}`}>{error}</div>
            <div className='flex gap-2'>
              <button
                type='button'
                className='btn btn-outline btn-sm'
                onClick={() => record.chapters.length && void loadChapter(record, chapterIdx)}
              >
                重试本章
              </button>
              <button type='button' className='btn btn-ghost btn-sm' onClick={closeReader}>
                返回
              </button>
            </div>
          </div>
        )}
        {!opening && !error && loading && <div className='py-10 text-center text-sm opacity-70'>正在加载正文…</div>}
        {!opening && !error && !loading && chapter && (
          <div style={{ fontSize: `${fontSize}px`, lineHeight: 1.9 }} className='mx-auto max-w-3xl whitespace-pre-wrap break-words'>
            <h2 className='mb-4 text-[1.25em] font-bold'>{chapterTitle}</h2>
            <div>{chapter.content}</div>
            <div className='mt-10 flex items-center justify-between gap-3 pb-4 text-[14px] opacity-80'>
              <button
                type='button'
                className='rounded border px-3 py-1.5 disabled:opacity-30'
                disabled={chapterIdx <= 0}
                onClick={() => goChapter(chapterIdx - 1)}
              >
                上一章
              </button>
              <span>
                第 {chapterIdx + 1} / {total} 章
              </span>
              <button
                type='button'
                className='rounded border px-3 py-1.5 disabled:opacity-30'
                disabled={chapterIdx >= total - 1}
                onClick={() => goChapter(chapterIdx + 1)}
              >
                下一章
              </button>
            </div>
          </div>
        )}
      </div>

      <div
        className={`flex shrink-0 items-center justify-between gap-2 border-t px-3 py-2 text-xs ${night ? 'border-neutral-700' : 'border-base-200'}`}
      >
        <div className='flex items-center gap-2'>
          <button type='button' className='rounded border px-2 py-1' onClick={() => changeFont(-1)}>
            A-
          </button>
          <span className='opacity-60'>{fontSize}</span>
          <button type='button' className='rounded border px-2 py-1' onClick={() => changeFont(1)}>
            A+
          </button>
        </div>
        <div className='flex items-center gap-2'>
          <button
            type='button'
            className='rounded border px-3 py-1 disabled:opacity-30'
            disabled={chapterIdx <= 0}
            onClick={() => goChapter(chapterIdx - 1)}
          >
            上一章
          </button>
          <button
            type='button'
            className='rounded border px-3 py-1 disabled:opacity-30'
            disabled={chapterIdx >= total - 1}
            onClick={() => goChapter(chapterIdx + 1)}
          >
            下一章
          </button>
        </div>
      </div>

      {showCatalog && (
        <div className='absolute inset-0 z-10 flex flex-col justify-end bg-black/40' onClick={() => setShowCatalog(false)}>
          <div
            className={`flex max-h-[72%] flex-col rounded-t-2xl ${night ? 'bg-neutral-900' : 'bg-base-100'}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className={`flex items-center justify-between border-b px-4 py-3 ${night ? 'border-neutral-700' : 'border-base-200'}`}
            >
              <span className='text-sm font-semibold'>目录（共 {total} 章）</span>
              <button type='button' className='px-2 py-1 text-sm' onClick={() => setShowCatalog(false)}>
                关闭
              </button>
            </div>
            <div className='flex-1 overflow-y-auto px-2 py-1'>
              {record.chapters.map((c, i) => (
                <button
                  key={i}
                  type='button'
                  className={`block w-full truncate rounded px-2 py-2 text-left text-sm ${
                    i === chapterIdx ? 'text-primary font-semibold' : ''
                  } ${night ? 'hover:bg-neutral-800' : 'hover:bg-base-200'}`}
                  onClick={() => goChapter(i)}
                >
                  {i + 1}. {c.title || `第${i + 1}章`}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );

  return createPortal(reader, document.body);
};

export default OnlineReaderHost;
