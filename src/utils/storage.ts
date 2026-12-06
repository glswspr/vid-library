import type { MediaType, ProviderId, WatchlistItem, WatchProgress } from '../types';
import { PROGRESS_FLUSH_DELAY_MS, PROVIDER_MEMORY_MAX_ENTRIES } from '../constants';
import { PROVIDER_IDS, isProviderId } from '../providers/ids';

// Every storage operation is guarded against quota errors and serialization
// failures so the app degrades gracefully instead of crashing.

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    console.error(`Failed to write to localStorage key "${key}":`, e);
  }
}

const KEYS = {
  PROGRESS: 'vid_library_progress_v2',
  WATCHLIST: 'vid_library_watchlist_v1',
  PROVIDER_MEMORY: 'vid_library_provider_memory_v1',
  HEALTH: 'vid_library_server_health',
  AVAILABILITY: 'vid_library_provider_availability_v1',
};

// Embeds fall back in the order the user sets in Settings. When nothing is set,
// every live provider is tried, first to last, and a dead one costs one wasted
// click before the arrows or the automatic fallback move on.

export interface ServerHealth {
  success: number;
  failure: number;
  lastResult: 'success' | 'failure';
  lastUpdated: number;
}

function readServerHealth(): Record<string, ServerHealth> {
  return readJson<Record<string, ServerHealth>>(KEYS.HEALTH, {});
}

export function recordServerSuccess(provider: string): void {
  const map = readServerHealth();
  const prev = map[provider];
  map[provider] = {
    success: (prev?.success ?? 0) + 1,
    failure: prev?.failure ?? 0,
    lastResult: 'success',
    lastUpdated: Date.now(),
  };
  writeJson(KEYS.HEALTH, map);
  window.dispatchEvent(new Event('server-health-changed'));
}

export function recordServerFailure(provider: string): void {
  const map = readServerHealth();
  const prev = map[provider];
  map[provider] = {
    success: prev?.success ?? 0,
    failure: (prev?.failure ?? 0) + 1,
    lastResult: 'failure',
    lastUpdated: Date.now(),
  };
  writeJson(KEYS.HEALTH, map);
  window.dispatchEvent(new Event('server-health-changed'));
}

export function getServerHealth(provider: string): ServerHealth | null {
  return readServerHealth()[provider] ?? null;
}

// Remembers which embed server last worked for a given title so automatic
// fallback can try reliable servers first.
// (A client can't probe embed domains directly due to CORS, so we use the
// iframe's onLoad as a lightweight reachability signal instead.)

function readProviderMemory(): Record<string, ProviderId> {
  const parsed = readJson<Record<string, unknown>>(KEYS.PROVIDER_MEMORY, {});
  const out: Record<string, ProviderId> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (isProviderId(value)) out[key] = value;
  }
  return out;
}

/** Server order: exactly the user's list. The full list is used only when the
 *  user has removed every server, so there is still something to try.
 *  The arrows, the fallback chain and the "Server N" label all read this, so
 *  they can never disagree with Settings. */
export function getProviderFallbackOrder(preferred: ProviderId[] = []): ProviderId[] {
  const chosen = preferred.filter((id) => isProviderId(id));
  return chosen.length > 0 ? chosen : [...PROVIDER_IDS];
}

// Per-title server availability.
//
// A client cannot probe an embed host directly: CORS hides the response and
// the page answers 200 even when it has no stream. The signal instead comes
// from the player itself — a provider that reports "Content Not Found" is
// marked missing for that title, and real playback marks it available. Reads
// are one localStorage lookup, so opening a title costs no network time.

/** How long a recorded result is trusted before the server is tried again. */
const AVAILABILITY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Titles kept in the map; oldest drop first. */
const AVAILABILITY_MAX_TITLES = 400;

export type ProviderAvailability = 'ok' | 'missing';

interface AvailabilityEntry {
  state: ProviderAvailability;
  at: number;
}

type AvailabilityFile = Record<string, Record<string, AvailabilityEntry>>;

