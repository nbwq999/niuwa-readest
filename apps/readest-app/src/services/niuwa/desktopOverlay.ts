export interface NovelOverlayNative {
  hasOverlayPermission(): boolean;
  openOverlaySettings(): void;
  isAccessibilityEnabled(): boolean;
  openAccessibilitySettings(): void;
  start(payload: string): string;
  stop(): void;
  isRunning(): boolean;
  isFixed(): boolean;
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

/**
 * 从 Readest 的书籍文档依次提取全部分节正文，供桌面悬浮窗连续滚动阅读。
 * 优先使用 foliate 的 section.createDocument()，读取失败时回退到当前渲染页。
 */
export const extractDesktopReaderText = async (view: unknown): Promise<DesktopReaderExtract> => {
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
    const sections = Array.isArray(book?.sections) ? book.sections : [];
    const chapters: string[] = [];
    let totalChars = 0;

    if (sections.length > 1) {
      for (let i = 0; i < sections.length; i++) {
        const section = sections[i] as
          | {
              linear?: string;
              createDocument?: () => Promise<Document>;
              loadContent?: () => Promise<string>;
            }
          | undefined;
        if (!section) continue;
        if (section.linear === 'no' && sections.length > 1) continue;
        let doc: Document | null | undefined;
        try {
          if (typeof section.createDocument === 'function') {
            doc = await section.createDocument();
          } else if (typeof section.loadContent === 'function') {
            const html = await section.loadContent();
            if (typeof DOMParser !== 'undefined') {
              doc = new DOMParser().parseFromString(html, 'text/html');
            } else {
              const parsed = extractDocumentText(null);
              if (parsed) chapters.push(parsed);
              continue;
            }
          }
        } catch {
          continue;
        }
        const text = extractDocumentText(doc);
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
    const contents = v?.renderer?.getContents?.() || [];
    const primary = v?.renderer?.primaryIndex;
    const entry = contents.find((item) => item.index === primary) || contents[0];
    const fallback = extractDocumentText(entry?.doc);
    return fallback ? { text: fallback, chapters: [fallback] } : { text: '', chapters: [] };
  } catch {
    return { text: '', chapters: [] };
  }
};
