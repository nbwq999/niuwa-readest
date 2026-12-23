'use client';

import React from 'react';
import clsx from 'clsx';
import { MdClose, MdDeleteOutline, MdDownload, MdPause, MdPlayArrow } from 'react-icons/md';
import ModalPortal from '@/components/ModalPortal';
import {
  cancelNovelDownload,
  clearFinishedNovelDownloads,
  deleteNovelDownloadRecord,
  pauseNovelDownload,
  resumeNovelDownload,
  useNovelDownloads,
  type NovelDownloadRecord,
  type NovelDownloadStatus,
} from '@/services/niuwa/novelDownloadManager';

interface NovelDownloadPanelProps {
  open: boolean;
  onClose: () => void;
}

const ACTIVE_STATUSES: NovelDownloadStatus[] = ['queued', 'downloading', 'paused', 'importing'];

const statusText = (status: NovelDownloadStatus): string => {
  switch (status) {
    case 'queued':
      return '排队中';
    case 'downloading':
      return '下载中';
    case 'paused':
      return '已暂停';
    case 'importing':
      return '正在加入书库';
    case 'completed':
      return '已完成';
    case 'failed':
      return '下载失败';
    case 'cancelled':
      return '已取消';
  }
};

const statusColor = (status: NovelDownloadStatus): string => {
  switch (status) {
    case 'downloading':
    case 'importing':
      return 'text-primary';
    case 'paused':
    case 'queued':
      return 'text-warning';
    case 'completed':
      return 'text-success';
    case 'failed':
      return 'text-error';
    default:
      return 'text-base-content/50';
  }
};

