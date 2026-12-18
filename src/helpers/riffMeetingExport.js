// Files a finished meeting recording into Riff: POSTs the user's notes and the
// transcript to the Riff dev server's /__proto/meeting endpoint, which writes
// the meeting doc into knowledge/Meetings/ and generates the summary itself.
// Fire-and-forget from the renderer's stop path; a Riff server that isn't
// running just logs here and the note keeps everything it had.

const {
  mergeSegments,
  normalizeSegmentTimestamps,
  resolveSpeaker,
} = require("./transcriptFormatter");
const debugLogger = require("./debugLogger");

const DEFAULT_URL = "http://localhost:5173/__proto/meeting";
const TIMEOUT_MS = 15000;

function riffUrl() {
  const url = process.env.OPENWHISPR_RIFF_URL;
  return typeof url === "string" && url.trim() ? url.trim() : DEFAULT_URL;
}

// Riff files turns as `**Speaker** (H:MM:SS): text` paragraphs.
function formatTimestamp(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function formatTranscript(note) {
  let segments;
  try {
    segments = JSON.parse(note.transcript);
  } catch {
    return typeof note.transcript === "string" ? note.transcript.trim() : "";
  }
  if (!Array.isArray(segments) || segments.length === 0) return "";
  const merged = mergeSegments(normalizeSegmentTimestamps(segments, note));
  return merged
    .filter((seg) => typeof seg.text === "string" && seg.text.trim())
    .map(
      (seg) =>
        `**${resolveSpeaker(seg, {})}** (${formatTimestamp(seg.timestamp)}): ${seg.text.trim()}`
    )
    .join("\n\n");
}

async function exportMeetingToRiff(databaseManager, payload) {
  const noteId = Number(payload?.noteId);
  if (!Number.isInteger(noteId) || noteId <= 0) return { success: false, error: "Invalid noteId" };
  const sessionId = String(payload?.sessionId || "");
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(sessionId))
    return { success: false, error: "Invalid sessionId" };
  const startedAt = Date.parse(payload?.startedAt);
  const endedAt = Date.parse(payload?.endedAt);
  if (Number.isNaN(startedAt) || Number.isNaN(endedAt)) {
    return { success: false, error: "Invalid timestamps" };
  }

  const note = databaseManager.getNote(noteId);
  if (!note) return { success: false, error: "Note not found" };

  const body = {
    sessionId,
    startedAt: new Date(startedAt).toISOString(),
    endedAt: new Date(endedAt).toISOString(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    notes: typeof note.content === "string" ? note.content : "",
    transcript: formatTranscript(note),
  };

  try {
    const response = await fetch(riffUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    if (!response.ok) {
      debugLogger.error(`Riff meeting export failed (${response.status})`, {
        noteId,
        body: text.slice(0, 300),
      });
      return { success: false, error: `Riff answered ${response.status}` };
    }
    debugLogger.info("Meeting exported to Riff", { noteId, path: text });
    return { success: true, path: text };
  } catch (error) {
    debugLogger.warn("Riff meeting export unreachable", { noteId, error: error.message });
    return { success: false, error: error.message };
  }
}

module.exports = { exportMeetingToRiff };
