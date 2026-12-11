import { useEffect, useState } from "react";

/**
 * A `useState` whose value survives a reload.
 *
 * The stored value is read after the first paint, not during it, so a server
 * render and the browser's first render still agree. `isValid` throws away a
 * stored value that no longer fits the page (a screen or page size that has
 * since been removed), and a blocked or full storage is ignored so the page
 * keeps working in private mode.
 *
 * The third return value turns true once the stored value has been read. Write
 * only after that, or the default of the first paint would overwrite what the
 * last visit saved.
 */
export function usePersistedState<T>(
  key: string,
  initial: T,
  isValid?: (value: unknown) => boolean,
) {
  const [value, setValue] = useState<T>(initial);
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw !== null) {
        const parsed: unknown = JSON.parse(raw);
        if (!isValid || isValid(parsed)) setValue(parsed as T);
      }
    } catch {
      // Unreadable or blocked storage: keep the default.
    }
    setRestored(true);
  }, [key]);

  useEffect(() => {
    if (!restored) return;
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Full or blocked storage: the page still works, it just will not remember.
    }
  }, [key, value, restored]);

  return [value, setValue, restored] as const;
}
