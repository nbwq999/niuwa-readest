'use client';

import React, { useEffect, useState } from 'react';
import clsx from 'clsx';
import {
  MdAdd,
  MdArrowBack,
  MdClose,
  MdDeleteOutline,
  MdDownload,
  MdFolderOpen,
  MdPause,
  MdPlayArrow,
  MdRemove,
  MdSettings,
} from 'react-icons/md';
import ModalPortal from '@/components/ModalPortal';
import { useEnv } from '@/context/EnvContext';
import { requestStoragePermission } from '@/utils/permission';
import { NOVEL_DOWNLOAD_FORMATS } from '@/services/niuwa/onlineNovelLibrary';
import {
  cancelNovelDownload,
  clearFinishedNovelDownloads,
  deleteNovelDownloadRecord,
  pauseNovelDownload,
  resumeNovelDownload,
  updateNovelDownloadSettings,
  useNovelDownloadSettings,
  useNovelDownloads,
  type NovelDownloadRecord,
  type NovelDownloadStatus,
} from '@/services/niuwa/novelDownloadManager';

interface NovelDownloadPanelProps {
  open: boolean;
  onClose: () => void;
}

const ACTIVE_STATUSES: NovelDownloadStatus[] = ['queued', 'downloading', 'paused', 'importing'];
const SPEED_PRESETS = [100, 300, 500, 1024];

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

