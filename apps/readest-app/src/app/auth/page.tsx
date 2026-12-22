'use client';
// 牛蛙小说：已移除登录功能，旧的 /auth 路由直接回到书库。
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

const AuthDisabledPage = () => {
  const router = useRouter();
  useEffect(() => {
    router.replace('/library');
  }, [router]);
  return null;
};

export default AuthDisabledPage;
