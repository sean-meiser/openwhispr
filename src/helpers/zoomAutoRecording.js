const { resolveMeetingChatBinaryPath, runNativeHelper } = require("./meetingParticipantNotifier");
const debugLogger = require("./debugLogger");

const POLL_INTERVAL_MS = 3000;
const REQUIRED_ABSENCE_CHECKS = 2;

function createZoomAutoRecording({
  platform = process.platform,
  resolveBinaryPath = () => resolveMeetingChatBinaryPath(platform),
  runHelper = runNativeHelper,
  logger = debugLogger,
  onStart,
  onEnd,
  now = Date.now,
  setInterval = global.setInterval,
  clearInterval = global.clearInterval,
} = {}) {
  let timer = null;
  let abortController = null;
  let busy = false;
  let handled = false;
  let consecutiveAbsenceChecks = 0;
  let lastObservation = null;
  let lastState = null;
  let generation = 0;

  async function poll() {
    if (busy || !abortController) return;
    busy = true;
    const current = generation;
    try {
      const binaryPath = resolveBinaryPath();
      const result = binaryPath
        ? await runHelper({
            binaryPath,
            args: ["--call-state", "--client", "zoom"],
            timeoutMs: 4500,
            signal: abortController.signal,
          })
        : null;
      if (current !== generation) return;
      const time = now();
      if (lastObservation !== null && time - lastObservation > 10_000) consecutiveAbsenceChecks = 0;
      lastObservation = time;
      const state =
        result?.code === 0 && !result.timedOut && !result.aborted
          ? (result.parsed?.state ?? "unknown")
          : "unknown";
      if (state !== lastState) {
        logger[state === "permission_denied" ? "warn" : "info"](
          "Zoom call detection state changed",
          { state },
          "meeting"
        );
        lastState = state;
      }
      if (state === "joined") {
        consecutiveAbsenceChecks = 0;
        if (!handled) {
          const started = await onStart();
          if (current === generation) handled = started !== false;
        }
      } else if (state === "not_in_meeting") {
        consecutiveAbsenceChecks += 1;
        if (consecutiveAbsenceChecks >= REQUIRED_ABSENCE_CHECKS && handled) {
          handled = false;
          await onEnd();
        }
      } else {
        consecutiveAbsenceChecks = 0;
      }
    } catch (error) {
      consecutiveAbsenceChecks = 0;
      logger.warn("Zoom call monitoring failed", { error: error.message }, "meeting");
    } finally {
      busy = false;
    }
  }

  return {
    poll,
    setEnabled(enabled) {
      if (enabled && platform === "darwin") {
        if (abortController) return;
        abortController = new AbortController();
        timer = setInterval(() => void poll(), POLL_INTERVAL_MS);
        timer?.unref?.();
        void poll();
      } else {
        this.stop();
      }
    },
    stop() {
      generation += 1;
      abortController?.abort();
      abortController = null;
      if (timer !== null) clearInterval(timer);
      timer = null;
      consecutiveAbsenceChecks = 0;
      lastObservation = null;
      lastState = null;
      handled = false;
    },
  };
}

module.exports = createZoomAutoRecording;
