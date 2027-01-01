import { useCallback, useEffect, useRef, useState } from "react";
import { FolderOpen, RefreshCw, RotateCcw, Search } from "lucide-react";
import { Button } from "../ui/button";
import { Progress } from "../ui/progress";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "../ui/alert-dialog";

interface FileProblem { path: string; error?: string; count?: number }
interface Groups { count: number; examples: Array<{ key: string; paths: string[] }> }
interface DryRunReport {
  total: number;
  toMigrate: number;
  imagesToMove: number;
  alreadyMigrated: number;
  noImages: number;
  brokenCount: number;
  broken: FileProblem[];
  badImageCount: number;
  badImages: FileProblem[];
  duplicateGroups: Groups;
  sameNameGroups: Groups;
  space: {
    ok: boolean;
    snapshotIsCopy: boolean;
    library: { required: number; free: number };
    backups: { required: number; free: number };
  };
}
interface Job {
  type: 'migrate' | 'rollback';
  state: 'running' | 'complete' | 'failed';
  phase: string;
  done: number;
  total: number;
  migrated: number;
  errorCount: number;
  errors: FileProblem[];
  message: string | null;
}
interface Snapshot {
  name: string;
  state: string;
  createdAt: string;
  converted: number;
  canUndo: boolean;
  interrupted: boolean;
  journalDamaged?: boolean;
}

const POLL_MS = 1000;

const formatBytes = (bytes: number) =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;

const PHASES: Record<string, string> = {
  checking: 'Checking the library',
  snapshot: 'Saving a copy of your metadata',
  converting: 'Moving pictures',
  restoring: 'Undoing',
};

