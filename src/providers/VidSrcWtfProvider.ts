import { createEmbedProvider } from './BaseEmbedProvider';

/**
 * VidSrcWTF (https://vidsrc.wtf). A separate service from vidsrc.to: it takes
 * the TMDB id as a query parameter and serves its own CDN. Verified playing a
 * movie and a TV episode inside a cross-origin iframe on 2026-12-06.
 */
export const vidSrcWtfProvider = createEmbedProvider({
  id: 'vidwtf',
  name: 'VidSrcWTF',
  movieTemplate: 'https://vidsrc.wtf/api/1/movie/?id={id}',
  tvTemplate: 'https://vidsrc.wtf/api/1/tv/?id={id}&s={season}&e={episode}',
  resumeParam: null,
});