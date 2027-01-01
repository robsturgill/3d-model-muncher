import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";

/**
 * Models whose metadata file is damaged cannot appear in the grid, so say which
 * they are above it. Re-checked whenever the model list changes.
 */
export function ModelErrorsBanner({ models }: { models: unknown }) {
  const [errors, setErrors] = useState<Array<{ path: string; error: string }>>([]);

  useEffect(() => {
    let current = true;
    (async () => {
      try {
        const res = await fetch('/api/model-errors');
        const data = await res.json();
        if (current && Array.isArray(data.errors)) setErrors(data.errors);
      } catch { /* the list itself reports connection problems */ }
    })();
    return () => { current = false; };
  }, [models]);

  if (errors.length === 0) return null;
  return (
    <details
      className="px-4 py-2 border-b bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-200 text-sm"
      data-testid="model-errors-banner"
    >
      <summary className="cursor-pointer flex items-center gap-2">
        <AlertTriangle className="h-4 w-4" />
        {errors.length === 1
          ? '1 model is not shown because its metadata file is damaged'
          : `${errors.length} models are not shown because their metadata files are damaged`}
      </summary>
      <ul className="mt-1 max-h-40 overflow-auto text-xs break-all">
        {errors.map((e) => <li key={e.path}>{e.path}: {e.error}</li>)}
      </ul>
    </details>
  );
}