async function request(url: string, init?: RequestInit) {
  const res = await fetch(url, init);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function ProblemList({ title, items, total }: { title: string; items: FileProblem[]; total: number }) {
  if (total === 0) return null;
  return (
    <details>
      <summary className="cursor-pointer text-destructive">{title}</summary>
      <ul className="mt-1 max-h-40 overflow-auto text-xs break-all">
        {items.map((item) => (
          <li key={item.path + (item.error ?? '')}>{item.path}{item.error ? `: ${item.error}` : ''}</li>
        ))}
        {total > items.length && <li>and {total - items.length} more</li>}
      </ul>
    </details>
  );
}

/** Settings > Backup: move inline pictures out of metadata files, and undo it. */
export function ImageMigrationPanel({ onLibraryChanged }: { onLibraryChanged?: () => void }) {
  const [report, setReport] = useState<DryRunReport | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [unreadableRuns, setUnreadableRuns] = useState<string[]>([]);
  const [busy, setBusy] = useState<'checking' | 'starting' | 'undoing' | null>(null);
  const [confirming, setConfirming] = useState<'convert' | 'undo' | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const wasRunning = useRef(false);
  const changed = useRef(onLibraryChanged);
  changed.current = onLibraryChanged;

  const refresh = useCallback(async () => {
    const data = await request('/api/migration/status');
    setJob(data.job);
    setSnapshots(data.snapshots ?? []);
    setUnreadableRuns(data.unreadableRuns ?? []);
    const running = data.job?.state === 'running';
    if (wasRunning.current && !running) {
      setReport(null);
      changed.current?.();
    }
    wasRunning.current = running;
  }, []);

  useEffect(() => {
    refresh().catch(() => { /* the buttons report errors when used */ });
  }, [refresh]);

  const running = job?.state === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => { refresh().catch(() => {}); }, POLL_MS);
    return () => clearInterval(timer);
  }, [running, refresh]);

  const act = async (kind: 'checking' | 'starting' | 'undoing', action: () => Promise<void>) => {
    setBusy(kind);
    setError('');
    setMessage('');
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const check = () => act('checking', async () => {
    setReport((await request('/api/migration/dry-run')).report);
    await refresh();
  });

  const convert = () => act('starting', async () => {
    const data = await request('/api/migration/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    });
    if (!data.started) setMessage('There is nothing to convert.');
    // Even a run that has already finished must update the page
    wasRunning.current = data.started;
    await refresh();
  });

  const undo = () => act('undoing', async () => {
    const data = await request('/api/migration/rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    });
    const notes = [`Put back ${data.restored} metadata file(s).`];
    if (data.changedSince?.length) {
      notes.push(`${data.changedSince.length} had been edited since converting; the edited versions are in data/backups/${data.keptIn}.`);
    }
    if (data.missing?.length) notes.push(`${data.missing.length} were not found and were skipped. Run Undo again if they come back.`);
    if (data.replaced?.length) notes.push(`${data.replaced.length} now belong to a different model file and were left as they are.`);
    if (data.errors?.length) notes.push(`${data.errors.length} could not be restored. Run Undo again.`);
    if (data.unusable?.length) notes.push(`${data.unusable.length} have a missing or damaged saved copy and were left as they are.`);
    if (data.untracked) notes.push(`${data.untracked} converted file(s) are no longer listed in the record of the conversion and were not undone; their copies are in data/backups/${data.snapshot}/files.`);
    setMessage(notes.join(' '));
    setReport(null);
    await refresh();
    changed.current?.();
  });

  const interrupted = snapshots.find((s) => s.interrupted);
  const undoable = snapshots.find((s) => s.canUndo);
  const canConvert = !!report && (report.toMigrate > 0 || (!!interrupted && interrupted.state !== 'rolling-back'));
  const locked = running || busy !== null;

  return (
    <div className="space-y-4" data-testid="image-migration">
      <div className="space-y-1">
        <h3 className="font-medium">Move Pictures Out of Metadata Files</h3>
        <p className="text-sm text-muted-foreground">
          Older libraries keep pictures inside each <code className="text-xs">munchie.json</code> file, which makes
          loading slow. Converting moves them to a <code className="text-xs">.munchie_media/</code> folder in your
          models directory. Check the library first; checking changes nothing.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button onClick={check} disabled={locked} variant="outline" className="gap-2" data-testid="migration-check-button">
          {busy === 'checking' ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
          {busy === 'checking' ? 'Checking...' : 'Check Library'}
        </Button>
        {canConvert && (
          <Button
            onClick={() => setConfirming('convert')}
            disabled={locked || !report.space.ok}
            className="gap-2"
            data-testid="migration-convert-button"
          >
            <FolderOpen className="h-4 w-4" />
            {interrupted ? 'Resume Conversion' : 'Convert'}
          </Button>
        )}
        {undoable && (
          <Button
            onClick={() => setConfirming('undo')}
            disabled={locked}
            variant="outline"
            className="gap-2"
            data-testid="migration-undo-button"
          >
            <RotateCcw className="h-4 w-4" />
            {busy === 'undoing' ? 'Undoing...' : 'Undo Conversion'}
          </Button>
        )}
      </div>

      {interrupted && !running && (
        <p className="text-sm text-destructive" data-testid="migration-interrupted">
          {interrupted.state === 'rolling-back'
            ? 'An undo did not finish. Press Undo Conversion again.'
            : 'A conversion did not finish. Check the library to resume it, or undo it.'}
        </p>
      )}

      {running && job && (
        <div className="space-y-1" data-testid="migration-progress">
          <p className="text-sm">
            {PHASES[job.phase] ?? job.phase}{job.total > 0 ? `: ${job.done} of ${job.total}` : ''}
          </p>
          <Progress value={job.total > 0 ? (job.done / job.total) * 100 : undefined} />
        </div>
      )}

      {report && !running && (
        <div className="space-y-1 text-sm" data-testid="migration-report">
          <p>
            <strong>{report.total}</strong> metadata files: <strong>{report.toMigrate}</strong> to convert
            ({report.imagesToMove} pictures), {report.alreadyMigrated} already converted, {report.noImages} without
            pictures{report.brokenCount > 0 ? `, ${report.brokenCount} damaged` : ''}.
          </p>
          <p className="text-muted-foreground">
            {report.duplicateGroups.count} group(s) of identical models and {report.sameNameGroups.count} shared
            file name(s). Each model keeps its own metadata.
          </p>
          <p className={report.space.ok ? 'text-muted-foreground' : 'text-destructive'}>
            Space needed: {formatBytes(report.space.library.required)} in the models folder
            ({formatBytes(report.space.library.free)} free)
            {report.space.snapshotIsCopy && <>
              , {formatBytes(report.space.backups.required)} in the data folder
              ({formatBytes(report.space.backups.free)} free)
            </>}
            {report.space.ok ? '.' : '. Free some space first.'}
          </p>
          <ProblemList
            title={`${report.brokenCount} damaged file(s) will be left as they are`}
            items={report.broken}
            total={report.brokenCount}
          />
          <ProblemList
            title={`${report.badImageCount} damaged picture(s) will stay inside their files`}
            items={report.badImages}
            total={report.badImages.length}
          />
        </div>
      )}

      {job && !running && job.type === 'migrate' && (
        <div className="text-sm" data-testid="migration-result">
          {job.state === 'failed'
            ? <p className="text-destructive">Conversion stopped: {job.message}. {job.migrated} file(s) were converted.</p>
            : <p>Converted {job.migrated} file(s).</p>}
          <ProblemList title={`${job.errorCount} problem(s)`} items={job.errors} total={job.errorCount} />
        </div>
      )}

      {message && <p className="text-sm" data-testid="migration-message">{message}</p>}
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}

      {(unreadableRuns.length > 0 || snapshots.some((s) => s.journalDamaged)) && (
        <p className="text-sm text-destructive" role="alert">
          The record of an earlier conversion is damaged ({[...unreadableRuns, ...snapshots.filter((s) => s.journalDamaged).map((s) => s.name)].join(', ')}),
          so it cannot be undone completely. The saved copies are still in data/backups/.
        </p>
      )}

      {snapshots.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Copies of your metadata from before each conversion are in <code>data/backups/</code>. The app never
          deletes them; keep them for at least 30 days.
        </p>
      )}

      <AlertDialog open={confirming !== null} onOpenChange={(open) => { if (!open) setConfirming(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirming === 'undo' ? 'Undo the conversion?' : 'Convert your library?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirming === 'undo'
                ? `The ${undoable?.converted ?? 0} converted metadata file(s) go back to how they were before. Changes you made to those models since then are removed from the library; a copy of each edited file is kept in data/backups/. Pictures are not deleted.`
                : 'This rewrites your metadata files. A copy of each is saved first, so you can undo it. Afterwards your pictures live in the .munchie_media folder inside your models directory: if you copy or back up your library yourself, include that folder. Older versions of the app cannot show converted pictures. Try it on a copy of your library first if you can.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              data-testid="migration-confirm-button"
              onClick={() => (confirming === 'undo' ? undo() : convert())}
            >
              {confirming === 'undo' ? 'Undo Conversion' : 'Convert'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
