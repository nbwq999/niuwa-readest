'use client';

import React from 'react';
import clsx from 'clsx';
import { MdHome, MdLibraryBooks, MdOutlineHome, MdOutlineLibraryBooks } from 'react-icons/md';
import { useAppRouter } from '@/hooks/useAppRouter';

interface MobileBottomNavProps {
  active: 'home' | 'library';
}

/** 手机底部导航栏：切换「首页」与「书架」。桌面端隐藏。 */
const MobileBottomNav: React.FC<MobileBottomNavProps> = ({ active }) => {
  const router = useAppRouter();

  const go = (tab: 'home' | 'library') => {
    if (tab === active) return;
    router.push(tab === 'home' ? '/' : '/library');
  };

  return (
    <nav
      aria-label='主导航'
      className='border-base-200 bg-base-100/95 fixed bottom-0 left-0 right-0 z-30 border-t backdrop-blur md:hidden'
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <div className='mx-auto flex h-[58px] max-w-md items-stretch'>
        <button
          type='button'
          aria-current={active === 'home' ? 'page' : undefined}
          className={clsx(
            'relative flex flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors',
            active === 'home' ? 'text-primary' : 'text-base-content/50',
          )}
          onClick={() => go('home')}
        >
          {active === 'home' ? (
            <MdHome className='h-6 w-6' />
          ) : (
            <MdOutlineHome className='h-6 w-6' />
          )}
          <span>首页</span>
        </button>
        <button
          type='button'
          aria-current={active === 'library' ? 'page' : undefined}
          className={clsx(
            'relative flex flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors',
            active === 'library' ? 'text-primary' : 'text-base-content/50',
          )}
          onClick={() => go('library')}
        >
          {active === 'library' ? (
            <MdLibraryBooks className='h-6 w-6' />
          ) : (
            <MdOutlineLibraryBooks className='h-6 w-6' />
          )}
          <span>书架</span>
        </button>
      </div>
    </nav>
  );
};

export default MobileBottomNav;
