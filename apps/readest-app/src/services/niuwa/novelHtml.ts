/**
 * 书源章节正文的统一清洗与渲染。
 *
 * 不同书源返回的正文形态差别很大：纯文本、带 <p>/<br> 的 HTML、Markdown 图片
 * 语法（`![](url)`）、带 data-src 的懒加载 <img>。以前我们把它整段转义成文
 * 字，图片就变成了一串标签字符。这里统一解析成「段落 + 图片」块，阅读器与
 * 下载导出都复用同一份结果。
 */

export type NovelBlock = { type: 'p'; text: string } | { type: 'img'; src: string; alt: string };

const BLOCK_TAGS = /<\/(p|div|h[1-6]|blockquote|li|tr|section|article)>/gi;
const BREAK_TAGS = /<br\s*\/?>/gi;

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  hellip: '…',
  mdash: '—',
  ndash: '–',
};

export const decodeEntities = (text: string): string =>
  text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeCodePoint(parseInt(dec, 10)))
    .replace(/&([a-z]+);/gi, (match, name) => NAMED_ENTITIES[String(name).toLowerCase()] ?? match);

const safeCodePoint = (code: number): string => {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return '';
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
};

const attrValue = (tag: string, name: string): string => {
  const re = new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i');
  const m = re.exec(tag);
  if (!m) return '';
  return decodeEntities((m[2] ?? m[3] ?? m[4] ?? '').trim());
};

/** 把相对/协议相对地址补全成绝对 http(s) 地址；data:、javascript: 等一律丢弃。 */
export const resolveImageUrl = (src: string, baseUrl?: string): string | null => {
  const raw = (src || '').trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower.startsWith('data:') || lower.startsWith('javascript:') || lower.startsWith('blob:')) {
    return null;
  }
  let abs = raw;
  if (raw.startsWith('//')) {
    abs = `https:${raw}`;
  } else if (!/^https?:\/\//i.test(raw)) {
    if (!baseUrl) return null;
    try {
      abs = new URL(raw, baseUrl).toString();
    } catch {
      return null;
    }
  }
  return /^https?:\/\//i.test(abs) ? abs : null;
};

/**
 * 正文 -> 段落/图片块。纯文本输入只会得到段落块，行为与以前一致。
 */
export const parseNovelContent = (raw: string, baseUrl?: string): NovelBlock[] => {
  if (!raw) return [];
  const images: { src: string; alt: string }[] = [];
  let text = raw.replace(/\r\n?/g, '\n');

  text = text
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  const pushImage = (src: string, alt: string): string => {
    const abs = resolveImageUrl(src, baseUrl);
    if (!abs) {
      // 未解析出可用地址时，保留 alt 文本，不要凭空留下标记。
      return alt ? `\n${alt}\n` : '';
    }
    images.push({ src: abs, alt });
    return `\n\u0000${images.length - 1}\u0000\n`;
  };

  text = text.replace(/<img\b[^>]*>/gi, (tag) =>
    pushImage(
      attrValue(tag, 'data-src') ||
        attrValue(tag, 'data-original') ||
        attrValue(tag, 'data-lazy-src') ||
        attrValue(tag, 'data-echo') ||
        attrValue(tag, 'src'),
      attrValue(tag, 'alt'),
    ),
  );

  // Markdown 图片：![说明](地址 "标题")
  text = text.replace(/!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g, (_m, alt, src) =>
    pushImage(String(src), String(alt || '')),
  );

  text = text.replace(BREAK_TAGS, '\n').replace(BLOCK_TAGS, '\n');
  // 其余标签只丢标签本身，保留其中的文字。
  text = text.replace(/<\/?[a-z][^>]*>/gi, '');
  text = decodeEntities(text);

  const blocks: NovelBlock[] = [];
  const pushText = (chunk: string) => {
    for (const line of chunk.split('\n')) {
      const trimmed = line.replace(/[ \t\u00a0]+/g, ' ').trim();
      if (trimmed) blocks.push({ type: 'p', text: trimmed });
    }
  };

  const pieces = text.split(/\u0000(\d+)\u0000/);
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i] ?? '';
    if (i % 2 === 1) {
      const img = images[Number(piece)];
      if (img) blocks.push({ type: 'img', src: img.src, alt: img.alt });
    } else {
      pushText(piece);
    }
  }
  return blocks;
};

export const escapeNovelHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * 块 -> XHTML 片段。resolveImage 返回 null 时该图片被跳过（比如下载时取图失败）。
 */
export const blocksToHtml = (
  blocks: NovelBlock[],
  resolveImage?: (src: string) => string | null,
): string =>
  blocks
    .map((block) => {
      if (block.type === 'p') return `<p>${escapeNovelHtml(block.text)}</p>`;
      const src = resolveImage ? resolveImage(block.src) : block.src;
      if (!src) {
        return block.alt
          ? `<p class="novel-image-alt">〔插图：${escapeNovelHtml(block.alt)}〕</p>`
          : '';
      }
      return `<div class="novel-image"><img src="${escapeNovelHtml(src)}" alt="${escapeNovelHtml(block.alt)}"/></div>`;
    })
    .join('');

/** TXT 导出用：图片没有承载位置，保留可回看的地址。 */
export const blocksToPlainText = (blocks: NovelBlock[]): string =>
  blocks.map((block) => (block.type === 'p' ? block.text : `〔插图：${block.src}〕`)).join('\n');

export const collectImageUrls = (blocks: NovelBlock[]): string[] => {
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const block of blocks) {
    if (block.type !== 'img') continue;
    if (seen.has(block.src)) continue;
    seen.add(block.src);
    urls.push(block.src);
  }
  return urls;
};
