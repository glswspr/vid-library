import { createEmbedProvider } from './BaseEmbedProvider';

/**
 * VidFast (https://vidfast.in). TMDB ids only. Verified playing a movie and a TV
 * episode inside a cross-origin iframe on 2026-12-06. `vidfast.pro` serves the
 * same player from the same CDN as a mirror; `.in` is the verified host.
 */
export const vidFastProvider = createEmbedProvider({
  id: 'vidfast',
  name: 'VidFast',
  movieTemplate: 'https://vidfast.in/movie/{id}',
  tvTemplate: 'https://vidfast.in/tv/{id}/{season}/{episode}',
  resumeParam: null,
});