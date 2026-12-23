import { isOnlineNovelUrl, parseOnlineNovelUrl } from './onlineBookUrl';

export interface NovelOverlayNative {
  hasOverlayPermission(): boolean;
  openOverlaySettings(): void;
  isAccessibilityEnabled(): boolean;
  openAccessibilitySettings(): void;
  start(payload: string): string;
  stop(): void;
  isRunning(): boolean;
  isFixed(): boolean;
  appendChapters?(payload: string): boolean;
  needsMoreChapters?(): boolean;
}

export interface DesktopOverlayFont {
  family?: string;
  cjkFont?: string;
  defaultFont?: string;
  serifFont?: string;
  sansSerifFont?: string;
  fontSize?: number;
  lineHeight?: number;
  fontWeight?: number;
}

export interface DesktopReaderExtract {
  text: string;
  chapters: string[];
  streaming?: boolean;
  online?: { key: string; bookId: string; startIndex: number };
}

export const getDesktopOverlayBridge = (): NovelOverlayNative | null => {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { NovelOverlay?: NovelOverlayNative }).NovelOverlay;
  if (!bridge || typeof bridge.start !== 'function') return null;
  return bridge;
};

export const cleanReaderText = (raw: string): string =>
  (raw || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const BLOCK_TAGS = new Set([
  'P',
  'DIV',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'LI',
  'TR',
  'BLOCKQUOTE',
  'SECTION',
  'ARTICLE',
  'HEADER',
  'FOOTER',
  'PRE',
]);

const extractDocumentText = (doc: Document | null | undefined): string => {
  if (!doc || !doc.body) return '';
  try {
    const parts: string[] = [];
    const walk = (node: Node) => {
      if (node.nodeType === 3) {
        const value = node.textContent || '';
        if (value) parts.push(value);
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node as Element;
      const tag = el.tagName.toUpperCase();
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return;
      if (tag === 'BR') {
        parts.push('\n');
        return;
      }
      const block = BLOCK_TAGS.has(tag);
      if (block) parts.push('\n');
      for (const child of Array.from(el.childNodes)) walk(child);
      if (block) parts.push('\n');
    };
    walk(doc.body);
    const walked = cleanReaderText(parts.join(''));
    if (walked) return walked;
  } catch {
    // 继续使用 innerText 回退
  }
  let text = '';
  try {
    text = (doc.body as HTMLElement).innerText || '';
  } catch {
    text = '';
  }
  if (!text.trim()) {
    try {
      const clone = doc.body.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('script,style,noscript').forEach((node) => node.remove());
      text = clone.textContent || '';
    } catch {
      text = doc.body.textContent || '';
    }
  }
  return cleanReaderText(text);
};

type DesktopSection = {
  linear?: string;
  createDocument?: () => Promise<Document>;
  loadContent?: () => Promise<string>;
};

const readSectionText = async (section: DesktopSection | undefined): Promise<string> => {
  if (!section) return '';
  try {
    if (typeof section.createDocument === 'function') {
      const doc = await section.createDocument();
      return extractDocumentText(doc);
    }
    if (typeof section.loadContent === 'function') {
      const html = await section.loadContent();
      if (typeof DOMParser !== 'undefined') {
        return extractDocumentText(new DOMParser().parseFromString(html, 'text/html'));
      }
    }
  } catch {
    return '';
  }
  return '';
};

interface PendingChapterStream {
  sections: DesktopSection[];
  nextIndex: number;
  total: number;
  busy: boolean;
  doneSent: boolean;
}

let pendingStream: PendingChapterStream | null = null;
let streamTimer: number | null = null;
let streamTick: (() => void) | null = null;
let earlyNeedMore = false;
let onlineActive = false;

const stopStreamTimer = () => {
  if (streamTimer !== null) {
    window.clearInterval(streamTimer);
    streamTimer = null;
  }
};

/**
 * 在调用原生 start 之前先绑好续章回调，避免悬浮窗刚创建就滚动到底时请求丢失。
 * 在线书籍由原生直接按目录抓取下一章，不依赖 WebView 定时器（退到后台时定时器会被系统冻结）。
 */
export const prepareDesktopChapterStream = () => {
  if (typeof window === 'undefined') return;
  const w = window as unknown as { __niuwaOverlayNeedMore?: () => void };
  if (onlineActive || !pendingStream) {
    w.__niuwaOverlayNeedMore = undefined;
    return;
  }
  w.__niuwaOverlayNeedMore = () => {
    if (streamTick) {
      streamTick();
    } else {
      earlyNeedMore = true;
    }
  };
};

/**
 * 桌面悬浮窗按需拉取后续章节：开始桌面模式时只取当前章，之后悬浮窗滚到末尾时
 * 再分批读取后续章节并追加，避免一次性把整本大书通过 JS 桥传给原生导致卡死或崩溃，
 * 在线阅读书籍也不会在打开时预下载全本。
 */
export const startDesktopChapterStream = (bridge: NovelOverlayNative) => {
  stopStreamTimer();
  streamTick = null;
  const state = pendingStream;
  if (!state || onlineActive) return;
  if (
    typeof bridge.appendChapters !== 'function' ||
    typeof bridge.needsMoreChapters !== 'function'
  ) {
    return;
  }
  const append = bridge.appendChapters.bind(bridge);
  const needsMore = bridge.needsMoreChapters.bind(bridge);
  const isRunning = () => {
    try {
      return !!bridge.isRunning();
    } catch {
      return false;
    }
  };
  const tick = async () => {
    if (!isRunning()) {
      stopStreamTimer();
      return;
    }
    if (state.busy || state.doneSent) return;
    if (state.nextIndex >= state.total) {
      state.doneSent = true;
      stopStreamTimer();
      try {
        append(JSON.stringify({ chapters: [], done: true }));
      } catch {
        // ignore
      }
      return;
    }
    let need = false;
    try {
      need = !!needsMore();
    } catch {
      need = false;
    }
    if (!need) return;
    state.busy = true;
    try {
      const end = Math.min(state.nextIndex + 3, state.total);
      const batch: string[] = [];
      for (let i = state.nextIndex; i < end; i++) {
        const section = state.sections[i];
        // 跳过非正文分节，但仍推进索引，避免卡住
        if (section?.linear === 'no' && state.total > 1) continue;
        const text = await readSectionText(section);
        if (text) batch.push(text);
      }
      state.nextIndex = end;
      const done = state.nextIndex >= state.total;
      if (done) {
        state.doneSent = true;
        stopStreamTimer();
      }
      if (isRunning()) {
        append(JSON.stringify({ chapters: batch, done }));
      }
    } finally {
      state.busy = false;
    }
  };
  // 原生悬浮窗滚到末尾时会直接调用这个全局函数立即请求下一批。
  streamTick = () => {
    void tick();
  };
  (window as unknown as { __niuwaOverlayNeedMore?: () => void }).__niuwaOverlayNeedMore = () => {
    void tick();
  };
  streamTimer = window.setInterval(() => void tick(), 700);
  if (earlyNeedMore) {
    earlyNeedMore = false;
    void tick();
  } else {
    void tick();
  }
};

const MAX_BRIDGE_TEXT_CHARS = 120000;

/**
 * 从 Readest 的书籍文档提取当前章正文；后续章节由原生悬浮窗滚动到底时按需拉取。
 * 只传递当前章，避免整本大书一次性跨 JS 桥传输。
 */
export const extractDesktopReaderText = async (
  view: unknown,
  options?: { bookUrl?: string },
): Promise<DesktopReaderExtract> => {
  pendingStream = null;
  onlineActive = false;
  streamTick = null;
  earlyNeedMore = false;
  if (typeof window !== 'undefined') {
    (window as unknown as { __niuwaOverlayNeedMore?: () => void }).__niuwaOverlayNeedMore =
      undefined;
  }
  try {
    const v = view as
      | {
          book?: { url?: string; sections?: Array<Record<string, unknown>> };
          renderer?: {
            primaryIndex?: number;
            book?: { url?: string; sections?: Array<Record<string, unknown>> };
            getContents?: () => Array<{ index?: number; doc?: Document }>;
          };
        }
      | null
      | undefined;
    const book = v?.book ?? v?.renderer?.book;
    const sections = (Array.isArray(book?.sections) ? book.sections : []) as DesktopSection[];
    const contents = v?.renderer?.getContents?.() || [];
    const rawPrimary = v?.renderer?.primaryIndex ?? 0;
    const primary = sections.length
      ? Math.min(Math.max(0, rawPrimary), sections.length - 1)
      : Math.max(0, rawPrimary);
    const primaryEntry = contents.find((item) => item.index === primary) || contents[0];

    let initial = extractDocumentText(primaryEntry?.doc);
    if (!initial && sections[primary]) {
      initial = await readSectionText(sections[primary]);
    }
    if (!initial) {
      for (const entry of contents) {
        initial = extractDocumentText(entry?.doc);
        if (initial) break;
      }
    }
    if (!initial) return { text: '', chapters: [] };
    if (initial.length > MAX_BRIDGE_TEXT_CHARS) {
      initial = `${initial.slice(0, MAX_BRIDGE_TEXT_CHARS)}\n\n（当前章节内容过长，已截断）`;
    }

    const nextIndex = primary + 1;
    const hasMore = sections.length > nextIndex;
    const bookUrl = options?.bookUrl || book?.url;
    if (hasMore && isOnlineNovelUrl(bookUrl)) {
      try {
        const ref = parseOnlineNovelUrl(bookUrl!);
        onlineActive = true;
        return {
          text: initial,
          chapters: [initial],
          streaming: true,
          online: { key: ref.key, bookId: ref.bookId, startIndex: primary },
        };
      } catch {
        onlineActive = false;
      }
    }
    if (hasMore) {
      pendingStream = {
        sections,
        nextIndex,
        total: sections.length,
        busy: false,
        doneSent: false,
      };
    }
    return { text: initial, chapters: [initial], streaming: hasMore };
  } catch {
    return { text: '', chapters: [] };
  }
};
