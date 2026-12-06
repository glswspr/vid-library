import { useEffect, useRef } from 'react';
import type { FC } from 'react';
import { ContinueWatching } from '../components/ContinueWatching';
import { MyList } from '../components/MyList';
import { Trending } from '../components/Trending';
import { HomeRows } from '../components/HomeRows';
import { NewEpisodes } from '../components/NewEpisodes';
import { useTvInitialFocus } from '../hooks/useTvInitialFocus';

/**
 * The catalog rows. Search lives in the navbar only, so a `?q=` link and the
 * search button behave the same on every page.
 */
export const HomePage: FC = () => {
  const mainRef = useRef<HTMLDivElement>(null);

  // TV: focus a primary action so the D-pad has a starting point.
  useTvInitialFocus(mainRef);

  useEffect(() => {
    document.title = 'VidLibrary — Watch movies & TV shows';
  }, []);

  return (
    <div ref={mainRef} className="max-w-[90rem] mx-auto px-4 sm:px-6 lg:px-8 pt-4 pb-8">
      <ContinueWatching />

      <NewEpisodes />

      <MyList />

      <Trending />

      <HomeRows />
    </div>
  );
};