const ActiveDownloadCard: React.FC<{ record: NovelDownloadRecord }> = ({ record }) => {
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
  const settings = useNovelDownloadSettings();
  const { appService } = useEnv();
  const [showSettings, setShowSettings] = useState(false);
  const [selectingDir, setSelectingDir] = useState(false);
  const [pathError, setPathError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setShowSettings(false);
      setPathError(null);
      setSelectingDir(false);
    }
  }, [open]);

  if (!open) return null;

  const activeRecords = records.filter((record) => ACTIVE_STATUSES.includes(record.status));
  const historyRecords = records.filter((record) => !ACTIVE_STATUSES.includes(record.status));

  const changeConcurrency = (delta: number) => {
    updateNovelDownloadSettings({ concurrency: settings.concurrency + delta });
  };

  const handlePickDirectory = async () => {
    if (!appService) {
      setPathError('当前环境不支持选择目录');
      return;
    }
    setPathError(null);
    setSelectingDir(true);
    try {
      if (appService.isAndroidApp && !(await requestStoragePermission())) {
        setPathError('需要允许访问存储才能选择保存目录');
        return;
      }
      const picked = await appService.selectDirectory('write');
      if (picked) {
        updateNovelDownloadSettings({ savePath: picked });
      }
    } catch (err) {
      setPathError(`选择目录失败：${err instanceof Error ? err.message : '未知错误'}`);
    } finally {
      setSelectingDir(false);
    }
  };

  const handleSpeedInput = (value: string) => {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) {
      updateNovelDownloadSettings({ speedLimitKBps: parsed });
    }
  };

  return (
    <ModalPortal>
      <div
        className='fixed inset-0 flex items-end justify-center sm:items-center'
        onClick={onClose}
      >
        <div
          className='bg-base-100 text-base-content flex max-h-[82vh] w-full flex-col overflow-hidden rounded-t-2xl shadow-2xl sm:max-w-[480px] sm:rounded-2xl'
          onClick={(event) => event.stopPropagation()}
        >
          <div className='border-base-200 flex shrink-0 items-center justify-between border-b px-4 py-3'>
            <div className='flex items-center gap-2'>
              {showSettings ? (
                <button
                  type='button'
                  aria-label='返回下载列表'
                  onClick={() => setShowSettings(false)}
                  className='text-base-content/65 hover:text-base-content flex h-7 w-7 items-center justify-center rounded-full'
                >
                  <MdArrowBack className='h-5 w-5' />
                </button>
              ) : (
                <MdDownload className='text-primary h-5 w-5' />
              )}
              <span className='text-base font-bold'>{showSettings ? '下载设置' : '小说下载'}</span>
              {!showSettings && activeRecords.length > 0 && (
                <span className='bg-primary/10 text-primary rounded-full px-2 py-0.5 text-[10px] font-semibold'>
                  {activeRecords.length} 个进行中
                </span>
              )}
            </div>
            <div className='flex items-center gap-1'>
              {!showSettings && (
                <button
                  type='button'
                  aria-label='下载设置'
                  title='下载设置'
                  onClick={() => setShowSettings(true)}
                  className='text-base-content/60 hover:text-base-content flex h-8 w-8 items-center justify-center rounded-full'
                >
                  <MdSettings className='h-5 w-5' />
                </button>
              )}
              <button
                type='button'
                aria-label='关闭下载面板'
                onClick={onClose}
                className='text-base-content/60 hover:text-base-content flex h-8 w-8 items-center justify-center rounded-full'
              >
                <MdClose className='h-5 w-5' />
              </button>
            </div>
          </div>

          <div className='min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-3'>
            {showSettings && (
              <div className='flex flex-col gap-3'>
                <section className='border-base-200 bg-base-100 rounded-xl border p-3'>
                  <div className='flex items-center justify-between gap-3'>
                    <div className='min-w-0'>
                      <div className='text-sm font-bold'>同时下载数量</div>
                      <div className='text-base-content/55 mt-0.5 text-[11px]'>
                        同时下载的小说本数，超出数量的任务自动排队（1–5 本）
                      </div>
                    </div>
                    <div className='flex shrink-0 items-center gap-1.5'>
                      <button
                        type='button'
                        aria-label='减少同时下载数量'
                        disabled={settings.concurrency <= 1}
                        onClick={() => changeConcurrency(-1)}
                        className='border-base-300 text-base-content/75 flex h-8 w-8 items-center justify-center rounded-lg border disabled:opacity-35'
                      >
                        <MdRemove className='h-4 w-4' />
                      </button>
                      <span className='text-base w-11 text-center text-sm font-bold tabular-nums'>
                        {settings.concurrency} 本
                      </span>
                      <button
                        type='button'
                        aria-label='增加同时下载数量'
                        disabled={settings.concurrency >= 5}
                        onClick={() => changeConcurrency(1)}
                        className='border-base-300 text-base-content/75 flex h-8 w-8 items-center justify-center rounded-lg border disabled:opacity-35'
                      >
                        <MdAdd className='h-4 w-4' />
                      </button>
                    </div>
                  </div>
                </section>

                <section className='border-base-200 bg-base-100 rounded-xl border p-3'>
                  <div className='text-sm font-bold'>下载格式</div>
                  <div className='text-base-content/55 mt-0.5 text-[11px] leading-relaxed'>
                    EPUB 会把章节里的插图一起打包进书里，离线也能看图；TXT 只保留文字和图片地址。
                  </div>
                  <div className='mt-2 grid grid-cols-3 gap-2'>
                    {NOVEL_DOWNLOAD_FORMATS.map((item) => (
                      <button
                        key={item.value}
                        type='button'
                        title={item.hint}
                        onClick={() => updateNovelDownloadSettings({ format: item.value })}
                        className={clsx(
                          'btn btn-sm',
                          settings.format === item.value ? 'btn-primary' : 'btn-outline',
                        )}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                  <div className='text-base-content/45 mt-2 text-[10px] leading-relaxed'>
                    {NOVEL_DOWNLOAD_FORMATS.find((item) => item.value === settings.format)?.hint}
                  </div>
                </section>

                <section className='border-base-200 bg-base-100 rounded-xl border p-3'>
                  <div className='text-sm font-bold'>下载小说保存路径</div>
                  <div className='text-base-content/55 mt-0.5 text-[11px] leading-relaxed'>
                    下载完成后会在所选目录额外保存一份与所选格式一致的文件，同时保留书架书籍，方便导出和备份。
                  </div>
                  <div
                    className='bg-base-200/70 text-base-content/80 mt-2 break-all rounded-lg px-2.5 py-2 text-[11px] leading-relaxed'
                    title={settings.savePath || undefined}
                  >
                    {settings.savePath || '默认：仅保存到应用书库目录'}
                  </div>
                  <div className='mt-2 flex flex-wrap gap-2'>
                    <button
                      type='button'
                      className='btn btn-outline btn-xs gap-1'
                      disabled={selectingDir}
                      onClick={() => void handlePickDirectory()}
                    >
                      <MdFolderOpen className='h-3.5 w-3.5' />
                      {selectingDir ? '正在选择…' : settings.savePath ? '更改目录' : '选择目录'}
                    </button>
                    {settings.savePath && (
                      <button
                        type='button'
                        className='btn btn-ghost btn-xs'
                        onClick={() => {
                          setPathError(null);
                          updateNovelDownloadSettings({ savePath: '' });
                        }}
                      >
                        恢复默认
                      </button>
                    )}
                  </div>
                  {pathError && <div className='text-error mt-1.5 text-[11px]'>{pathError}</div>}
                </section>

                <section className='border-base-200 bg-base-100 rounded-xl border p-3'>
                  <div className='flex items-center justify-between gap-3'>
                    <div className='min-w-0'>
                      <div className='text-sm font-bold'>启用下载限速</div>
                      <div className='text-base-content/55 mt-0.5 text-[11px]'>
                        限制所有下载任务的总速度，避免占满网络
                      </div>
                    </div>
                    <input
                      type='checkbox'
                      aria-label='启用下载限速'
                      className='toggle toggle-primary toggle-sm shrink-0'
                      checked={settings.speedLimitEnabled}
                      onChange={(event) =>
                        updateNovelDownloadSettings({ speedLimitEnabled: event.target.checked })
                      }
                    />
                  </div>
                  <div className='mt-3'>
                    <div
                      className={clsx(
                        'flex items-center gap-2',
                        !settings.speedLimitEnabled && 'pointer-events-none opacity-50',
                      )}
                    >
                      <span className='text-base-content/70 text-xs'>限速值</span>
                      <input
                        type='number'
                        min={1}
                        max={100000}
                        inputMode='numeric'
                        aria-label='限速值 KB/s'
                        value={settings.speedLimitKBps}
                        onChange={(event) => handleSpeedInput(event.target.value)}
                        className='input input-bordered input-sm w-24 text-center text-sm'
                      />
                      <span className='text-base-content/60 text-xs'>KB/s</span>
                    </div>
                    <div className='mt-2 flex flex-wrap gap-1.5'>
                      {SPEED_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type='button'
                          className={clsx(
                            'btn btn-xs',
                            settings.speedLimitKBps === preset ? 'btn-primary' : 'btn-outline',
                          )}
                          onClick={() =>
                            updateNovelDownloadSettings({
                              speedLimitEnabled: true,
                              speedLimitKBps: preset,
                            })
                          }
                        >
                          {preset >= 1024 ? '1 MB/s' : `${preset} KB/s`}
                        </button>
                      ))}
                    </div>
                    <div className='text-base-content/45 mt-2 text-[10px] leading-relaxed'>
                      按章节正文大小控制全局总速度，多本书同时下载共用该限速额度。
                    </div>
                  </div>
                </section>

                <div className='text-base-content/45 text-center text-[10px]'>
                  设置修改后立即生效
                </div>
                <button
                  type='button'
                  className='btn btn-primary btn-sm w-full'
                  onClick={() => setShowSettings(false)}
                >
                  完成
                </button>
              </div>
            )}

            {!showSettings && records.length === 0 && (
              <div className='text-base-content/50 flex flex-col items-center gap-2 py-10 text-center text-xs'>
                <MdDownload className='h-8 w-8 opacity-40' />
                暂无小说下载记录
                <span className='text-[11px]'>在书架长按选择「在线阅读」中的小说即可开始下载</span>
              </div>
            )}

            {!showSettings && activeRecords.length > 0 && (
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

            {!showSettings && historyRecords.length > 0 && (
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
                        {record.savedPath && (
                          <div
                            className='text-base-content/45 mt-0.5 truncate text-[10px]'
                            title={record.savedPath}
                          >
                            保存至：{record.savedPath}
                          </div>
                        )}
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
