'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { loadOnlineShelf, removeOnlineBook, ONLINE_SHELF_EVENT, type OnlineBookRecord } from '@/utils/onlineLibrary';
import type { NovelBook, NovelSearchItem } from '@/utils/novelBridge';

export const openOnlineReader = (item: NovelSearchItem, book?: NovelBook | null): void => {
  window.dispatchEvent(new CustomEvent('niuwa-open-online', { detail: { item, book } }));
};

export const resumeOnlineBook = (record: OnlineBookRecord): void => {
  window.dispatchEvent(new CustomEvent('niuwa-open-online-record', { detail: record }));
};

/** 牛蛙小说：书库里的「在线书架」，保存在线阅读过的书和进度，点击直接续读。 */
const OnlineShelf: React.FC = () => {
  const [books, setBooks] = useState<OnlineBookRecord[]>([]);

  const refresh = useCallback(() => {
    setBooks(loadOnlineShelf());
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener(ONLINE_SHELF_EVENT, refresh);
    return () => window.removeEventListener(ONLINE_SHELF_EVENT, refresh);
  }, [refresh]);

  if (!books.length) return null;

  return (
    <div className='border-base-200 bg-base-100 mx-2 mb-2 shrink-0 rounded-xl border px-3 py-2'>
      <div className='text-base-content/70 flex items-center justify-between pb-1 text-xs font-semibold'>
        <span>在线书架（{books.length} 本，自动保存进度）</span>
      </div>
      <div className='max-h-[28vh] overflow-y-auto'>
        {books.map((b) => {
          const total = b.chapters.length;
          const cur = Math.min(b.chapterIndex + 1, Math.max(1, total));
          const pct = total > 0 ? Math.round((cur / total) * 100) : 0;
          return (
            <div key={b.id} className='hover:bg-base-200 flex w-full items-center gap-2 rounded-lg px-2 py-2'>
              <button type='button' className='flex min-w-0 flex-1 flex-col text-left' onClick={() => resumeOnlineBook(b)}>
                <span className='text-base-content truncate text-sm font-semibold'>{b.title}</span>
                <span className='text-base-content/60 truncate text-xs'>
                  {b.author || '佚名'} · {b.sourceName} · 读到第 {cur}/{total || '?'} 章（{pct}%）
                </span>
              </button>
              <button
                type='button'
                className='text-primary shrink-0 rounded px-2 py-1 text-xs'
                onClick={() => resumeOnlineBook(b)}
              >
                继续阅读 ›
              </button>
              <button
                type='button'
                className='text-base-content/40 hover:text-error shrink-0 rounded px-1 py-1 text-xs'
                onClick={() => {
                  if (typeof window !== 'undefined' && window.confirm(`从在线书架移除《${b.title}》？`)) {
                    removeOnlineBook(b.id);
                    refresh();
                  }
                }}
              >
                移除
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default OnlineShelf;