function availabilityKey(type: MediaType, id: string): string {
  return `${type}:${id}`;
}

function readAvailability(): AvailabilityFile {
  return readJson<AvailabilityFile>(KEYS.AVAILABILITY, {});
}

/** Latest timestamp in one title's entry, used for pruning. */
function newestAt(entry: Record<string, AvailabilityEntry>): number {
  let newest = 0;
  for (const value of Object.values(entry)) {
    if (value && typeof value.at === 'number' && value.at > newest) newest = value.at;
  }
  return newest;
}

/** Fresh (non-expired) availability for one title. */
export function getTitleAvailability(
  type: MediaType,
  id: string,
): Partial<Record<ProviderId, ProviderAvailability>> {
  const entry = readAvailability()[availabilityKey(type, id)];
  const out: Partial<Record<ProviderId, ProviderAvailability>> = {};
  if (!entry) return out;
  const now = Date.now();
  for (const [provider, value] of Object.entries(entry)) {
    if (!isProviderId(provider) || !value || typeof value.at !== 'number') continue;
    if (now - value.at > AVAILABILITY_TTL_MS) continue;
    out[provider] = value.state;
  }
  return out;
}

/**
 * Record what one server did for one title. Writing the same value twice in a
 * minute is ignored so a progress event every second cannot churn storage.
 */
export function recordTitleAvailability(
  type: MediaType,
  id: string,
  provider: ProviderId,
  state: ProviderAvailability,
): void {
  if (!isProviderId(provider)) return;
  const key = availabilityKey(type, id);
  const file = readAvailability();
  const existing = file[key]?.[provider];
  if (existing && existing.state === state && Date.now() - existing.at < 60_000) return;

  const entry = file[key] ?? {};
  entry[provider] = { state, at: Date.now() };
  file[key] = entry;

  const now = Date.now();
  for (const title of Object.keys(file)) {
    if (newestAt(file[title]) < now - AVAILABILITY_TTL_MS) delete file[title];
  }
  const keys = Object.keys(file);
  if (keys.length > AVAILABILITY_MAX_TITLES) {
    keys.sort((a, b) => newestAt(file[b]) - newestAt(file[a]));
    for (const drop of keys.slice(AVAILABILITY_MAX_TITLES)) delete file[drop];
  }

  writeJson(KEYS.AVAILABILITY, file);
  window.dispatchEvent(new Event('provider-availability-changed'));
}

/** Drop every recorded per-title result, so disabled servers are retried. */
export function clearTitleAvailability(): void {
  writeJson(KEYS.AVAILABILITY, {});
  window.dispatchEvent(new Event('provider-availability-changed'));
}

export function rememberProvider(mediaId: string, provider: ProviderId): void {
  const memory = readProviderMemory();
  memory[mediaId] = provider;
  const entries = Object.entries(memory);
  // Cap the map so it can't grow unboundedly.
  const trimmed = entries.length > PROVIDER_MEMORY_MAX_ENTRIES
    ? Object.fromEntries(entries.slice(entries.length - PROVIDER_MEMORY_MAX_ENTRIES))
    : memory;
  writeJson(KEYS.PROVIDER_MEMORY, trimmed);
}

