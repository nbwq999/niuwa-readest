// A/B 计时：同一进程内跑 7 次整本转换，输出每次耗时与内容指纹。
import { createHash } from 'node:crypto';
import { TxtToEpubConverter } from '../apps/readest-app/src/utils/txt.ts';

function buildBook(n = 600, p = 20) {
  const lines = [];
  for (let i = 1; i <= n; i++) {
    lines.push(`第${i}章 风起云涌`, '');
    for (let k = 0; k < p; k++) lines.push(`　　萧断云转身走出正殿向着藏书阁而去，山风拂过衣袍，卷起一阵尘土，第${i}章第${k}段。`);
    for (let k = 0; k < 9; k++) lines.push('');
  }
  return lines.join('\n');
}
const text = buildBook();
const times = [];
let hash = '', bytes = 0;
for (let r = 0; r < 7; r++) {
  const t = performance.now();
  const res = await new TxtToEpubConverter().convert({
    file: new File([text], '【牛蛙小说】基准书 作者：牛蛙.txt', { type: 'text/plain' }),
  });
  times.push(+(performance.now() - t).toFixed(1));
  const buf = new Uint8Array(await res.file.arrayBuffer());
  bytes = buf.length;
  hash = createHash('sha256').update(buf).digest('hex').slice(0, 32);
}
const sorted = [...times].sort((a, b) => a - b);
console.log(JSON.stringify({ times, min: sorted[0], median: sorted[3], bytes, hash }));
