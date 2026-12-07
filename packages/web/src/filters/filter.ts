import { useMemo } from 'react';
import {
  EVENT_TYPES,
  filterEvents,
  joinSigned,
  splitSigned,
  type Event,
  type EventType,
  type Filter,
} from '@planfully/shared';
import {
  booleanCodec,
  dateCodec,
  stringCodec,
  stringListCodec,
  useQueryState,
} from '../lib/queryState';
import { useTrip } from '../trip/store';

const LEGACY_TRANSIT = ['flight', 'train', 'bus', 'ferry', 'car'];

/** `type` URL value: includes plain, excludes with a leading '-' (e.g. `lodging,-dining`). */
type TypeSel = { include: EventType[]; exclude: EventType[] };
type WhoSel = { include: string[]; exclude: string[] };
const validType = (t: string): t is EventType => (EVENT_TYPES as readonly string[]).includes(t);
const uniq = <T>(l: T[]) => l.filter((t, i, a) => a.indexOf(t) === i);
const typesCodec = {
  parse: (raw: string): TypeSel | undefined => {
    const list = stringListCodec.parse(raw);
    if (!list) return undefined;
    const { include, exclude } = splitSigned(list);
    // Old URLs filter by flight/train/bus/ferry/car; those types were merged into transit.
    const map = (l: string[]) =>
      uniq(l.map((t) => (LEGACY_TRANSIT.includes(t) ? 'transit' : t)).filter(validType));
    const inc = map(include);
    return { include: inc, exclude: map(exclude).filter((t) => !inc.includes(t)) };
  },
  serialize: (v: TypeSel) => stringListCodec.serialize(joinSigned(v.include, v.exclude)),
};
const whoCodec = {
  parse: (raw: string): WhoSel | undefined => {
    const list = stringListCodec.parse(raw);
    return list ? splitSigned(list) : undefined;
  },
  serialize: (v: WhoSel) => stringListCodec.serialize(joinSigned(v.include, v.exclude)),
};

export type FilterApi = {
  filter: Filter;
  setFilter: (patch: Partial<Filter>) => void;
  clear: () => void;
};

const NO_TYPES: TypeSel = { include: [], exclude: [] };
const NO_WHO: WhoSel = { include: [], exclude: [] };
// Filter edits replace the history entry instead of stacking one per keystroke.
const R = { replace: true };

/** Filter state bound to the URL query (q, type, from, to, who, cancelled), plus setters. */
export function useFilterState(): FilterApi {
  const [q, setQ] = useQueryState('q', stringCodec, '', R);
  const [typeSel, setTypes] = useQueryState('type', typesCodec, NO_TYPES, R);
  const [from, setFrom] = useQueryState('from', dateCodec, '', R);
  const [to, setTo] = useQueryState('to', dateCodec, '', R);
  const [whoSel, setWho] = useQueryState('who', whoCodec, NO_WHO, R);
  const [cancelled, setCancelled] = useQueryState('cancelled', booleanCodec, false, R);

  // The codecs return fresh arrays each render, so key the memo on their contents.
  const typesKey = joinSigned(typeSel.include, typeSel.exclude).join(',');
  const whoKey = joinSigned(whoSel.include, whoSel.exclude).join(',');
  const filter = useMemo<Filter>(() => {
    let f = from || undefined;
    let t = to || undefined;
    if (f && t && f > t) [f, t] = [t, f];
    return {
      q,
      types: typeSel.include,
      excludeTypes: typeSel.exclude,
      from: f,
      to: t,
      who: whoSel.include,
      excludeWho: whoSel.exclude,
      cancelled,
    };
  }, [q, typesKey, from, to, whoKey, cancelled]);
  const setFilter = (patch: Partial<Filter>) => {
    if (patch.q !== undefined) setQ(patch.q);
    if (patch.types !== undefined || patch.excludeTypes !== undefined)
      setTypes({
        include: patch.types ?? typeSel.include,
        exclude: patch.excludeTypes ?? typeSel.exclude,
      });
    if ('from' in patch) setFrom(patch.from ?? '');
    if ('to' in patch) setTo(patch.to ?? '');
    if (patch.who !== undefined || patch.excludeWho !== undefined)
      setWho({
        include: patch.who ?? whoSel.include,
        exclude: patch.excludeWho ?? whoSel.exclude,
      });
    if (patch.cancelled !== undefined) setCancelled(patch.cancelled);
  };
  const clear = () =>
    setFilter({
      q: '',
      types: [],
      excludeTypes: [],
      from: undefined,
      to: undefined,
      who: [],
      excludeWho: [],
      cancelled: false,
    });
  return { filter, setFilter, clear };
}

export function useFilter(): Filter {
  return useFilterState().filter;
}

export function useFilteredEvents(): Event[] {
  const events = useTrip((s) => s.events);
  const filter = useFilter();
  return useMemo(() => filterEvents(events, filter), [events, filter]);
}

/** The `who` URL value as include / exclude lists, for components that read it directly. */
export function useWhoSelection(): { include: string[]; exclude: string[] } {
  const { filter } = useFilterState();
  return { include: filter.who, exclude: filter.excludeWho ?? [] };
}