export function getWatchlist(): WatchlistItem[] {
  const items = readJson<Record<string, WatchlistItem>>(KEYS.WATCHLIST, {});
  return Object.values(items).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function isInWatchlist(id: string): boolean {
  const items = readJson<Record<string, WatchlistItem>>(KEYS.WATCHLIST, {});
  return Boolean(items[id]);
}

/** Add/remove a title. Returns true if it is now in the watchlist. */
export function toggleWatchlist(
  item: Omit<WatchlistItem, 'updatedAt'>,
): boolean {
  const items = readJson<Record<string, WatchlistItem>>(KEYS.WATCHLIST, {});
  let added: boolean;
  if (items[item.id]) {
    delete items[item.id];
    added = false;
  } else {
    items[item.id] = { ...item, updatedAt: Date.now() };
    added = true;
  }
  writeJson(KEYS.WATCHLIST, items);
  window.dispatchEvent(new Event('watchlist-changed'));
  return added;
}

// --- Batched progress writes -------------------------------------------------
// Rapid PLAYER_EVENT messages during playback would otherwise re-serialize the
// whole progress map to localStorage several times per second. Instead, all
// progress mutations update an in-memory cache immediately (so reads stay
// consistent) and the actual write is coalesced: requestIdleCallback flushes
// when the main thread is free, with a hard 2-second cap via its timeout
// option (setTimeout fallback where requestIdleCallback is unavailable).
// A synchronous flush on page hide/close prevents losing buffered progress.

let progressCache: Record<string, WatchProgress> | null = null;
let progressFlushPending = false;
// Only pages that actually MUTATE progress may write it back. Without this
// flag, a read-only page (any home page that just renders Continue Watching)
// re-persisted its empty cache on pagehide, silently destroying entries
// written by another tab or before a reload.
let progressDirty = false;

function ensureProgressCache(): Record<string, WatchProgress> {
  if (progressCache === null) {
    progressCache = readJson<Record<string, WatchProgress>>(KEYS.PROGRESS, {});
  }
  return progressCache;
}

function writeProgressCacheNow(): void {
  progressFlushPending = false;
  if (progressCache !== null && progressDirty) {
    writeJson(KEYS.PROGRESS, progressCache);
    progressDirty = false;
  }
}

function scheduleProgressFlush(): void {
  if (progressFlushPending) return;
  progressFlushPending = true;
  const flush = () => {
    // A synchronous flush (page hide) or page lifecycle may have already run.
    if (!progressFlushPending) return;
    writeProgressCacheNow();
  };
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(flush, { timeout: PROGRESS_FLUSH_DELAY_MS });
  } else {
    setTimeout(flush, PROGRESS_FLUSH_DELAY_MS);
  }
}

function mutateProgress(fn: (items: Record<string, WatchProgress>) => void): void {
  const items = ensureProgressCache();
  fn(items);
  progressDirty = true;
  scheduleProgressFlush();
  notifyProgressChanged();
}

/**
 * Single source of truth for "watch history changed" notifications.
 * Consumers (Continue Watching, Watch History, Watch Stats) listen for this
 * event, so every write path through `mutateProgress` must emit it — including
 * `clearWatchHistory`, which previously bypassed the in-memory cache entirely.
 */
function notifyProgressChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event('watch-progress-updated'));
}

if (typeof window !== 'undefined') {
  const flushBufferedProgress = () => writeProgressCacheNow();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushBufferedProgress();
  });
  window.addEventListener('pagehide', flushBufferedProgress);
}

