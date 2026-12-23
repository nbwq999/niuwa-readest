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

/** 从 Readest 当前阅读视图提取当前章节正文，供桌面悬浮窗分页显示。 */
export const extractDesktopReaderText = (view: unknown): string => {
  try {
    const v = view as
      | {
          renderer?: {
            primaryIndex?: number;
            getContents?: () => Array<{ index?: number; doc?: Document }>;
          };
        }
      | null
      | undefined;
    const contents = v?.renderer?.getContents?.() || [];
    if (!contents.length) return '';
    const primary = v?.renderer?.primaryIndex;
    const entry = contents.find((item) => item.index === primary) || contents[0];
    const doc = entry?.doc;
    if (!doc || !doc.body) return '';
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
    return cleanReaderText(text).slice(0, 300000);
  } catch {
    return '';
  }
};
