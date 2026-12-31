// One microtask per effect batch; XYFlow itself schedules the single rAF.
export function createInternalsBatch(
  update: (ids: string[]) => void,
  enqueue: (flush: () => void) => void = queueMicrotask,
) {
  const dirty = new Map<string, object>();
  let pending = false;
  let generation = 0;
  return {
    mark(id: string) {
      const ticket = {};
      dirty.set(id, ticket);
      if (!pending) {
        pending = true;
        const scheduled = generation;
        enqueue(() => {
          if (scheduled !== generation) return;
          pending = false;
          const ids = [...dirty.keys()];
          dirty.clear();
          if (ids.length) update(ids);
        });
      }
      return () => {
        if (dirty.get(id) === ticket) dirty.delete(id);
      };
    },
    clear() {
      generation++;
      pending = false;
      dirty.clear();
    },
  };
}
