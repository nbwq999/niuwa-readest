'use client';

import React, { useEffect, useRef, useState } from 'react';
import Dialog from '@/components/Dialog';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { Book } from '@/types/book';
import { CFI, EXTS, MIMETYPES } from '@/libs/document';
import { getLocalBookFilename } from '@/utils/book';
import { makeSafeFilename } from '@/utils/misc';
import { getOnlineBook, onlineBookId } from '@/utils/onlineLibrary';
import { novelChapter } from '@/utils/novelBridge';
import { isOnlineNovelBook, parseOnlineNovelUrl } from '@/services/niuwa/onlineBookUrl';
import type { AppService } from '@/types/system';

interface ShareBookDialogProps {
  isOpen: boolean;
  book: Book | null;
  // 从阅读器顶栏发起分享时带当前阅读位置；在线阅读会分享当前章节正文。
  cfi?: string | null;
  onClose: () => void;
}

const shareOnlineNovel = async (appService: AppService, book: Book, cfi?: string | null) => {
  const ref = parseOnlineNovelUrl(book.url || '');
  const sourceName = book.metadata?.onlineNovel?.sourceName || ref.sourceName || '网络书源';
  let text = `${book.title}\n作者：${book.author || '佚名'}\n来源：${sourceName}\n`;
  if (cfi) {
    try {
      const record = getOnlineBook(onlineBookId(ref.key, ref.bookId));
      const parts = CFI.parse(cfi);
      const index = Number(CFI.fake.toIndex((parts.parent ?? parts).shift())) || 0;
      const chapter = record?.chapters?.[Math.max(0, index)];
      if (record && chapter) {
        const loaded = await novelChapter(record.key, record.bookId, chapter, 30000);
        if (loaded?.content?.trim()) {
          text += `\n${loaded.title || chapter.title || `第${index + 1}章`}\n\n${loaded.content.trim()}\n`;
        }
      }
    } catch (err) {
      console.warn('Failed to load chapter for sharing:', err);
    }
  }
  const filename = `${makeSafeFilename(book.title || '牛蛙小说')}.txt`;
  await appService.saveFile(filename, text, { share: true, mimeType: 'text/plain' });
};

const shareLocalBook = async (appService: AppService, book: Book) => {
  const managedPath = getLocalBookFilename(book);
  let path: string;
  let base: 'Books' | 'None';
  if (await appService.exists(managedPath, 'Books')) {
    path = managedPath;
    base = 'Books';
  } else if (book.filePath && (await appService.exists(book.filePath, 'None'))) {
    path = book.filePath;
    base = 'None';
  } else {
    throw new Error('书文件不在本地，请先下载到本机');
  }
  const ext = EXTS[book.format] ?? 'bin';
  const mimeType = MIMETYPES[book.format]?.[0] ?? 'application/octet-stream';
  const filename = `${makeSafeFilename(book.sourceTitle || book.title || book.hash)}.${ext}`;
  const absoluteFilePath = await appService.resolveFilePath(path, base);
  await appService.saveFile(filename, null, {
    share: true,
    mimeType,
    filePath: absoluteFilePath,
  });
};

/**
 * 牛蛙小说（去登录版）：点击「分享书籍」直接调用系统分享面板。
 * 本地书分享原文件；在线阅读书分享当前章节 TXT，不依赖 Readest 云端账号。
 */
const ShareBookDialog: React.FC<ShareBookDialogProps> = ({ isOpen, book, cfi, onClose }) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const [error, setError] = useState<string | null>(null);
  const startedRef = useRef<string>('');

  useEffect(() => {
    if (!isOpen || !book || !appService) return;
    const key = `${book.hash}|${cfi || ''}`;
    if (startedRef.current === key) return;
    startedRef.current = key;
    setError(null);
    (async () => {
      try {
        if (isOnlineNovelBook(book)) {
          await shareOnlineNovel(appService, book, cfi);
        } else {
          await shareLocalBook(appService, book);
        }
        onClose();
      } catch (err) {
        console.warn('Failed to share book:', err);
        setError(err instanceof Error ? err.message : _('Failed to share book'));
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, book?.hash, cfi, appService]);

  useEffect(() => {
    if (!isOpen) startedRef.current = '';
  }, [isOpen]);

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={_('Share Book')}
      boxClassName='sm:w-[420px]! sm:max-w-[420px]! sm:h-auto!'
    >
      <div className='flex flex-col gap-3 px-2 pb-6 pt-2 text-sm'>
        {error ? (
          <>
            <div className='text-error'>{error}</div>
            <button type='button' className='btn btn-primary btn-sm self-end' onClick={onClose}>
              知道了
            </button>
          </>
        ) : (
          <div className='text-base-content/70 flex items-center gap-2'>
            <span className='loading loading-spinner loading-sm' />
            <span>正在准备分享…</span>
          </div>
        )}
      </div>
    </Dialog>
  );
};

export default ShareBookDialog;
