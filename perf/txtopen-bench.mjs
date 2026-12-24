import { createHash } from 'node:crypto';
import { TxtToEpubConverter } from '../apps/readest-app/src/utils/txt.ts';

function buildBook(chapterCount = 600, paragraphs = 20) {
  const lines = [];
  for (let i = 1; i <= chapterCount; i++) {
    lines.push(`第${i}章 风起云涌`);
    lines.push('');
    for (let p = 0; p < paragraphs; p++) {
      lines.push(`　　萧断云转身走出正殿向着藏书阁而去，山风拂过衣袍，卷起一阵尘土，第${i}章第${p}段。`);
    }
    for (let k = 0; k < 9; k++) lines.push('');
  }
  return lines.join('\n');
}
const text = buildBook();
const file = new File([text], '【牛蛙小说】基准书 作者：牛蛙.txt', { type: 'text/plain' });
const res = await new TxtToEpubConverter().convert({ file });
const buf = new Uint8Array(await res.file.arrayBuffer());
const hash = createHash('sha256').update(buf).digest('hex').slice(0, 32);
// 输出必须完全确定：只打印内容指纹，不打印耗时，验证工具才能真正比对行为。
console.log(JSON.stringify({ bytes: buf.length, chapters: res.chapterCount, hash }));