export function getAllWatchProgress(): WatchProgress[] {
  const items = ensureProgressCache();
  return Object.values(items).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getWatchProgress(id: string, season?: number, episode?: number): WatchProgress | null {
  const items = ensureProgressCache();
  const key = season && episode ? `${id}_s${season}e${episode}` : id;
  return items[key] || null;
}

export function saveWatchProgress(progress: WatchProgress): void {
  const key = progress.seasonNumber && progress.episodeNumber
    ? `${progress.id}_s${progress.seasonNumber}e${progress.episodeNumber}`
    : progress.id;

  mutateProgress((items) => {
    const existing = items[key];
    // Merge with the stored entry so backfilled metadata (genre, rating,
    // poster, title) survives partial updates from player events.
    const incomingTitle = progress.title;
    const shouldPreserveExistingTitle =
      !incomingTitle || incomingTitle === progress.id;
    items[key] = {
      ...existing,
      ...progress,
      title: shouldPreserveExistingTitle
        ? existing?.title ?? incomingTitle
        : incomingTitle,
      posterUrl: progress.posterUrl || existing?.posterUrl,
      rating: progress.rating || existing?.rating,
      genre: progress.genre || existing?.genre,
      updatedAt: Date.now()
    };
  });
}

/** Persist a resolved rating onto a stored watchlist item (no-op if it already has one). */
export function updateWatchlistRating(id: string, rating: string): void {
  const items = readJson<Record<string, WatchlistItem>>(KEYS.WATCHLIST, {});
  const item = items[id];
  if (!item || item.rating) return;
  item.rating = rating;
  writeJson(KEYS.WATCHLIST, items);
}

/** Persist a resolved rating onto a stored progress item (no-op if it already has one). */
export function updateProgressRating(
  id: string,
  rating: string,
  season?: number,
  episode?: number,
): void {
  const key = season && episode ? `${id}_s${season}e${episode}` : id;
  mutateProgress((items) => {
    const item = items[key];
    if (!item || item.rating) return;
    item.rating = rating;
  });
}

/** Persist a resolved poster onto a stored watchlist item (no-op if it already has one). */
export function updateWatchlistPoster(id: string, posterUrl: string): void {
  const items = readJson<Record<string, WatchlistItem>>(KEYS.WATCHLIST, {});
  const item = items[id];
  if (!item || item.posterUrl) return;
  item.posterUrl = posterUrl;
  writeJson(KEYS.WATCHLIST, items);
}

/** Persist a resolved poster onto a stored progress item (no-op if it already has one). */
export function updateProgressPoster(
  id: string,
  posterUrl: string,
  season?: number,
  episode?: number,
): void {
  const key = season && episode ? `${id}_s${season}e${episode}` : id;
  mutateProgress((items) => {
    const item = items[key];
    if (!item || item.posterUrl) return;
    item.posterUrl = posterUrl;
  });
}

/** Persist a resolved genre onto every stored progress entry of a title. */
export function updateProgressGenreForShow(id: string, genre: string): void {
  if (!genre) return;
  mutateProgress((items) => {
    for (const item of Object.values(items)) {
      if (item.id === id && !item.genre) item.genre = genre;
    }
  });
}

/** Persist a resolved title onto every stored progress entry of a title. */
export function updateProgressTitle(id: string, title: string): void {
  if (!title) return;
  mutateProgress((items) => {
    for (const item of Object.values(items)) {
      if (item.id === id && (!item.title || item.title === id)) {
        item.title = title;
      }
    }
  });
}

/** Remove a single watch progress entry by key. */
export function removeWatchProgress(id: string, season?: number, episode?: number): void {
  const key = season && episode ? `${id}_s${season}e${episode}` : id;
  mutateProgress((items) => {
    delete items[key];
  });
}

/**
 * Remove every watch progress entry for a title.
 * Continue Watching renders one card per show (the most recent episode), so
 * dismissing that card has to clear all of the show's episode entries —
 * otherwise the next remaining episode is picked back up on reload and the
 * show reappears in the list.
 */
export function removeShowWatchProgress(id: string): void {
  mutateProgress((items) => {
    for (const [key, item] of Object.entries(items)) {
      if (item.id === id) delete items[key];
    }
  });
}

export function clearWatchHistory(): void {
  progressCache = {};
  progressDirty = true;
  writeProgressCacheNow();
  writeJson(KEYS.PROVIDER_MEMORY, {});
  notifyProgressChanged();
}

/** Mark an episode as fully watched (completed=true, progress=duration). */
export function markEpisodeWatched(progress: Omit<WatchProgress, 'completed' | 'updatedAt'>): void {
  const key = progress.seasonNumber && progress.episodeNumber
    ? `${progress.id}_s${progress.seasonNumber}e${progress.episodeNumber}`
    : progress.id;
  mutateProgress((items) => {
    const existing = items[key];
    items[key] = {
      ...existing,
      ...progress,
      posterUrl: progress.posterUrl || existing?.posterUrl,
      rating: progress.rating || existing?.rating,
      genre: progress.genre || existing?.genre,
      completed: true,
      progress: progress.duration,
      updatedAt: Date.now(),
    };
  });
}

/** Mark an episode as unwatched (remove progress entry). */
export function markEpisodeUnwatched(id: string, season?: number, episode?: number): void {
  const key = season && episode ? `${id}_s${season}e${episode}` : id;
  mutateProgress((items) => {
    delete items[key];
  });
}
