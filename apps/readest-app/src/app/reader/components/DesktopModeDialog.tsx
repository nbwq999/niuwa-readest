'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { MdCheckCircle, MdErrorOutline, MdPhoneAndroid } from 'react-icons/md';
import ModalPortal from '@/components/ModalPortal';
import { eventDispatcher } from '@/utils/event';
import type { DesktopOverlayFont } from '@/services/niuwa/desktopOverlay';
import {
  getDesktopOverlayBridge,
  prepareDesktopChapterStream,
  startDesktopChapterStream,
} from '@/services/niuwa/desktopOverlay';

interface DesktopModeDialogProps {
  open: boolean;
  title: string;
  content: string;
  chapters?: string[];
  streaming?: boolean;
  onlineKey?: string;
  onlineBookId?: string;
  onlineStartIndex?: number;
  font?: DesktopOverlayFont;
  onClose: () => void;
  onStarted?: () => void;
}

const DesktopModeDialog: React.FC<DesktopModeDialogProps> = ({
  open,
  title,
  content,
  chapters,
  streaming,
  onlineKey,
  onlineBookId,
  onlineStartIndex,
  font,
  onClose,
  onStarted,
}) => {
  const [overlayOk, setOverlayOk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const refreshPermissions = useCallback(() => {
    const bridge = getDesktopOverlayBridge();
    if (!bridge) {
      setOverlayOk(false);
      return;
    }
    try {
      setOverlayOk(!!bridge.hasOverlayPermission());
    } catch (err) {
      setError(err instanceof Error ? err.message : '检测权限失败');
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setStarting(false);
    refreshPermissions();
    const onFocus = () => refreshPermissions();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [open, refreshPermissions]);

  if (!open) return null;

  const handleStart = () => {
    if (starting) return;
    const bridge = getDesktopOverlayBridge();
    if (!bridge) {
      setError('当前环境不支持桌面模式，请使用牛蛙小说 Android 客户端');
      return;
    }
    refreshPermissions();
    if (!bridge.hasOverlayPermission()) {
      setError('请先授权「显示在其他应用上层」悬浮窗权限');
      return;
    }
    const chapterList = (chapters || []).filter((item) => item && item.trim());
    if (!content.trim() && chapterList.length === 0) {
      setError('当前页面没有可显示的正文，请等待章节加载完成后重试');
      return;
    }
    setStarting(true);
    setError(null);
    try {
      prepareDesktopChapterStream();
      const result = bridge.start(
        JSON.stringify({
          title,
          content,
          chapters: chapterList,
          streaming: !!streaming,
          onlineKey: onlineKey || '',
          onlineBookId: onlineBookId || '',
          onlineStartIndex: onlineStartIndex ?? 0,
          font,
        }),
      );
      if (result === 'ok') {
        startDesktopChapterStream(bridge);
        eventDispatcher.dispatch('toast', {
          type: 'success',
          message: '桌面模式已开启，拖动悬浮窗到合适位置后点击「固定位置」',
          timeout: 3000,
        });
        onStarted?.();
        onClose();
      } else if (result === 'no_overlay_permission') {
        setError('还没有悬浮窗权限，请点击上方「去授权」开启后重试');
        setOverlayOk(false);
      } else if (result === 'empty_content') {
        setError('当前页面没有可显示的正文，请等待章节加载完成后重试');
      } else {
        setError(`启动桌面模式失败：${result}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '启动桌面模式失败');
    } finally {
      setStarting(false);
    }
  };

  return (
    <ModalPortal>
      <div
        className='fixed inset-0 z-120 flex items-center justify-center bg-black/50 px-4'
        onClick={onClose}
      >
        <div
          className='bg-base-100 text-base-content w-full max-w-[420px] rounded-2xl p-4 shadow-2xl'
          onClick={(event) => event.stopPropagation()}
        >
          <div className='flex items-center gap-2'>
            <MdPhoneAndroid className='text-primary h-5 w-5' />
            <span className='text-base font-bold'>桌面模式</span>
          </div>
          <p className='text-base-content/65 mt-2 text-xs leading-relaxed'>
            把整本小说以悬浮窗显示在桌面或其他应用上方，可拖动调整位置。固定前点击「设置」可调整字号、行距、字色、字体透明度和粗细，字体跟随阅读器当前字体；未固定时长按拖动右下角可调整正文显示区域大小（边框与按钮尺寸不变，文字自动换行）。固定前后正文显示区域大小保持一致。固定后只保留正文和锁定按钮，手指上下滑动可连续阅读全书。固定后双指在悬浮窗上
            长按 1 秒隐藏，隐藏后完全透明且不拦截触摸，可从通知栏点「恢复悬浮窗」恢复。
          </p>

          <div className='mt-3 flex flex-col gap-2'>
            <div className='border-base-200 flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5'>
              <div className='min-w-0'>
                <div className='text-sm font-semibold'>悬浮窗权限</div>
                <div className='text-base-content/55 mt-0.5 text-[11px]'>
                  允许在其他应用上层显示悬浮窗
                </div>
              </div>
              {overlayOk ? (
                <span className='text-success flex shrink-0 items-center gap-1 text-xs font-semibold'>
                  <MdCheckCircle className='h-4 w-4' /> 已授权
                </span>
              ) : (
                <button
                  type='button'
                  className='btn btn-primary btn-xs shrink-0'
                  onClick={() => getDesktopOverlayBridge()?.openOverlaySettings()}
                >
                  去授权
                </button>
              )}
            </div>
          </div>

          {error && (
            <div className='text-error mt-2 flex items-start gap-1 text-xs'>
              <MdErrorOutline className='mt-0.5 h-4 w-4 shrink-0' />
              <span>{error}</span>
            </div>
          )}

          <div className='text-base-content/45 mt-2 text-[10px]'>
            尚未授权？开启悬浮窗权限后返回本页，状态会自动更新；也可以点击
            <button
              type='button'
              className='text-primary mx-1 underline'
              onClick={refreshPermissions}
            >
              重新检测
            </button>
          </div>

          <div className='mt-4 flex justify-end gap-2'>
            <button type='button' className='btn btn-ghost btn-sm' onClick={onClose}>
              取消
            </button>
            <button
              type='button'
              className='btn btn-primary btn-sm'
              disabled={
                !overlayOk || starting || (!content.trim() && !(chapters && chapters.length > 0))
              }
              onClick={handleStart}
            >
              {starting ? '正在开启…' : '开始桌面模式'}
            </button>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
};

export default DesktopModeDialog;
