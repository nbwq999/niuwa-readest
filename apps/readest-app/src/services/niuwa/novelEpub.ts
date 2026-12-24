/**
 * 把在线小说打包成带插图的 EPUB（EPUB 2 + NCX 目录，与 TXT 转换产物结构一致）。
 *
 * 章节正文里的图片会先下载并内嵌进包内，换设备/离线打开也能看到图，不依赖
 * 源站是否还在、是否防盗链。
 */
import { configureZip } from '@/utils/zip';
import { isTauriAppPlatform } from '@/services/environment';
import { blocksToHtml, collectImageUrls, escapeNovelHtml, type NovelBlock } from './novelHtml';

export interface NovelEpubChapter {
  title: string;
  blocks: NovelBlock[];
}

export interface NovelEpubInput {
  title: string;
  author: string;
  sourceName: string;
  language?: string;
  chapters: NovelEpubChapter[];
}

const IMAGE_TIMEOUT_MS = 15000;
const IMAGE_MAX_BYTES = 6 * 1024 * 1024;
const IMAGE_TOTAL_MAX_BYTES = 40 * 1024 * 1024;
const IMAGE_MAX_COUNT = 150;
const IMAGE_CONCURRENCY = 4;

const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
};

const zipWriteOptions = {
  lastAccessDate: new Date(0),
  lastModDate: new Date(0),
};

interface FetchedImage {
  name: string;
  mediaType: string;
  bytes: Uint8Array;
}

const detectMediaType = (contentType: string, url: string): string => {
  const base = (contentType || '').split(';')[0]!.trim().toLowerCase();
  if (base.startsWith('image/') && MIME_EXT[base]) return base;
  const ext = (/\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(url)?.[1] || '').toLowerCase();
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'bmp':
      return 'image/bmp';
    case 'svg':
      return 'image/svg+xml';
    default:
      return '';
  }
};

