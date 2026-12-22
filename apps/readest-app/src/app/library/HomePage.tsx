'use client';

import React, { useCallback } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { buildBookLookupIndex } from '@/services/bookService';
import { ingestFile } from '@/services/ingestService';
import HomeScreen from './components/HomeScreen';

/** 牛蛙小说首页：顶部全网搜索 + 底部全网推荐榜单。 */
const HomePage: React.FC = () => {
  const { appService, envConfig } = useEnv();
  const { user } = useAuth();

  const handleImportOnlineBook = useCallback(
    async (file: File): Promise<boolean> => {
      if (!appService) return false;
      try {
        const { library } = useLibraryStore.getState();
        const lookupIndex = buildBookLookupIndex(library, appService.osPlatform);
        const liveSettings = useSettingsStore.getState().settings;
        const appBooksPrefix = liveSettings.localBooksDir || null;
        const book = await ingestFile(
          { file, books: library, lookupIndex, groupId: '' },
          {
            appService,
            settings: liveSettings,
            isLoggedIn: !!user,
            appBooksPrefix,
          },
        );
        if (!book) return false;
        await useLibraryStore.getState().updateBooks(envConfig, [book]);
        return true;
      } catch (err) {
        console.warn('Failed to import online book from home:', err);
        return false;
      }
    },
    [appService, envConfig, user],
  );

  return <HomeScreen onImport={handleImportOnlineBook} />;
};

export default HomePage;
