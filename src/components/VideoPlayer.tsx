import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type { FC, ReactNode } from 'react';
import type { MediaItem } from '../types';
import { getProvider, PROVIDERS } from '../providers';
import {
  getProviderFallbackOrder,
  rememberProvider,
  saveWatchProgress,
  getWatchProgress,
  recordServerSuccess,
  recordServerFailure,
  getTitleAvailability,
  recordTitleAvailability,
} from '../utils/storage';
import type { ProviderAvailability } from '../utils/storage';
import { useSettings } from '../hooks/useSettings';
import {
  resolveDefaultProvider,
  setShowDefaultProvider,
  removeShowDefaultProvider,
} from '../utils/settings';
import { AlertTriangle, RefreshCw, ChevronLeft, ChevronRight, ChevronDown, ChevronUp, Check, Maximize, Minimize, Crosshair, Pin } from 'lucide-react';
import type { ProviderId } from '../types';
import { IFRAME_LOAD_TIMEOUT } from '../constants';
import { scrollToElement } from '../utils/scroll';
import EndOfContentOverlay from './EndOfContentOverlay';
import { DownloadMenu } from './DownloadMenu';

interface VideoPlayerProps {
  media: MediaItem;
  season?: number;
  episode?: number;
  /** True when a further episode exists, so the end card offers "Next episode". */
  hasNextEpisode?: boolean;
  onAutoNext?: () => void;
  /** Compact navigation rendered at the top of the left rail. */
  leadingAction?: ReactNode;
  /** Compact page action rendered at the top of the right rail. */
  trailingAction?: ReactNode;
}

/**
 * Display names come from the provider registry itself, so adding a server in
 * `src/providers` never needs a second edit here.
 */
const PROVIDER_NAMES = Object.fromEntries(
  Object.entries(PROVIDERS).map(([id, provider]) => [id, provider.name]),
) as Record<ProviderId, string>;

/** The player box is always 16:9; the sizing effect quotes it every resize. */
const IFRAME_ASPECT_RATIO = 16 / 9;

