'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { MdChevronLeft, MdChevronRight } from 'react-icons/md';
import type { NovelDiscoveryBook } from '@/utils/novelBridge';

interface ArchiveShelfProps {
  books: NovelDiscoveryBook[];
  onSelect: (book: NovelDiscoveryBook) => void;
  sourceLabel?: (book: NovelDiscoveryBook) => string;
  dark?: boolean;
}

// The geometry and layering below follow P5UEDGK/Wenku8_Flutter's
// archive_wave.dart / archive_shelf_geometry.dart "立体书架" implementation:
// a physical row of books with a spine, cover and top face, pulled forward by
// a cosine wave around the focused book.
const DEPTH_X = 0.66;
const DEPTH_Y = -0.3;
const RADIUS = 1.48;
const ROW_STEP = 2.5;
const MAX_VIEWPORT_WIDTH = 520;
const ENTRANCE_MS = 720;
const SNAP_MS = 420;
const CUBIC_BEZIER = 'cubic-bezier(0.2, 1.06, 0.35, 1)';

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const easeOutCubic = (t: number): number => 1 - Math.pow(1 - clamp(t, 0, 1), 3);

const easeOutBack = (t: number): number => {
  const c1 = 1.06;
  const c3 = c1 + 1;
  const x = clamp(t, 0, 1);
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
};

const spineFor = (width: number): number => clamp(width * 0.043, 14, 18);
const pitchFor = (width: number): number => spineFor(width) + 11;
const coverFor = (width: number): number => clamp(width * 0.32, 100, 128);
const bodyHeight = (cover: number): number => ((cover - 20) * 166) / 118 + 54;
const footprintFor = (spine: number, cover: number): number => spine + cover * DEPTH_X;
const pullDistanceFor = (cover: number): number => cover * 0.84;
const baseYFor = (cover: number, height: number): number => -cover * DEPTH_Y + height * 0.6 + 12;
const rowHeightFor = (cover: number, height: number): number =>
  baseYFor(cover, height) + height + 60;
const railYFor = (distance: number): number => {
  const d = clamp(distance, -7, 7);
  return d * ROW_STEP + d * d * 0.45;
};

const originFor = (cover: number, height: number, weight: number): { x: number; y: number } => {
  const pull = pullDistanceFor(cover) * weight * (1.24 - 0.24 * weight);
  const lift = weight * weight * (3 - 2 * weight);
  return {
    x: -pull * DEPTH_X,
    y: baseYFor(cover, height) - pull * DEPTH_Y - height * 0.6 * lift,
  };
};

const waveWeight = (distance: number, entrance: number): number => {
  const abs = Math.abs(distance);
  if (abs >= RADIUS) return 0;
  const value = Math.cos((abs / RADIUS) * (Math.PI / 2));
  const crest = entrance >= 1 ? 1 : easeOutCubic((entrance - 0.38) / 0.62);
  return value * value * crest;
};

const assemblyOffset = (
  relative: number,
  viewport: number,
  pitch: number,
  entrance: number,
): { x: number; y: number } => {
  if (entrance >= 1) return { x: 0, y: 0 };
  const order = clamp(relative + viewport / pitch / 2 + 2, 0, 16);
  const start = order * 0.018;
  const progress = easeOutCubic((entrance - start) / 0.52);
  const distance = 56 * (1 - progress);
  return { x: DEPTH_X * distance, y: DEPTH_Y * distance };
};

const COVER_PALETTES = [
  ['#6b4b3e', '#d9a47d'],
  ['#3f5568', '#8db3c7'],
  ['#4f5d48', '#a9bf92'],
  ['#67475c', '#caa0bc'],
  ['#705a35', '#d9bf85'],
];

const fallbackPalette = (title: string): [string, string] => {
  let hash = 0;
  for (let i = 0; i < title.length; i += 1) {
    hash = (hash * 31 + title.charCodeAt(i)) | 0;
  }
  return COVER_PALETTES[Math.abs(hash) % COVER_PALETTES.length] as [string, string];
};

