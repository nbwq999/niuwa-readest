'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { MdCheckCircle, MdErrorOutline, MdPhoneAndroid } from 'react-icons/md';
import ModalPortal from '@/components/ModalPortal';
import { eventDispatcher } from '@/utils/event';
import { getDesktopOverlayBridge } from '@/services/niuwa/desktopOverlay';

interface DesktopModeDialogProps {
  open: boolean;
  title: string;
  content: string;
  onClose: () => void;
  onStarted?: () => void;
}

const DesktopModeDialog: React.FC<DesktopModeDialogProps> = ({
  open,
  title,
  content,
  onClose,
  onStarted,
}) => {
  const [overlayOk, setOverlayOk] = useState(false);
  const [keyOk, setKeyOk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const refreshPermissions = useCallback(() => {
    const bridge = getDesktopOverlayBridge();
    if (!bridge) {
      setOverlayOk(false);
      setKeyOk(false);
      return;
    }
    try {
      setOverlayOk(!!bridge.hasOverlayPermission());
      setKeyOk(!!bridge.isAccessibilityEnabled());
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
    if (!bridge.isAccessibilityEnabled()) {
      setError('请先开启「牛蛙小说按键翻页」无障碍服务，用于固定后用音量键翻页');
      return;
    }
    if (!content.trim()) {
      setError('当前页面没有可显示的正文，请等待章节加载完成后重试');
      return;
    }
    setStarting(true);
    setError(null);
    try {
      const result = bridge.start(JSON.stringify({ title, content }));
      if (result === 'ok') {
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
            把当前章节以桌面歌词式悬浮窗显示在桌面或其他应用上方。可拖动调整位置，固定后触摸会穿透到下方应用，不影响桌面和下方应用正常操作。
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

            <div className='border-base-200 flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5'>
              <div className='min-w-0'>
                <div className='text-sm font-semibold'>按键翻页服务</div>
                <div className='text-base-content/55 mt-0.5 text-[11px] leading-relaxed'>
                  固定后触摸穿透，用音量+ 上一页、音量-
                  下一页；在系统无障碍中开启「牛蛙小说按键翻页」
                </div>
              </div>
              {keyOk ? (
                <span className='text-success flex shrink-0 items-center gap-1 text-xs font-semibold'>
                  <MdCheckCircle className='h-4 w-4' /> 已开启
                </span>
              ) : (
                <button
                  type='button'
                  className='btn btn-primary btn-xs shrink-0'
                  onClick={() => getDesktopOverlayBridge()?.openAccessibilitySettings()}
                >
                  去开启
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
            尚未申请系统权限？授权或开启服务后返回本页，状态会自动更新；也可以点击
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
              disabled={!overlayOk || !keyOk || starting || !content.trim()}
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
