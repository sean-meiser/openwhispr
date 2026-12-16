// Files a finished meeting recording into Riff (the Riff dev server's
// /__proto/meeting endpoint writes the meeting doc and generates the summary).
// Scheduled from the recording stop path; when diarization is still pending the
// send waits — Riff dedupes on sessionId, so the first delivery must already
// carry the speaker-enriched transcript. The wait is bounded by the diarizing
// flag's own safety timeout, which flips the flag off through the same funnel
// this hooks.

interface PendingRiffExport {
  noteId: number;
  sessionId: string;
  startedAt: string;
  endedAt: string;
}

const pendingExports = new Map<string, PendingRiffExport>();
const diarizingNoteIds = new Set<string>();

export function markRiffExportDiarizing(noteId: number, active: boolean): void {
  const key = String(noteId);
  if (active) diarizingNoteIds.add(key);
  else diarizingNoteIds.delete(key);
}

export function scheduleRiffMeetingExport(export_: PendingRiffExport): void {
  const key = String(export_.noteId);
  pendingExports.set(key, export_);
  if (!diarizingNoteIds.has(key)) flushRiffMeetingExport(export_.noteId);
}

export function flushRiffMeetingExport(noteId: number | string): void {
  const key = String(noteId);
  const pending = pendingExports.get(key);
  if (!pending || diarizingNoteIds.has(key)) return;
  pendingExports.delete(key);
  void window.electronAPI
    ?.riffExportMeeting?.({
      noteId: pending.noteId,
      sessionId: pending.sessionId,
      startedAt: pending.startedAt,
      endedAt: pending.endedAt,
    })
    .catch(() => {
      // Main already logs the failure; nothing else to recover here.
    });
}