const ArchiveShelf: React.FC<ArchiveShelfProps> = ({
  books,
  onSelect,
  sourceLabel,
  dark = false,
}) => {
  const rowRef = useRef<HTMLDivElement>(null);
  const gradientId = useId().replace(/:/g, '');
  const count = books.length;
  const [width, setWidth] = useState(360);
  const [pos, setPos] = useState(0);
  const [entrance, setEntrance] = useState(1);
  const posRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const entranceRafRef = useRef<number | null>(null);
  const dragRef = useRef({
    active: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    startPos: 0,
    lastX: 0,
    lastTime: 0,
    velocity: 0,
    moved: false,
    slot: null as number | null,
  });
  const suppressClickRef = useRef(false);

  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    const measure = () => {
      const next = Math.min(el.clientWidth || 360, MAX_VIEWPORT_WIDTH);
      if (next > 0) setWidth(next);
    };
    measure();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure);
      observer.observe(el);
    }
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  // Bring the books forward from the back, staggered along the shelf.
  useEffect(() => {
    if (count === 0) return;
    const reduce =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      setEntrance(1);
      return;
    }
    if (entranceRafRef.current) cancelAnimationFrame(entranceRafRef.current);
    const start = performance.now();
    setEntrance(0);
    const tick = (now: number) => {
      const next = clamp((now - start) / ENTRANCE_MS, 0, 1);
      setEntrance(next);
      if (next < 1) {
        entranceRafRef.current = requestAnimationFrame(tick);
      } else {
        entranceRafRef.current = null;
      }
    };
    entranceRafRef.current = requestAnimationFrame(tick);
    return () => {
      if (entranceRafRef.current) cancelAnimationFrame(entranceRafRef.current);
    };
  }, [count]);

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (entranceRafRef.current) cancelAnimationFrame(entranceRafRef.current);
    };
  }, []);

  const applyPos = useCallback((next: number) => {
    posRef.current = next;
    setPos(next);
  }, []);

  const animateTo = useCallback(
    (target: number, fromOverride?: number) => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      const from = fromOverride ?? posRef.current;
      const reduce =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduce || Math.abs(target - from) < 0.0005) {
        applyPos(target);
        rafRef.current = null;
        return;
      }
      const start = performance.now();
      const tick = (now: number) => {
        const t = clamp((now - start) / SNAP_MS, 0, 1);
        const next = from + (target - from) * easeOutBack(t);
        applyPos(next);
        if (t < 1) {
          rafRef.current = requestAnimationFrame(tick);
        } else {
          applyPos(target);
          rafRef.current = null;
        }
      };
      rafRef.current = requestAnimationFrame(tick);
    },
    [applyPos],
  );

  const step = useCallback(
    (delta: number) => {
      if (count < 2) return;
      const current = Math.round(posRef.current);
      const target = current + delta;
      animateTo(target, posRef.current);
    },
    [animateTo, count],
  );

  const bookAt = useCallback(
    (index: number): NovelDiscoveryBook => {
      const safe = ((index % count) + count) % count;
      return books[safe] as NovelDiscoveryBook;
    },
    [books, count],
  );

  const shelfWidth = Math.min(width, MAX_VIEWPORT_WIDTH);
  const spine = spineFor(shelfWidth);
  const pitch = pitchFor(shelfWidth);
  const cover = coverFor(shelfWidth);
  const height = bodyHeight(cover);
  const footprint = footprintFor(spine, cover);
  const pullDistance = pullDistanceFor(cover);
  const baseY = baseYFor(cover, height);
  const rowHeight = rowHeightFor(cover, height);
  const startX = shelfWidth / 2 - footprint / 2 + pullDistance * DEPTH_X;
  const range = Math.ceil(shelfWidth / (2 * pitch) + 3);
  const centerSlot = Math.floor(pos);
  const activeIndex = count > 0 ? ((Math.round(pos) % count) + count) % count : 0;
  const activeBook = count > 0 ? books[activeIndex] : null;

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (count === 0) return;
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const target = event.target as Element | null;
    const slotEl = target?.closest?.('[data-slot]');
    const slotValue = slotEl ? Number(slotEl.getAttribute('data-slot')) : null;
    dragRef.current = {
      active: true,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startPos: posRef.current,
      lastX: event.clientX,
      lastTime: performance.now(),
      velocity: 0,
      moved: false,
      slot: Number.isFinite(slotValue) ? slotValue : null,
    };
    suppressClickRef.current = false;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // ignore synthetic events
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag.active) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.abs(dx) > 6 && Math.abs(dx) >= Math.abs(dy)) {
      drag.moved = true;
    }
    if (!drag.moved) return;
    const now = performance.now();
    const dt = Math.max(1, now - drag.lastTime);
    drag.velocity = (event.clientX - drag.lastX) / dt;
    drag.lastX = event.clientX;
    drag.lastTime = now;
    applyPos(drag.startPos - dx / pitch);
  };

  const finishDrag = (event: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const drag = dragRef.current;
    if (!drag.active) return;
    drag.active = false;
    try {
      event.currentTarget.releasePointerCapture(drag.pointerId);
    } catch {
      // ignore
    }
    if (drag.moved) {
      suppressClickRef.current = true;
      const projected = posRef.current - drag.velocity * 0.14;
      const target = Math.round(projected + clamp(drag.velocity * 0.05, -0.6, 0.6));
      animateTo(target);
      return;
    }
    if (cancelled || count === 0) return;
    const slot = drag.slot;
    if (slot === null) return;
    const current = posRef.current;
    if (Math.abs(slot - current) < 0.08) {
      const book = books[((slot % count) + count) % count];
      if (book) onSelect(book);
    } else {
      animateTo(slot);
    }
  };

  const handleLabelClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (activeBook) onSelect(activeBook);
  };

  if (count === 0) return null;

  const slots: number[] = [];
  for (let i = centerSlot - range; i <= centerSlot + range + 1; i += 1) {
    slots.push(i);
  }

  const topFrom = dark ? '#3A3A3A' : '#E3DFD3';
  const topTo = dark ? '#2D2D2D' : '#FEFDF8';
  const topStroke = dark ? 'rgba(246,246,246,0.24)' : 'rgba(154,146,127,0.24)';
  const ink = dark ? '#F6F6F6' : '#8A806B';
  const coverBg = dark ? '#242424' : '#FEFDF8';
  const spineBg = dark ? '#2D2D2D' : '#F2F0E9';
  const coverInk = dark ? '#F6F6F6' : '#25241f';

  return (
    <div className='w-full'>
      <div
        className='relative mx-auto w-full touch-pan-y overflow-hidden select-none'
        style={{ maxWidth: MAX_VIEWPORT_WIDTH }}
      >
        <div
          ref={rowRef}
          className='relative w-full cursor-grab active:cursor-grabbing'
          style={{
            height: rowHeight,
            touchAction: 'pan-y',
            overflow: 'hidden',
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => finishDrag(e, false)}
          onPointerCancel={(e) => finishDrag(e, true)}
        >
          {/* Floor shadows under each solid, painted before the books. */}
          <svg
            className='pointer-events-none absolute inset-0 h-full w-full overflow-visible'
            aria-hidden='true'
          >
            {slots.map((slot) => {
              const relative = slot - pos;
              if (Math.abs(relative) > range + 2) return null;
              const rail = railYFor(relative);
              const assembly = assemblyOffset(relative, shelfWidth, pitch, entrance);
              const x = startX + relative * pitch + assembly.x;
              const y = baseY + height + rail + assembly.y;
              const depthX = cover * DEPTH_X;
              const depthY = cover * DEPTH_Y;
              const points = [
                [x, y],
                [x + spine, y + 1.4],
                [x + spine + depthX, y + 1.4 + depthY],
                [x + depthX, y + depthY],
                [x + depthX - 10, y + depthY + 10],
                [x - 10, y + 10],
              ]
                .map((p) => `${p[0]},${p[1]}`)
                .join(' ');
              return <polygon key={`floor-${slot}`} points={points} fill={ink} opacity={0.07} />;
            })}
          </svg>

          {slots.map((slot) => {
            const relative = slot - pos;
            if (Math.abs(relative) > range + 2) return null;
            const book = bookAt(slot);
            const number = ((slot % count) + count) % count;
            const rail = railYFor(relative);
            const weight = waveWeight(relative, entrance);
            const origin = originFor(cover, height, weight);
            const assembly = assemblyOffset(relative, shelfWidth, pitch, entrance);
            const x = startX + relative * pitch + assembly.x;
            const y = rail + assembly.y;
            const ox = x + origin.x;
            const oy = y + origin.y;
            const title = book.title || book.book_id || '未命名小说';
            const glyphs = Array.from(title);
            const spineGlyphs = [...glyphs.slice(0, 7), ...(glyphs.length > 7 ? ['…'] : [])];
            const coverUrl = (() => {
              const raw = (book.cover_url || '').trim();
              if (!raw) return '';
              return raw.startsWith('//') ? `https:${raw}` : raw;
            })();
            const [fallbackA, fallbackB] = fallbackPalette(title);
            const label = sourceLabel ? sourceLabel(book) : '';
            const coverX = ox + spine;
            const coverY = oy + spine * 0.1;
            const depthX = cover * DEPTH_X;
            const depthY = cover * DEPTH_Y;
            const topPoints = [
              [ox, oy],
              [ox + spine, oy + spine * 0.1],
              [ox + spine + depthX, oy + spine * 0.1 + depthY],
              [ox + depthX, oy + depthY],
            ]
              .map((p) => `${p[0]},${p[1]}`)
              .join(' ');

            return (
              <React.Fragment key={`book-${slot}`}>
                <div
                  data-slot={slot}
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    width: cover,
                    height,
                    boxSizing: 'border-box',
                    padding: '9px 10px 8px',
                    background: coverBg,
                    color: coverInk,
                    transformOrigin: '0 0',
                    transform: `matrix(${DEPTH_X}, ${DEPTH_Y}, 0, 1, ${coverX}, ${coverY})`,
                    display: 'flex',
                    flexDirection: 'column',
                    pointerEvents: 'auto',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 3,
                      fontSize: 7.5,
                      lineHeight: 1.1,
                      letterSpacing: 0.8,
                      fontWeight: 700,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <span>NO.{String(number + 1).padStart(3, '0')}</span>
                    {label && (
                      <span
                        style={{
                          padding: '1px 3px',
                          borderRadius: 3,
                          fontSize: 6.5,
                          letterSpacing: 0,
                          background: dark ? '#3A3A3A' : '#ECE7D9',
                          opacity: 0.9,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          maxWidth: 50,
                        }}
                      >
                        {label}
                      </span>
                    )}
                  </div>
                  <div
                    style={{
                      position: 'relative',
                      flex: 1,
                      minHeight: 0,
                      marginTop: 7,
                      overflow: 'hidden',
                      background: `linear-gradient(150deg, ${fallbackA}, ${fallbackB})`,
                    }}
                  >
                    {coverUrl ? (
                      <img
                        src={coverUrl}
                        alt={title}
                        draggable={false}
                        loading='lazy'
                        referrerPolicy='no-referrer'
                        style={{
                          display: 'block',
                          width: '100%',
                          height: '100%',
                          objectFit: 'cover',
                        }}
                      />
                    ) : (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: '100%',
                          height: '100%',
                          padding: '0 8px',
                          boxSizing: 'border-box',
                          textAlign: 'center',
                          color: 'rgba(255,255,255,0.92)',
                          fontSize: 11,
                          lineHeight: 1.35,
                          fontWeight: 700,
                          textShadow: '0 1px 2px rgba(0,0,0,0.25)',
                        }}
                      >
                        {title}
                      </div>
                    )}
                  </div>
                  <div
                    style={{
                      marginTop: 4,
                      textAlign: 'center',
                      fontSize: 6,
                      lineHeight: 1.2,
                      letterSpacing: 1.2,
                      opacity: 0.55,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                    }}
                  >
                    WK-{String(number + 1).padStart(5, '0')}
                  </div>
                </div>

                <svg
                  className='pointer-events-none absolute inset-0 h-full w-full overflow-visible'
                  aria-hidden='true'
                >
                  <defs>
                    <linearGradient
                      id={`${gradientId}-top-${slot}`}
                      x1='100%'
                      y1='0%'
                      x2='0%'
                      y2='100%'
                    >
                      <stop offset='0%' stopColor={topFrom} />
                      <stop offset='100%' stopColor={topTo} />
                    </linearGradient>
                  </defs>
                  <polygon
                    data-slot={slot}
                    points={topPoints}
                    fill={`url(#${gradientId}-top-${slot})`}
                    stroke={topStroke}
                    strokeWidth={0.4}
                    style={{ pointerEvents: 'auto' }}
                  />
                </svg>

                <div
                  data-slot={slot}
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    width: spine,
                    height,
                    boxSizing: 'border-box',
                    padding: '9px 1px 8px',
                    background: spineBg,
                    color: coverInk,
                    transformOrigin: '0 0',
                    transform: `matrix(1, 0.1, 0, 1, ${ox}, ${oy})`,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    overflow: 'hidden',
                    pointerEvents: 'auto',
                  }}
                >
                  <span
                    style={{ fontSize: 6.5, lineHeight: 1, fontWeight: 700, letterSpacing: 0.4 }}
                  >
                    {String(number + 1).padStart(2, '0')}
                  </span>
                  <span
                    style={{
                      flex: 1,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      marginTop: 6,
                      fontSize: 9,
                      lineHeight: 1.08,
                      fontWeight: 600,
                    }}
                  >
                    {spineGlyphs.map((glyph, idx) => (
                      <span key={idx}>{glyph}</span>
                    ))}
                  </span>
                  <span
                    style={{
                      width: 5,
                      height: 5,
                      borderRadius: '50%',
                      background: dark ? '#F6F6F6' : '#8C887A',
                      opacity: 0.5,
                    }}
                  />
                </div>
              </React.Fragment>
            );
          })}
        </div>
      </div>

      {activeBook && (
        <div className='px-3'>
          <button
            type='button'
            onClick={handleLabelClick}
            className='active:bg-base-200/60 flex w-full items-center gap-2 rounded-xl px-1 py-2 text-left transition-colors'
          >
            <span className='min-w-0 flex-1'>
              <span className='text-base-content block truncate text-[15px] font-bold leading-snug'>
                {activeBook.title || activeBook.book_id || '未命名小说'}
              </span>
              <span className='text-base-content/55 mt-0.5 block truncate text-[11px] leading-snug'>
                {[
                  (activeBook.author || '').trim() || '未知作者',
                  sourceLabel ? sourceLabel(activeBook) : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
            <span className='border-base-200 text-base-content/70 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border'>
              <MdChevronRight className='h-4 w-4' />
            </span>
          </button>
          {count > 1 && (
            <div className='flex items-center justify-end gap-1 pb-1'>
              <button
                type='button'
                aria-label='上一本'
                onClick={() => step(-1)}
                className='text-base-content/60 hover:text-base-content flex h-7 w-7 items-center justify-center rounded-full'
              >
                <MdChevronLeft className='h-4 w-4' />
              </button>
              <span className='text-base-content/50 font-mono text-[11px] tabular-nums'>
                {String(activeIndex + 1).padStart(2, '0')} / {String(count).padStart(2, '0')}
              </span>
              <button
                type='button'
                aria-label='下一本'
                onClick={() => step(1)}
                className='text-base-content/60 hover:text-base-content flex h-7 w-7 items-center justify-center rounded-full'
              >
                <MdChevronRight className='h-4 w-4' />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ArchiveShelf;
