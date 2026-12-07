import type { Event, OpenedRecord } from '@planfully/shared';

/**
 * Every id that names the same event as the folded event (its aliases). The shared fold does not
 * export its alias index, so this rebuilds it the same way: puts are joined by a shared non-null
 * dedupe tag, a shared event id, or a compaction snapshot's `aliases`. Tombstone entries
 * (`attachment-removed:...`) are not ids and are skipped.
 */
export function aliasIndex(events: readonly Event[], opened: readonly OpenedRecord[]) {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r) ?? r;
    parent.set(x, r);
    return r;
  };
  const add = (x: string) => {
    if (!parent.has(x)) parent.set(x, x);
  };
  const union = (a: string, b: string) => {
    add(a);
    add(b);
    parent.set(find(a), find(b));
  };
  const byTag = new Map<string, string>();
  for (const r of opened) {
    if (r.body.kind !== 'put') continue;
    const id = r.body.event.id;
    add(id);
    if (r.dedupe) {
      const seen = byTag.get(r.dedupe);
      if (seen) union(seen, id);
      else byTag.set(r.dedupe, id);
    }
    for (const a of r.body.compaction?.aliases ?? []) {
      if (!a.startsWith('attachment-removed:')) union(id, a);
    }
  }
  const members = new Map<string, string[]>();
  for (const id of parent.keys()) {
    const root = find(id);
    members.set(root, [...(members.get(root) ?? []), id]);
  }
  const canonical = new Set(events.map((e) => e.id));
  return {
    /** The folded event an id (canonical or alias) names, if any. */
    resolve(id: string): Event | undefined {
      const direct = events.find((e) => e.id === id);
      if (direct) return direct;
      if (!parent.has(id)) return undefined;
      const group = members.get(find(id)) ?? [];
      const hit = group.find((g) => canonical.has(g));
      return events.find((e) => e.id === hit);
    },
    aliasesOf(e: Event): string[] {
      if (!parent.has(e.id)) return [];
      return (members.get(find(e.id)) ?? []).filter((g) => g !== e.id).sort();
    },
  };
}
