/**
 * Scroll helpers shared between the "Scroll To Video" button
 * (VideoPlayer) and the ScrollManager in App.tsx.
 *
 * The player sits at the top of the detail page (title, description and
 * cast live below it), so both callers align the player's top edge just
 * below the sticky navbar instead of vertically centring it.
 */

const NAVBAR_HEIGHT = 64;

/**
 * Scroll the window so that `el`'s top edge sits directly below the
 * sticky navbar.
 */
export function scrollToElement(el: HTMLElement): void {
  const rect = el.getBoundingClientRect();
  const targetY = window.scrollY + rect.top - NAVBAR_HEIGHT;
  window.scrollTo({ top: Math.max(0, targetY), behavior: 'smooth' });
}

/**
 * Scroll to the whole player card (title chrome, server row and frame).
 * Uses `data-video-player-outer` so the server controls stay reachable
 * after an episode change scrolls the card to the top.
 */
export function scrollToVideoPlayer(): void {
  const el = document.querySelector('[data-video-player-outer]');
  if (!el) return;
  scrollToElement(el as HTMLElement);
}