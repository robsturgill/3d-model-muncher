import { useCallback, useEffect, useRef, useState } from 'react';

interface Loaded<T> {
  url: string | null;
  data: T | null;
}

/**
 * GET a JSON resource and reload it on demand. While a new URL loads, the
 * previous data stays (`url` says which request it answers), and an answer that
 * arrives after a newer request was made is dropped.
 *
 * A null URL pauses loading. With `discardOnPause` the data is forgotten too,
 * for lists that must not be acted on once stale.
 */
export function useJson<T>(url: string | null, { discardOnPause = false } = {}) {
  const [loaded, setLoaded] = useState<Loaded<T>>({ url: null, data: null });
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const urlRef = useRef(url);
  urlRef.current = url;
  const latest = useRef(0);

  /** Fetch the current URL again. Resolves false if that failed. */
  const reload = useCallback(async (): Promise<boolean> => {
    const target = urlRef.current;
    if (!target) return true;
    const request = ++latest.current;
    try {
      const response = await fetch(target);
      if (!response.ok) throw new Error(`${target} answered ${response.status}`);
      const data = (await response.json()) as T;
      if (request === latest.current) {
        setLoaded({ url: target, data });
        setFailedUrl(null);
      }
      return true;
    } catch (error) {
      console.error('Failed to load', target, error);
      if (request === latest.current) setFailedUrl(target);
      return false;
    }
  }, []);

  useEffect(() => {
    if (url) {
      void reload();
    } else if (discardOnPause) {
      latest.current++;
      setLoaded({ url: null, data: null });
    }
  }, [url, reload, discardOnPause]);

  /** Change the loaded data in place, without a request. */
  const update = useCallback((change: (data: T) => T) => {
    setLoaded(current => (current.data === null ? current : { url: current.url, data: change(current.data) }));
  }, []);

  const failed = url !== null && failedUrl === url;
  return {
    data: loaded.data,
    /** True when `data` answers the current URL */
    isCurrent: loaded.url === url,
    loading: url !== null && loaded.url !== url && !failed,
    failed,
    reload,
    update,
  };
}