export const VideoPlayer: FC<VideoPlayerProps> = ({ media, season, episode, hasNextEpisode, onAutoNext, leadingAction, trailingAction }) => {
  const [settings] = useSettings();
  const [providerId, setProviderId] = useState<ProviderId>(() => resolveDefaultProvider(media.id));
  const [hasError, setHasError] = useState<boolean>(false);
  const [isIframeLoaded, setIsIframeLoaded] = useState<boolean>(false);
  const [ended, setEnded] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [reloadNonce, setReloadNonce] = useState<number>(0);
  // Derived from settings rather than mirrored in state: resetting a pin in
  // Settings must clear it here too, and `useSettings` re-reads on change.
  const pinned = Boolean(settings.showDefaultProviders[media.id]);

  const [containerWidth, setContainerWidth] = useState<string>('100%');
  const [containerHeight, setContainerHeight] = useState<string>('');

  useEffect(() => {
    const updateContainerSize = () => {
      const outerEl = document.querySelector('[data-video-player-outer]');
      const columnEl = document.querySelector('[data-video-player-column]');
      const compactEl = document.querySelector('[data-video-player-compact]');
      const navbarHeight = 64;
      const outerRect = outerEl?.getBoundingClientRect();

      // The card starts directly under the navbar. While the page is scrolled
      // the frame must still fit one viewport, so never measure a top edge
      // above the navbar.
      const top = Math.max(navbarHeight, outerRect?.top ?? navbarHeight) + 8;
      // The compact control row sits under the frame on narrow screens only.
      const compactHeight = compactEl instanceof HTMLElement && compactEl.offsetHeight > 0
        ? compactEl.offsetHeight + 8
        : 0;

      const availableHeight = Math.max(200, window.innerHeight - top - 24 - compactHeight);
      // The column already excludes the side rails when they are shown.
      const columnWidth = columnEl instanceof HTMLElement ? columnEl.clientWidth : 0;
      const fallbackWidth = outerRect ? outerRect.width - 24 : window.innerWidth - 48;
      const maxWidth = Math.max(200, columnWidth || fallbackWidth);

      let width: number;
      let height: number;
      if (maxWidth / availableHeight > IFRAME_ASPECT_RATIO) {
        height = availableHeight;
        width = height * IFRAME_ASPECT_RATIO;
      } else {
        width = maxWidth;
        height = width / IFRAME_ASPECT_RATIO;
      }
      setContainerWidth(`${Math.round(width)}px`);
      setContainerHeight(`${Math.round(height)}px`);
    };
    updateContainerSize();
    // The first paint can be measured before a scrollbar or the compact
    // control row has settled, which would leave the frame a few pixels too
    // wide. Re-measure on the next frame and whenever the column changes size.
    const raf = requestAnimationFrame(updateContainerSize);
    const column = document.querySelector('[data-video-player-column]');
    const observer = column instanceof HTMLElement ? new ResizeObserver(updateContainerSize) : null;
    observer?.observe(column as HTMLElement);
    window.addEventListener('resize', updateContainerSize);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
      window.removeEventListener('resize', updateContainerSize);
    };
  }, []);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const serverMenuRef = useRef<HTMLDivElement>(null);
  const compactMenuRef = useRef<HTMLDivElement>(null);
  const manualOverrideRef = useRef(false);
  const overrideForIdRef = useRef<string>(media.id);
  const autoFallbackCountRef = useRef(0);
  // Last availability write, so a progress event every second does not touch
  // localStorage again.
  const recordedAvailabilityRef = useRef('');
  // The server arrows walk the user's order, so the label and the arrows can
  // never disagree with Settings.
  const serverOrder = useMemo(
    () => getProviderFallbackOrder(settings.preferredProviders),
    [settings.preferredProviders],
  );
  const currentServerIndex = Math.max(0, serverOrder.indexOf(providerId));
  const currentServerLabel = `Server ${currentServerIndex + 1}`;
  const [serverMenuOpen, setServerMenuOpen] = useState(false);

  // Servers known not to have this title. Read once from localStorage when the
  // title mounts, so it costs no network time; the player updates it live as
  // providers answer. Expired entries are simply absent.
  const [availability, setAvailability] = useState<
    Partial<Record<ProviderId, ProviderAvailability>>
  >(() => getTitleAvailability(media.type, media.id));

  useEffect(() => {
    setAvailability(getTitleAvailability(media.type, media.id));
  }, [media.id, media.type]);

  useEffect(() => {
    const refresh = () => setAvailability(getTitleAvailability(media.type, media.id));
    window.addEventListener('provider-availability-changed', refresh);
    return () => window.removeEventListener('provider-availability-changed', refresh);
  }, [media.id, media.type]);

  const missingProviders = new Set<ProviderId>(
    Object.entries(availability)
      .filter(([, state]) => state === 'missing')
      .map(([id]) => id as ProviderId),
  );
  const usableOrder = serverOrder.filter((id) => !missingProviders.has(id));
  // When every server is marked missing the map is stale or the title is new
  // to all of them, so keep the full list selectable instead of dead-ending.
  const playableOrder = usableOrder.length > 0 ? usableOrder : serverOrder;

  useEffect(() => {
    if (!serverMenuOpen) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      const insideRail = serverMenuRef.current?.contains(target);
      const insideCompact = compactMenuRef.current?.contains(target);
      if (!insideRail && !insideCompact) {
        setServerMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setServerMenuOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [serverMenuOpen]);

  useEffect(() => {
    setHasError(false);
    setIsIframeLoaded(false);
    setEnded(false);
    autoFallbackCountRef.current = 0;
    // A manual server choice belongs to one title. Moving to another title has
    // to start from that title's own default, or a per-show pin could never
    // take effect.
    if (overrideForIdRef.current !== media.id) {
      overrideForIdRef.current = media.id;
      manualOverrideRef.current = false;
    }
    if (!manualOverrideRef.current) {
      const preferred = resolveDefaultProvider(media.id);
      const known = getTitleAvailability(media.type, media.id);
      // A pinned or default server that this title lacks would open on an
      // empty frame; start on the first server that is not known to be missing.
      if (known[preferred] === 'missing') {
        const usable = serverOrder.filter((id) => known[id] !== 'missing');
        setProviderId(usable.length > 0 ? usable[0] : preferred);
      } else {
        setProviderId(preferred);
      }
    }
  }, [media.id, media.tmdbId, media.type, season, episode, serverOrder]);

  const handleProviderChange = useCallback((newProvider: ProviderId, rememberForShow = true) => {
    manualOverrideRef.current = true;
    setProviderId(newProvider);
    // Keep an existing pin pointing at the server the user just chose.
    if (rememberForShow && pinned) {
      setShowDefaultProvider(media.id, newProvider, media.title);
    }
    setHasError(false);
    setIsIframeLoaded(false);
    setEnded(false);
  }, [media.id, media.title, pinned]);

  const togglePin = useCallback(() => {
    if (pinned) {
      removeShowDefaultProvider(media.id);
      return;
    }
    setShowDefaultProvider(media.id, providerId, media.title);
  }, [pinned, media.id, media.title, providerId]);

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current;
    if (!el || !document.fullscreenEnabled) return;
    if (!document.fullscreenElement) {
      el.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }, []);

  const handleScrollToVideo = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const card = el.closest('[data-video-player-outer]');
    scrollToElement((card instanceof HTMLElement ? card : el));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'f' && e.key !== 'F') return;
      // Ctrl/Cmd/Alt+F are browser shortcuts (e.g. Ctrl+F = find).
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }
      // Don't hijack F while a modal / dropdown owns the screen.
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      e.preventDefault();
      toggleFullscreen();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleFullscreen]);

  useEffect(() => {
    const onChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const cycleServer = (dir: 1 | -1) => {
    const idx = playableOrder.indexOf(providerId);
    const next = playableOrder[(idx + dir + playableOrder.length) % playableOrder.length];
    autoFallbackCountRef.current = 0;
    handleProviderChange(next);
  };

  const handleMessage = useCallback((event: MessageEvent) => {
    // The embeds are third-party frames that also serve ads. Two guards keep
    // those frames from writing forged entries into watch history or forcing
    // provider switches:
    //  1. the message must originate from the player iframe itself, and
    //  2. the payload must match the documented PLAYER_EVENT protocol
    //     (PROVIDERS.md) or the provider "content not found" error signal.
    // The old code accepted any {timestamp|progress|duration|season|episode}
    // object from any origin, which was unauthenticated write access.
    const contentWindow = iframeRef.current?.contentWindow;
    if (!contentWindow || event.source !== contentWindow) return;

    let data = event.data;
    if (typeof data === 'string') {
      try { data = JSON.parse(data); } catch { return; }
    }
    if (!data || typeof data !== 'object') return;

    const payload = data as Record<string, unknown>;
    // VidLink and VixSrc wrap their fields in `data`; anything that posts a
    // bare event object lands at the top level.
    const pl = (typeof payload.data === 'object' && payload.data !== null
      ? payload.data as Record<string, unknown>
      : payload);

    const num = (v: unknown): number | null =>
      typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;

    const rawProgress = num(pl.player_progress) ?? num(pl.currentTime) ?? num(pl.timestamp) ?? num(pl.progress);
    const rawDuration = num(pl.player_duration) ?? num(pl.duration);
    const status = typeof pl.player_status === 'string' ? pl.player_status : undefined;
    const eventName = typeof pl.event === 'string' ? pl.event : undefined;

    const isPlayerEvent = payload.type === 'PLAYER_EVENT' || eventName === 'playing';
    const isErrorSignal =
      payload.error === 'Content Not Found' ||
      payload.status === 404 ||
      (typeof payload.message === 'string' && payload.message.includes('Content Not Found'));
    if (!isPlayerEvent && !isErrorSignal && rawProgress === null) return;

    // A provider that proves it has this title is remembered as available, and
    // one that reports Content Not Found is disabled in the server list for it.
    const availabilityState: ProviderAvailability = isErrorSignal ? 'missing' : 'ok';
    const availabilityWrite = `${media.id}:${providerId}:${availabilityState}`;
    if (recordedAvailabilityRef.current !== availabilityWrite) {
      recordedAvailabilityRef.current = availabilityWrite;
      recordTitleAvailability(media.type, media.id, providerId, availabilityState);
    }

    if (rawProgress !== null && rawProgress > 0) {
      saveWatchProgress({
        id: media.id,
        title: media.title,
        type: media.type,
        posterUrl: media.posterUrl,
        // Always attribute to the episode the user is watching, never to a
        // season/episode number supplied by the untrusted payload.
        seasonNumber: season,
        episodeNumber: episode,
        progress: rawProgress,
        duration: rawDuration ?? 0,
        completed: status === 'completed',
        updatedAt: Date.now(),
      });
    }

    if (status === 'completed' || eventName === 'ended' || payload.ended === true) {
      setEnded(true);
      // Navigation happens on this page, not inside the embed, so the
      // provider's "autoplay next" capability (false for every provider)
      // must not gate it — otherwise the setting could never work.
      if (settings.autoplayNext && onAutoNext) {
        setTimeout(() => onAutoNext(), 1500);
      }
      return;
    }

    if (isErrorSignal) {
      recordServerFailure(providerId);
      const fallbackOrder = getProviderFallbackOrder(settings.preferredProviders);
      const known = getTitleAvailability(media.type, media.id);
      const usable = fallbackOrder.filter((id) => known[id] !== 'missing');
      const pool = usable.length > 0 ? usable : fallbackOrder;
      if (autoFallbackCountRef.current < pool.length) {
        autoFallbackCountRef.current += 1;
        const current = pool.indexOf(providerId);
        const next = pool[(current + 1) % pool.length];
        if (next !== providerId) {
          // Automatic fallback is not a user choice — never persist it as
          // this show's default server.
          handleProviderChange(next, false);
          return;
        }
      }
      setHasError(true);
    }
  }, [media, season, episode, providerId, handleProviderChange, settings.autoplayNext, settings.preferredProviders, onAutoNext]);

  useEffect(() => {
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [handleMessage]);

  const iframeKey = `${providerId}|${media.id}|${season}|${episode}|${reloadNonce}`;
  const [embedUrl, setEmbedUrl] = useState<string>('');

  /**
   * Build the embed URL. Every live provider takes a numeric TMDB id and
   * resolves an IMDB id itself, so the player passes the best id it has and
   * lets the provider finish the job.
   */
  useEffect(() => {
    let cancelled = false;
    const saved = getWatchProgress(media.id, season, episode);

    const result = getProvider(providerId).getEmbedUrl({
      id: media.tmdbId || media.imdbId || media.id,
      type: media.type,
      season,
      episode,
      resumeAt: saved && saved.progress > 0 ? saved.progress : 0,
      autoplay: false,
    });
    if (result instanceof Promise) {
      result.then((url) => { if (!cancelled) setEmbedUrl(url); });
    } else {
      setEmbedUrl(result);
    }
    return () => { cancelled = true; };
  }, [providerId, media.id, media.imdbId, media.tmdbId, media.type, season, episode]);

  useEffect(() => {
    if (!isIframeLoaded) {
      const t = setTimeout(() => setIsIframeLoaded(true), IFRAME_LOAD_TIMEOUT);
      return () => clearTimeout(t);
    }
  }, [isIframeLoaded, iframeKey]);

  const handleReplay = useCallback(() => {
    setEnded(false);
    setIsIframeLoaded(false);
    // The embed owns playback state, so replay must remount the iframe —
    // clearing `ended` alone leaves the finished video on screen.
    setReloadNonce((n) => n + 1);
  }, []);

  const renderServerMenu = (className: string) => {
    if (!serverMenuOpen) return null;
    return (
      <div
        role="menu"
        className={`absolute z-30 max-h-[60vh] overflow-y-auto rounded-xl bg-slate-800 border border-slate-700 shadow-2xl py-1 ${className}`}
      >
        {serverOrder.map((id, index) => {
          const isMissing = missingProviders.has(id);
          // If nothing is playable the list is stale, so keep every row
          // clickable rather than trapping the user with no server.
          const isDisabled = isMissing && usableOrder.length > 0;
          return (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={id === providerId}
              aria-disabled={isDisabled || undefined}
              disabled={isDisabled}
              title={isMissing ? 'This server does not have this title' : undefined}
              onClick={() => {
                if (isDisabled) return;
                if (id !== providerId) handleProviderChange(id);
                setServerMenuOpen(false);
              }}
              className={`w-full flex items-center gap-3 px-3 py-2.5 text-left text-sm ${
                isDisabled
                  ? 'text-slate-500 opacity-50 cursor-not-allowed'
                  : id === providerId
                    ? 'bg-cyan-500/15 text-cyan-300 cursor-pointer'
                    : 'text-slate-200 hover:bg-slate-700/60 cursor-pointer'
              }`}
            >
              <span className="text-xs text-slate-500 w-14 shrink-0">Server {index + 1}</span>
              <span className="font-semibold">{PROVIDER_NAMES[id]}</span>
              {isMissing && (
                <span className="ml-auto text-[10px] uppercase tracking-wide text-slate-500">
                  Not available
                </span>
              )}
              {!isMissing && id === providerId && <Check className="w-4 h-4 ml-auto" />}
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div data-video-player-outer className="w-full bg-slate-900 rounded-2xl border border-slate-800 p-2 sm:p-3 shadow-2xl">
      <div className="flex items-stretch gap-2 sm:gap-3">
        {/* Left rail: page navigation, then the server picker. */}
        <div className="hidden lg:flex w-12 xl:w-14 shrink-0 flex-col items-center gap-2">
          {leadingAction}
          <span className="h-px w-6 bg-slate-800" aria-hidden="true" />
          <div className="relative flex flex-col items-center gap-2" ref={serverMenuRef}>
            <button
              type="button"
              onClick={() => cycleServer(-1)}
              aria-label="Previous server"
              title="Previous server"
              className="w-11 h-11 shrink-0 rounded-xl bg-slate-800 text-slate-300 border border-slate-700 hover:text-white hover:border-slate-600 flex items-center justify-center cursor-pointer"
            >
              <ChevronUp className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => setServerMenuOpen((o) => !o)}
              aria-label="Choose server"
              aria-haspopup="menu"
              aria-expanded={serverMenuOpen}
              title={`${currentServerLabel}: ${PROVIDER_NAMES[providerId]}`}
              className="w-11 h-11 shrink-0 rounded-xl bg-slate-800 text-slate-200 border border-slate-700 hover:border-slate-600 flex flex-col items-center justify-center cursor-pointer"
            >
              <span className="text-[11px] font-bold leading-none">{currentServerIndex + 1}</span>
              <ChevronDown className={`w-3.5 h-3.5 mt-0.5 text-slate-400 transition-transform ${serverMenuOpen ? 'rotate-180' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => cycleServer(1)}
              aria-label="Next server"
              title="Next server"
              className="w-11 h-11 shrink-0 rounded-xl bg-slate-800 text-slate-300 border border-slate-700 hover:text-white hover:border-slate-600 flex items-center justify-center cursor-pointer"
            >
              <ChevronDown className="w-5 h-5" />
            </button>

            {renderServerMenu('left-full top-0 ml-2 w-64')}
          </div>
        </div>

        {/* Center column: the frame itself, plus controls on narrow screens. */}
        <div data-video-player-column className="flex-1 min-w-0 flex flex-col items-center">
          <div ref={containerRef} onDoubleClick={toggleFullscreen} data-video-player-inner className="relative bg-slate-950 rounded-xl overflow-hidden border border-slate-800 mx-auto" style={{ width: containerWidth, height: containerHeight }}>
        {hasError ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-slate-950/95 z-20">
            <div className="w-12 h-12 rounded-full bg-rose-500/10 text-rose-400 flex items-center justify-center mb-3 border border-rose-500/20">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-white mb-1">Video unavailable</h3>
            <p className="text-xs text-slate-400 max-w-sm mb-4">Could not load this video.</p>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  const fallbackOrder = getProviderFallbackOrder(settings.preferredProviders);
                  const current = fallbackOrder.indexOf(providerId);
                  handleProviderChange(fallbackOrder[(current + 1) % fallbackOrder.length]);
                }}
                className="px-5 py-2.5 bg-cyan-500 text-slate-950 rounded-xl font-bold text-sm cursor-pointer"
              >
                Try other server
              </button>
              <button
                type="button"
                onClick={() => {
                  setHasError(false);
                  setIsIframeLoaded(false);
                  setReloadNonce((n) => n + 1);
                }}
                className="px-5 py-2.5 bg-slate-800 text-slate-300 rounded-xl font-bold text-sm cursor-pointer"
              >
                Retry
              </button>
            </div>
          </div>
        ) : (
          <>
            {(!isIframeLoaded || !embedUrl) && (
              <div className="absolute inset-0 flex items-center justify-center bg-slate-950 z-10">
                <div className="flex items-center gap-2 text-slate-400 text-sm">
                  <RefreshCw className="w-4 h-4 animate-spin text-cyan-400" />
                  <span>Loading {getProvider(providerId).name}...</span>
                </div>
              </div>
            )}

            {ended && (
              <EndOfContentOverlay
                mediaType={media.type}
                canGoNext={!!hasNextEpisode}
                onReplay={handleReplay}
                onNext={onAutoNext}
              />
            )}

            {/* No iframe until the URL exists: `src=""` makes the browser
                re-request the current page. The spinner covers the gap. */}
            {embedUrl && (
              <iframe
                ref={iframeRef}
                key={iframeKey}
                src={embedUrl}
                className="w-full h-full border-0"
                title={`${getProvider(providerId).name} player for ${media.title}`}
                referrerPolicy="origin"
                allow="autoplay; fullscreen; encrypted-media"
                allowFullScreen
                onLoad={() => {
                  setIsIframeLoaded(true);
                  rememberProvider(media.id, providerId);
                  recordServerSuccess(providerId);
                }}
                onError={() => {
                  recordServerFailure(providerId);
                  const fallbackOrder = getProviderFallbackOrder(settings.preferredProviders);
                  if (fallbackOrder.length > 1) {
                    const current = fallbackOrder.indexOf(providerId);
                    const next = fallbackOrder[(current + 1) % fallbackOrder.length];
                    if (next !== providerId && autoFallbackCountRef.current < fallbackOrder.length) {
                      autoFallbackCountRef.current += 1;
                      handleProviderChange(next, false);
                      return;
                    }
                  }
                  setHasError(true);
                }}
              />
            )}
          </>
        )}
          </div>

          {/* Narrow screens have no side gutters, so the same controls sit in
              two compact rows under the frame. */}
          <div data-video-player-compact className="lg:hidden mt-2 w-full flex flex-col gap-2">
            <div className="flex items-center gap-1.5">
              {leadingAction}
              <div className="relative flex items-center gap-1.5 flex-1 min-w-0" ref={compactMenuRef}>
                <button
                  type="button"
                  onClick={() => cycleServer(-1)}
                  aria-label="Previous server"
                  className="w-10 h-11 shrink-0 rounded-xl bg-slate-800 text-slate-300 border border-slate-700 hover:text-white hover:border-slate-600 flex items-center justify-center cursor-pointer"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>

                <button
                  type="button"
                  onClick={() => setServerMenuOpen((o) => !o)}
                  aria-label="Choose server"
                  aria-haspopup="menu"
                  aria-expanded={serverMenuOpen}
                  className="flex-1 min-w-0 flex items-center justify-center gap-2 h-11 px-3 rounded-xl bg-slate-800 text-slate-200 border border-slate-700 hover:border-slate-600 font-bold text-sm cursor-pointer"
                >
                  <span className="truncate">{currentServerLabel}</span>
                  <span className="text-xs text-cyan-400 font-medium truncate hidden sm:inline">{PROVIDER_NAMES[providerId]}</span>
                  <ChevronDown className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${serverMenuOpen ? 'rotate-180' : ''}`} />
                </button>

                <button
                  type="button"
                  onClick={() => cycleServer(1)}
                  aria-label="Next server"
                  className="w-10 h-11 shrink-0 rounded-xl bg-slate-800 text-slate-300 border border-slate-700 hover:text-white hover:border-slate-600 flex items-center justify-center cursor-pointer"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>

                {renderServerMenu('left-0 right-0 top-full mt-1.5 w-full')}
              </div>
              {trailingAction}
            </div>

            <div className="flex items-center justify-center gap-1.5">
              <button
                type="button"
                onClick={togglePin}
                aria-label={pinned ? 'Unpin server for this show' : 'Always use this server for this show'}
                aria-pressed={pinned}
                title={pinned ? 'Unpin server for this show' : 'Always use this server for this show'}
                className={`w-10 h-11 shrink-0 rounded-xl border flex items-center justify-center cursor-pointer transition-colors ${
                  pinned
                    ? 'bg-cyan-500/15 border-cyan-500 text-cyan-300'
                    : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-white hover:border-slate-600'
                }`}
              >
                {pinned ? <Pin className="w-4 h-4 fill-current" /> : <Pin className="w-4 h-4" />}
              </button>

              <DownloadMenu media={media} type={media.type} season={season} episode={episode} />

              <button
                type="button"
                onClick={toggleFullscreen}
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                className="w-10 h-11 shrink-0 rounded-xl bg-slate-800 text-slate-300 border border-slate-700 hover:text-white hover:border-slate-600 flex items-center justify-center cursor-pointer"
              >
                {isFullscreen ? <Minimize className="w-5 h-5" /> : <Maximize className="w-5 h-5" />}
              </button>

              <button
                type="button"
                onClick={handleScrollToVideo}
                aria-label="Scroll to video"
                className="w-10 h-11 shrink-0 rounded-xl bg-slate-800 text-slate-300 border border-slate-700 hover:text-white hover:border-slate-600 flex items-center justify-center cursor-pointer"
              >
                <Crosshair className="w-5 h-5" />
              </button>
            </div>
          </div>
        </div>

        {/* Right rail: page action, then the player controls. */}
        <div className="hidden lg:flex w-12 xl:w-14 shrink-0 flex-col items-center gap-2">
          {trailingAction}
          <span className="h-px w-6 bg-slate-800" aria-hidden="true" />
          <button
            type="button"
            onClick={togglePin}
            aria-label={pinned ? 'Unpin server for this show' : 'Always use this server for this show'}
            aria-pressed={pinned}
            title={pinned ? 'Unpin server for this show' : 'Always use this server for this show'}
            className={`w-11 h-11 shrink-0 rounded-xl border flex items-center justify-center cursor-pointer transition-colors ${
              pinned
                ? 'bg-cyan-500/15 border-cyan-500 text-cyan-300'
                : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-white hover:border-slate-600'
            }`}
          >
            {pinned ? <Pin className="w-4 h-4 fill-current" /> : <Pin className="w-4 h-4" />}
          </button>

          <DownloadMenu media={media} type={media.type} season={season} episode={episode} />

          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            title={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            className="w-11 h-11 shrink-0 rounded-xl bg-slate-800 text-slate-300 border border-slate-700 hover:text-white hover:border-slate-600 flex items-center justify-center cursor-pointer"
          >
            {isFullscreen ? <Minimize className="w-5 h-5" /> : <Maximize className="w-5 h-5" />}
          </button>

          <button
            type="button"
            onClick={handleScrollToVideo}
            aria-label="Scroll to video"
            title="Scroll to video"
            className="w-11 h-11 shrink-0 rounded-xl bg-slate-800 text-slate-300 border border-slate-700 hover:text-white hover:border-slate-600 flex items-center justify-center cursor-pointer"
          >
            <Crosshair className="w-5 h-5" />
          </button>
        </div>
      </div>
    </div>
  );
};