const formatTime = (timestamp: number): string => {
  try {
    return new Date(timestamp).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
};

const progressPercent = (record: NovelDownloadRecord): number => {
  if (record.status === 'importing' || record.status === 'completed') return 100;
  if (!record.total || record.total <= 0) return 0;
  return Math.min(100, Math.round((record.done / record.total) * 100));
};

const ActiveDownloadCard: React.FC<{ record: NovelDownloadRecord }> = ({ record }) => {
  const percent = progressPercent(record);
  const busy = record.status === 'downloading' || record.status === 'importing';
  return (
    <div className='border-base-200 bg-base-100 rounded-xl border p-3'>
      <div className='flex items-start justify-between gap-2'>
        <div className='min-w-0 flex-1'>
          <div className='text-base-content truncate text-sm font-bold'>{record.title}</div>
          <div className='text-base-content/55 mt-0.5 truncate text-[11px]'>
            {[record.author || '未知作者', record.sourceName].filter(Boolean).join(' · ')}
          </div>
        </div>
        <span className={clsx('shrink-0 text-xs font-semibold', statusColor(record.status))}>
          {statusText(record.status)}
        </span>
      </div>

      <div className='mt-2.5 flex items-center gap-2'>
        <progress
          className='progress progress-success h-1.5 flex-1'
          value={
            busy || record.status === 'paused'
              ? record.total > 0
                ? record.done
                : undefined
              : record.done
          }
          max={record.total > 0 ? record.total : undefined}
        />
        <span className='text-base-content/60 w-16 shrink-0 text-right text-[11px] tabular-nums'>
          {record.status === 'importing'
            ? '100%'
            : record.total > 0
              ? `${record.done}/${record.total} 章`
              : '获取目录…'}
        </span>
      </div>

      {(record.status === 'downloading' ||
        record.status === 'paused' ||
        record.status === 'queued') && (
        <div className='mt-2.5 flex justify-end gap-2'>
          {record.status === 'paused' ? (
            <button
              type='button'
              className='btn btn-outline btn-xs gap-1'
              onClick={() => resumeNovelDownload(record.id)}
            >
              <MdPlayArrow className='h-3.5 w-3.5' /> 继续
            </button>
          ) : record.status === 'downloading' ? (
            <button
              type='button'
              className='btn btn-outline btn-xs gap-1'
              onClick={() => pauseNovelDownload(record.id)}
            >
              <MdPause className='h-3.5 w-3.5' /> 暂停
            </button>
          ) : null}
          <button
            type='button'
            className='btn btn-outline btn-error btn-xs gap-1'
            onClick={() => cancelNovelDownload(record.id)}
          >
            取消下载
          </button>
        </div>
      )}
    </div>
  );
};

const NovelDownloadPanel: React.FC<NovelDownloadPanelProps> = ({ open, onClose }) => {
  const records = useNovelDownloads();
  if (!open) return null;

  const activeRecords = records.filter((record) => ACTIVE_STATUSES.includes(record.status));
  const historyRecords = records.filter((record) => !ACTIVE_STATUSES.includes(record.status));

  return (
    <ModalPortal>
      <div
        className='fixed inset-0 flex items-end justify-center sm:items-center'
        onClick={onClose}
      >
        <div
          className='bg-base-100 text-base-content flex max-h-[78vh] w-full flex-col overflow-hidden rounded-t-2xl shadow-2xl sm:max-w-[480px] sm:rounded-2xl'
          onClick={(event) => event.stopPropagation()}
        >
          <div className='border-base-200 flex shrink-0 items-center justify-between border-b px-4 py-3'>
            <div className='flex items-center gap-2'>
              <MdDownload className='text-primary h-5 w-5' />
              <span className='text-base font-bold'>小说下载</span>
              {activeRecords.length > 0 && (
                <span className='bg-primary/10 text-primary rounded-full px-2 py-0.5 text-[10px] font-semibold'>
                  {activeRecords.length} 个进行中
                </span>
              )}
            </div>
            <button
              type='button'
              aria-label='关闭下载面板'
              onClick={onClose}
              className='text-base-content/60 hover:text-base-content flex h-8 w-8 items-center justify-center rounded-full'
            >
              <MdClose className='h-5 w-5' />
            </button>
          </div>

          <div className='min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-3'>
            {records.length === 0 && (
              <div className='text-base-content/50 flex flex-col items-center gap-2 py-10 text-center text-xs'>
                <MdDownload className='h-8 w-8 opacity-40' />
                暂无小说下载记录
                <span className='text-[11px]'>在书架长按选择「在线阅读」中的小说即可开始下载</span>
              </div>
            )}

            {activeRecords.length > 0 && (
              <section>
                <div className='text-base-content/50 pb-2 text-[11px] font-semibold tracking-wide'>
                  正在下载 · {activeRecords.length}
                </div>
                <div className='flex flex-col gap-2'>
                  {activeRecords.map((record) => (
                    <ActiveDownloadCard key={record.id} record={record} />
                  ))}
                </div>
              </section>
            )}

            {historyRecords.length > 0 && (
              <section className={clsx(activeRecords.length > 0 && 'mt-5')}>
                <div className='flex items-center justify-between pb-2'>
                  <span className='text-base-content/50 text-[11px] font-semibold tracking-wide'>
                    下载记录 · {historyRecords.length}
                  </span>
                  <button
                    type='button'
                    className='text-base-content/50 hover:text-error text-[11px]'
                    onClick={() => clearFinishedNovelDownloads()}
                  >
                    清空记录
                  </button>
                </div>
                <div className='flex flex-col gap-2'>
                  {historyRecords.map((record) => (
                    <div
                      key={record.id}
                      className='border-base-200 bg-base-100 flex items-center gap-3 rounded-xl border p-2.5'
                    >
                      <div className='min-w-0 flex-1'>
                        <div className='flex items-center gap-2'>
                          <span className='text-base-content truncate text-sm font-semibold'>
                            {record.title}
                          </span>
                          <span
                            className={clsx(
                              'shrink-0 text-[10px] font-semibold',
                              statusColor(record.status),
                            )}
                          >
                            {statusText(record.status)}
                          </span>
                        </div>
                        <div className='text-base-content/50 mt-0.5 truncate text-[10px]'>
                          {[
                            record.author || '未知作者',
                            record.sourceName,
                            record.total > 0
                              ? record.status === 'completed'
                                ? `共 ${record.total} 章`
                                : `${record.done}/${record.total} 章`
                              : '',
                            formatTime(record.updatedAt),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                        {record.status === 'failed' && record.error && (
                          <div className='text-error mt-0.5 truncate text-[10px]'>
                            {record.error}
                          </div>
                        )}
                        {record.status === 'cancelled' && record.error && (
                          <div className='text-base-content/45 mt-0.5 truncate text-[10px]'>
                            {record.error}
                          </div>
                        )}
                      </div>
                      <button
                        type='button'
                        aria-label={`删除《${record.title}》的下载记录`}
                        title='删除记录'
                        className='text-base-content/45 hover:text-error flex h-8 w-8 shrink-0 items-center justify-center rounded-full'
                        onClick={() => deleteNovelDownloadRecord(record.id)}
                      >
                        <MdDeleteOutline className='h-4 w-4' />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
      </div>
    </ModalPortal>
  );
};

export default NovelDownloadPanel;
