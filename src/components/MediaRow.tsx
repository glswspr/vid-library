import { useRef, useMemo, memo, type ReactNode } from 'react';
import type { MediaItem } from '../types';
import { MediaCard } from './MediaCard';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { HOME_CARD_WIDTH } from './cardSize';

interface MediaRowProps {
  title: string;
  items: MediaItem[];
  icon?: ReactNode;
  emptyMessage?: string;
}

export const MediaRow = memo(function MediaRow({ title, items, icon, emptyMessage }: MediaRowProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);

  const scrollDir = (dir: 1 | -1) => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: 'smooth' });
  };

  const renderedItems = useMemo(() => items.map((item) => (
    <div key={item.id} className={`${HOME_CARD_WIDTH} shrink-0`}>
      <MediaCard item={item} />
    </div>
  )), [items]);

  return (
    <section className="mb-12">
      <div className="flex items-center justify-between gap-4 mb-4">
        <div className="flex items-center gap-2 min-w-0">
          {icon}
          <h2 className="text-xl font-bold text-white tracking-tight truncate">{title}</h2>
        </div>

        <div className="hidden sm:flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => scrollDir(-1)}
            aria-label={`Scroll ${title} left`}
            className="w-9 h-9 rounded-full bg-slate-800 border border-slate-700 text-slate-300 hover:border-cyan-500 hover:text-cyan-300 flex items-center justify-center transition-colors cursor-pointer"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={() => scrollDir(1)}
            aria-label={`Scroll ${title} right`}
            className="w-9 h-9 rounded-full bg-slate-800 border border-slate-700 text-slate-300 hover:border-cyan-500 hover:text-cyan-300 flex items-center justify-center transition-colors cursor-pointer"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="px-4 py-6 text-center text-slate-500 bg-slate-900/50 rounded-xl border border-slate-800/50">
          <p className="text-sm">{emptyMessage ?? 'Nothing here yet.'}</p>
        </div>
      ) : (
        <div className="relative">
          <div
            ref={scrollerRef}
            className="flex gap-3 overflow-x-auto pb-2 -mx-4 sm:-mx-6 lg:-mx-8 px-4 sm:px-6 lg:px-8 scroll-smooth [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {renderedItems}
          </div>
        </div>
      )}
    </section>
  );
});

export default memo(MediaRow);
