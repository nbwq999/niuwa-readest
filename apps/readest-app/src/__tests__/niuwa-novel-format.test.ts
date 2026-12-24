// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseNovelContent, blocksToHtml, blocksToPlainText } from '@/services/niuwa/novelHtml';
import { buildNovelEpub } from '@/services/niuwa/novelEpub';

describe('novel content parsing', () => {
  it('keeps html and markdown images as images', () => {
    const raw =
      '<p>第一段&nbsp;文字</p><p>第二段</p><img data-src="//img.example.com/a.jpg" alt="插图A">更多文字![说明](https://img.example.com/b.png)结尾';
    const blocks = parseNovelContent(raw, 'https://book.example.com/ch/1.html');
    expect(blocks.some((b) => b.type === 'p' && b.text === '第一段 文字')).toBe(true);
    const imgs = blocks.filter((b) => b.type === 'img');
    expect(imgs.map((b) => (b.type === 'img' ? b.src : ''))).toEqual([
      'https://img.example.com/a.jpg',
      'https://img.example.com/b.png',
    ]);
    const html = blocksToHtml(blocks);
    expect(html).toContain('<img src="https://img.example.com/a.jpg"');
    expect(html).not.toContain('&lt;img');
  });

  it('resolves relative src and drops data urls', () => {
    const blocks = parseNovelContent(
      '<img src="/pic/1.jpg"><img src="data:image/png;base64,xx">',
      'https://a.com/b/c.html',
    );
    expect(blocks).toEqual([{ type: 'img', src: 'https://a.com/pic/1.jpg', alt: '' }]);
  });

  it('plain text stays paragraphs', () => {
    const blocks = parseNovelContent('第一行\n第二行');
    expect(blocksToPlainText(blocks)).toBe('第一行\n第二行');
  });

  it('builds a readable epub with toc and chapters', async () => {
    const file = await buildNovelEpub({
      title: '测试书',
      author: '作者甲',
      sourceName: '某书源',
      chapters: [
        { title: '第一章 起', blocks: parseNovelContent('正文一\n正文二') },
        { title: '第二章 承', blocks: parseNovelContent('<p>正文三</p>') },
      ],
    });
    expect(file.name).toBe('测试书.epub');
    const buffer = new Uint8Array(await file.arrayBuffer());
    const text = new TextDecoder('latin1').decode(buffer);
    expect(text.slice(0, 2)).toBe('PK');
    expect(text).toContain('mimetype');
    expect(text).toContain('content.opf');
    expect(text).toContain('OEBPS/chapter1.xhtml');
    expect(text).toContain('toc.ncx');
    expect(buffer.byteLength).toBeGreaterThan(500);
  }, 60000);

  it('maps images to packaged files and drops unresolved ones', () => {
    const blocks = parseNovelContent('<img src="https://a.com/1.jpg">正文');
    expect(blocksToHtml(blocks, () => 'images/img0001.jpg')).toContain('images/img0001.jpg');
    expect(blocksToHtml(blocks, () => null)).not.toContain('<img');
  });
});