const fetchImage = async (url: string, referer?: string): Promise<FetchedImage | null> => {
  const doFetch = isTauriAppPlatform()
    ? (await import('@tauri-apps/plugin-http')).fetch
    : window.fetch.bind(window);
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), IMAGE_TIMEOUT_MS) : null;
  try {
    const headers: Record<string, string> = {};
    if (referer) {
      try {
        headers['Referer'] = new URL(referer).origin + '/';
      } catch {
        // 地址异常时不带 Referer
      }
    }
    const res = await doFetch(url, {
      method: 'GET',
      headers,
      signal: controller?.signal,
    } as RequestInit);
    if (!res.ok) return null;
    const mediaType = detectMediaType(res.headers.get('content-type') || '', url);
    if (!mediaType) return null;
    const buffer = await res.arrayBuffer();
    if (!buffer.byteLength || buffer.byteLength > IMAGE_MAX_BYTES) return null;
    return { name: '', mediaType, bytes: new Uint8Array(buffer) };
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/** 去重后并发下载图片，返回 源地址 -> 包内路径 的映射。 */
const downloadImages = async (
  urls: string[],
  referer: string | undefined,
  onProgress?: (done: number, total: number) => void,
): Promise<Map<string, FetchedImage>> => {
  const result = new Map<string, FetchedImage>();
  const targets = urls.slice(0, IMAGE_MAX_COUNT);
  if (!targets.length) return result;

  let cursor = 0;
  let done = 0;
  let totalBytes = 0;
  let index = 0;
  const worker = async () => {
    while (true) {
      const i = cursor++;
      if (i >= targets.length) return;
      const url = targets[i]!;
      const image = await fetchImage(url, referer);
      done++;
      onProgress?.(done, targets.length);
      if (!image) continue;
      if (totalBytes + image.bytes.byteLength > IMAGE_TOTAL_MAX_BYTES) continue;
      totalBytes += image.bytes.byteLength;
      const ext = MIME_EXT[image.mediaType] || 'jpg';
      image.name = `images/img${String(++index).padStart(4, '0')}.${ext}`;
      result.set(url, image);
    }
  };
  await Promise.all(Array.from({ length: IMAGE_CONCURRENCY }, () => worker()));
  return result;
};

export const buildNovelEpub = async (
  input: NovelEpubInput,
  options?: {
    referer?: string;
    isCancelled?: () => boolean;
    onImagesProgress?: (done: number, total: number) => void;
  },
): Promise<File> => {
  const { title, author, sourceName, chapters } = input;
  const language = input.language || 'zh';

  const imageUrls: string[] = [];
  for (const chapter of chapters) imageUrls.push(...collectImageUrls(chapter.blocks));
  const uniqueUrls = Array.from(new Set(imageUrls));
  const images = await downloadImages(uniqueUrls, options?.referer, options?.onImagesProgress);
  if (options?.isCancelled?.()) throw new Error('NIUWA_NOVEL_DOWNLOAD_CANCELLED');

  await configureZip();
  const { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } = await import('@zip.js/zip.js');
  const encoder = new TextEncoder();
  const zipWriter = new ZipWriter(new BlobWriter('application/epub+zip'), {
    extendedTimestamp: false,
  });

  await zipWriter.add('mimetype', new TextReader('application/epub+zip'), zipWriteOptions);

  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
  <rootfiles>
    <rootfile full-path="content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;
  await zipWriter.add('META-INF/container.xml', new TextReader(containerXml), zipWriteOptions);

  const navPoints = chapters
    .map(
      (chapter, i) =>
        `<navPoint id="navPoint-chapter${i + 1}" playOrder="${i + 1}">` +
        `<navLabel><text>${escapeNovelHtml(chapter.title)}</text></navLabel>` +
        `<content src="./OEBPS/chapter${i + 1}.xhtml"/>` +
        `</navPoint>`,
    )
    .join('\n');

  const tocNcx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="niuwa-novel"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeNovelHtml(title)}</text></docTitle>
  <docAuthor><text>${escapeNovelHtml(author || '佚名')}</text></docAuthor>
  <navMap>
    ${navPoints}
  </navMap>
</ncx>`;
  await zipWriter.add('toc.ncx', new TextReader(tocNcx), zipWriteOptions);

  const css = `
body { line-height: 1.75; font-size: 1em; margin: 0.6em; text-align: justify; }
h2 { font-size: 1.3em; text-align: center; margin: 0.6em 0 1em; }
p { text-indent: 2em; margin: 0.5em 0; }
.novel-image { text-align: center; margin: 1em 0; }
.novel-image img { max-width: 100%; height: auto; }
.novel-image-alt { text-indent: 0; text-align: center; color: #888; }
`.trim();
  await zipWriter.add('style.css', new TextReader(css), zipWriteOptions);

  for (const [url, image] of images) {
    if (options?.isCancelled?.()) throw new Error('NIUWA_NOVEL_DOWNLOAD_CANCELLED');
    await zipWriter.add(`OEBPS/${image.name}`, new Uint8ArrayReader(image.bytes), zipWriteOptions);
    void url;
  }

  let lastYield = performance.now();
  for (let i = 0; i < chapters.length; i++) {
    const chapter = chapters[i]!;
    const body = blocksToHtml(chapter.blocks, (src) => {
      const image = images.get(src);
      return image ? image.name : null;
    });
    const chapterContent = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" lang="${language}" xml:lang="${language}">
  <head>
    <title>${escapeNovelHtml(chapter.title)}</title>
    <link rel="stylesheet" type="text/css" href="../style.css"/>
  </head>
  <body><h2>${escapeNovelHtml(chapter.title)}</h2>${body}</body>
</html>`;
    const now = performance.now();
    const useText = chapterContent.length > 64 * 1024 || now - lastYield >= 8;
    if (useText) lastYield = now;
    await zipWriter.add(
      `OEBPS/chapter${i + 1}.xhtml`,
      useText
        ? new TextReader(chapterContent)
        : new Uint8ArrayReader(encoder.encode(chapterContent)),
      zipWriteOptions,
    );
  }

  const manifest = chapters
    .map(
      (_, index) =>
        `<item id="chap${index + 1}" href="OEBPS/chapter${index + 1}.xhtml" media-type="application/xhtml+xml"/>`,
    )
    .join('\n');
  const spine = chapters.map((_, index) => `<itemref idref="chap${index + 1}"/>`).join('\n');
  const imageManifest = [...images.values()]
    .map(
      (image, index) =>
        `<item id="img${index + 1}" href="OEBPS/${image.name}" media-type="${image.mediaType}"/>`,
    )
    .join('\n');

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="book-id" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>${escapeNovelHtml(title)}</dc:title>
    <dc:language>${language}</dc:language>
    <dc:creator>${escapeNovelHtml(author || '佚名')}</dc:creator>
    <dc:publisher>${escapeNovelHtml(sourceName || '网络书源')}</dc:publisher>
    <dc:identifier id="book-id">niuwa-${escapeNovelHtml(title)}-${chapters.length}</dc:identifier>
  </metadata>
  <manifest>
    ${manifest}
    ${imageManifest}
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="style.css" media-type="text/css"/>
  </manifest>
  <spine toc="ncx">
    ${spine}
  </spine>
</package>`;
  await zipWriter.add('content.opf', new TextReader(contentOpf), zipWriteOptions);

  const blob = await zipWriter.close();
  return new File([blob], `${title}.epub`, { type: 'application/epub+zip' });
};
