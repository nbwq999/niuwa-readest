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

const MAX_DESKTOP_TEXT_CHARS = 4_000_000;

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

const stopStreamTimer = () => {
  if (streamTimer !== null) {
    window.clearInterval(streamTimer);
    streamTimer = null;
  }
};

/**
 * 在线阅读书籍按需拉取章节：开始桌面模式时只取当前章节，之后悬浮窗滚到末尾时
 * 再分批请求后续章节并追加，避免一打开桌面模式就下载全本。
 */
export const startDesktopChapterStream = (bridge: NovelOverlayNative) => {
  stopStreamTimer();
  const state = pendingStream;
  if (!state) return;
  if (
    typeof bridge.appendChapters !== 'function' ||
    typeof bridge.needsMoreChapters !== 'function'
  ) {
    return;
  }
  const append = bridge.appendChapters.bind(bridge);
  const needsMore = bridge.needsMoreChapters.bind(bridge);
  const tick = async () => {
    if (!bridge.isRunning()) {
      stopStreamTimer();
      return;
    }
    if (state.busy) return;
    if (state.nextIndex >= state.total) {
      if (!state.doneSent) {
        state.doneSent = true;
        try {
          append(JSON.stringify({ chapters: [], done: true }));
        } catch {
          // ignore
        }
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
      if (bridge.isRunning()) {
        append(JSON.stringify({ chapters: batch, done: state.nextIndex >= state.total }));
      }
    } finally {
      state.busy = false;
    }
  };
  streamTimer = window.setInterval(() => void tick(), 700);
  void tick();
};

/**
 * 从 Readest 的书籍文档提取正文，供桌面悬浮窗连续滚动阅读。
 * 本地书籍：一次性提取全部分节；在线阅读书籍：先给出当前章，后续章节按滚动需求流式追加。
 */
export const extractDesktopReaderText = async (
  view: unknown,
  options?: { online?: boolean },
): Promise<DesktopReaderExtract> => {
  pendingStream = null;
  try {
    const v = view as
      | {
          book?: { sections?: Array<Record<string, unknown>> };
          renderer?: {
            primaryIndex?: number;
            book?: { sections?: Array<Record<string, unknown>> };
            getContents?: () => Array<{ index?: number; doc?: Document }>;
          };
        }
      | null
      | undefined;
    const book = v?.book ?? v?.renderer?.book;
    const sections = (Array.isArray(book?.sections) ? book.sections : []) as DesktopSection[];
    const contents = v?.renderer?.getContents?.() || [];
    const primary = v?.renderer?.primaryIndex ?? 0;
    const primaryEntry = contents.find((item) => item.index === primary) || contents[0];

    if (options?.online && sections.length > 0) {
      let primaryText = extractDocumentText(primaryEntry?.doc);
      if (!primaryText) {
        primaryText = await readSectionText(sections[primary] || sections[0]);
      }
      if (primaryText) {
        pendingStream = {
          sections,
          nextIndex: Math.max(0, primary) + 1,
          total: sections.length,
          busy: false,
          doneSent: false,
        };
        return { text: primaryText, chapters: [primaryText], streaming: true };
      }
    }

    const chapters: string[] = [];
    let totalChars = 0;
    if (sections.length > 1) {
      for (let i = 0; i < sections.length; i++) {
        const section = sections[i];
        if (!section) continue;
        if (section.linear === 'no' && sections.length > 1) continue;
        const text = await readSectionText(section);
        if (!text) continue;
        chapters.push(text);
        totalChars += text.length;
        if (totalChars >= MAX_DESKTOP_TEXT_CHARS) break;
      }
    }

    if (chapters.length) {
      return { text: chapters.join('\n\n'), chapters };
    }

    // 回退：当前已经渲染在视图中的章节
    const fallback = extractDocumentText(primaryEntry?.doc);
    return fallback ? { text: fallback, chapters: [fallback] } : { text: '', chapters: [] };
  } catch {
    return { text: '', chapters: [] };
  }
};
