import { useEffect, useState } from "react";
import { RefreshCw, AlertCircle } from "lucide-react";
import { Button } from "./ui/button";
import { Progress } from "./ui/progress";
import { ScrollArea } from "./ui/scroll-area";

/** Rendering thousands of rows would stall the browser; the count is always exact. */
const LISTED_FAILURES = 200;

export interface BulkSaveStatus {
  running: boolean;
  cancelRequested: boolean;
  total: number;
  saved: number;
  /** Saves that failed in the current run. */
  failed: { id: string; name: string; path: string; reason: string }[];
  failedCount: number;
  /** Models still to be saved once a run has ended (failed or never sent). */
  remaining: number;
  /** Saves aborted by Cancel or a timeout: the server may have written them anyway. */
  unanswered: number;
  /** The run saves generated pictures, not an edit of the whole selection. */
  generatedImages?: boolean;
}

interface BulkSaveProgressProps {
  status: BulkSaveStatus;
  onCancel: () => void;
  onRetry: () => void;
  onClose: () => void;
}

export function BulkSaveProgress({ status, onCancel, onRetry, onClose }: BulkSaveProgressProps) {
  const { running, cancelRequested, total, saved, failed, failedCount, remaining, unanswered } = status;
  const done = saved + failedCount;
  const unsent = remaining - failedCount;

  const heading = running
    ? `Saving ${done} of ${total}`
    : remaining === 0
      ? `Saved ${saved} of ${total}`
      : unsent > 0
        ? `Stopped. Saved ${saved} of ${total}, ${remaining} not saved`
        : `Saved ${saved} of ${total}, ${failedCount} failed`;

  // Screen readers hear the start, each further tenth and the end, not every save.
  // Filled in after mounting: a live region that appears with its text is often not read.
  const tenth = total ? Math.min(9, Math.floor((done / total) * 10)) : 0;
  const message = !running
    ? `Saving finished. ${heading}`
    : tenth === 0 ? `Saving ${total} models` : `Saving: ${tenth * 10}% done`;
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => setAnnouncement(message), [message]);

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-4 px-6 pb-6">
      <p role="status" className="sr-only">{announcement}</p>
      <h3 className="font-semibold text-lg text-card-foreground flex items-center gap-2">
        {running
          ? <RefreshCw className="h-5 w-5 animate-spin" />
          : remaining > 0 && <AlertCircle className="h-5 w-5 text-destructive" />}
        {heading}
      </h3>
      <Progress aria-label="Bulk save progress" value={total ? (done / total) * 100 : 0} />

      {running && (
        <p className="text-sm text-muted-foreground">
          Keep this tab open until saving finishes.
          {failedCount > 0 && ` ${failedCount} failed so far.`}
        </p>
      )}
      {!running && unsent > 0 && failedCount > 0 && (
        <p className="text-sm text-muted-foreground">{failedCount} of those failed.</p>
      )}
      {!running && unanswered > 0 && (
        <p className="text-sm text-muted-foreground">
          {unanswered === 1 ? '1 save was' : `${unanswered} saves were`} stopped before the server answered and may
          still have been written. Saving {unanswered === 1 ? 'it' : 'them'} again is safe.
        </p>
      )}

      <div className="flex justify-end gap-2">
        {running ? (
          <Button variant="destructive" onClick={onCancel} disabled={cancelRequested}>
            {cancelRequested ? 'Cancelling...' : 'Cancel'}
          </Button>
        ) : remaining > 0 && (
          <>
            <Button variant="outline" onClick={onClose} data-testid="bulk-save-close">Close</Button>
            <Button onClick={onRetry}>
              {unsent > 0 ? `Save remaining (${remaining})` : `Retry failed (${remaining})`}
            </Button>
          </>
        )}
      </div>

      {!running && failed.length > 0 && (
        <ScrollArea className="flex-1 min-h-0 border border-border rounded-md">
          <ul className="p-3 space-y-2">
            {failed.slice(0, LISTED_FAILURES).map((failure) => (
              <li key={failure.id} className="text-sm">
                <div className="font-medium break-words">{failure.name}</div>
                <div className="text-xs text-muted-foreground break-all">{failure.path}</div>
                <div className="text-muted-foreground break-words">{failure.reason}</div>
              </li>
            ))}
            {failed.length > LISTED_FAILURES && (
              <li className="text-sm text-muted-foreground">and {failed.length - LISTED_FAILURES} more</li>
            )}
          </ul>
        </ScrollArea>
      )}
    </div>
  );
}
