import { describe, it, expect, beforeEach } from 'vitest';
import { getProviderFallbackOrder, getTitleAvailability, recordTitleAvailability } from './storage';
import { PROVIDER_IDS } from '../providers/ids';

const AVAILABILITY_KEY = 'vid_library_provider_availability_v1';

describe('per-title server availability', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('starts empty for a title nobody has played', () => {
    expect(getTitleAvailability('movie', '550')).toEqual({});
  });

  it('remembers a server that reported the title as missing', () => {
    recordTitleAvailability('movie', '550', 'vidzee', 'missing');
    expect(getTitleAvailability('movie', '550')).toEqual({ vidzee: 'missing' });
  });

  it('lets a later successful play clear an earlier miss', () => {
    recordTitleAvailability('movie', '550', 'vidzee', 'missing');
    recordTitleAvailability('movie', '550', 'vidzee', 'ok');
    expect(getTitleAvailability('movie', '550')).toEqual({ vidzee: 'ok' });
  });

  it('keeps titles apart by media type', () => {
    recordTitleAvailability('movie', '550', 'vidzee', 'missing');
    expect(getTitleAvailability('tv', '550')).toEqual({});
  });

  it('ignores results older than a week', () => {
    localStorage.setItem(
      AVAILABILITY_KEY,
      JSON.stringify({
        'movie:550': { vidzee: { state: 'missing', at: Date.now() - 8 * 24 * 60 * 60 * 1000 } },
      }),
    );
    expect(getTitleAvailability('movie', '550')).toEqual({});
  });
});

describe('getProviderFallbackOrder', () => {
  it('follows the user order exactly', () => {
    expect(getProviderFallbackOrder(['vixsrc', 'vidprime'])).toEqual(['vixsrc', 'vidprime']);
  });

  it('does not add servers the user removed from the order', () => {
    expect(getProviderFallbackOrder(['vidprime'])).toEqual(['vidprime']);
  });

  it('ignores ids of servers that no longer exist', () => {
    expect(getProviderFallbackOrder(['streamx' as never, 'vidprime'])).toEqual(['vidprime']);
  });

  it('uses the full live list when the order is empty', () => {
    const order = getProviderFallbackOrder([]);
    expect(order).toEqual(PROVIDER_IDS);
    expect(order[0]).toBe('vidprime');
  });
});
