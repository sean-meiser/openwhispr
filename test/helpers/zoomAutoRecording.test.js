const test = require("node:test");
const assert = require("node:assert/strict");
const createZoomAutoRecording = require("../../src/helpers/zoomAutoRecording");

function harness(overrides = {}) {
  let time = 0;
  let state = "unknown";
  let starts = 0;
  let ends = 0;
  let callback;
  const monitor = createZoomAutoRecording({
    platform: "darwin",
    resolveBinaryPath: () => "/helper",
    runHelper: async () => ({ code: 0, parsed: { state } }),
    logger: { info() {}, warn() {} },
    now: () => time,
    setInterval: (fn) => {
      callback = fn;
      return 1;
    },
    clearInterval: () => {
      callback = null;
    },
    onStart: () => {
      starts += 1;
      return true;
    },
    onEnd: () => {
      ends += 1;
    },
    ...overrides,
  });
  return {
    monitor,
    starts: () => starts,
    ends: () => ends,
    running: () => Boolean(callback),
    async tick(nextState, ms = 3000) {
      state = nextState;
      time += ms;
      await monitor.poll();
    },
    async enable() {
      monitor.setEnabled(true);
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

test("only a confirmed joined Zoom call starts recording, once per call", async () => {
  const h = harness();
  await h.enable();
  for (const state of ["not_in_meeting", "lobby", "unknown", "permission_denied"]) {
    await h.tick(state);
  }
  assert.equal(h.starts(), 0);
  await h.tick("joined");
  await h.tick("joined");
  assert.equal(h.starts(), 1);
  await h.tick("not_in_meeting");
  assert.equal(h.ends(), 0);
  await h.tick("not_in_meeting");
  assert.equal(h.ends(), 1);
  await h.tick("joined");
  assert.equal(h.starts(), 2);
  h.monitor.stop();
});

test("permission denial is logged once and granting access rechecks the current call", async () => {
  const logs = [];
  const h = harness({
    logger: {
      info: (_message, data) => logs.push({ level: "info", ...data }),
      warn: (_message, data) => logs.push({ level: "warn", ...data }),
    },
  });
  await h.enable();
  await h.tick("permission_denied");
  await h.tick("permission_denied");
  assert.equal(h.starts(), 0);
  await h.tick("joined");
  assert.equal(h.starts(), 1);
  assert.deepEqual(logs, [
    { level: "info", state: "unknown" },
    { level: "warn", state: "permission_denied" },
    { level: "info", state: "joined" },
  ]);
  h.monitor.stop();
});

test("mute and device changes cannot end a call; temporary window transitions reset the dwell", async () => {
  const h = harness();
  await h.enable();
  await h.tick("joined");
  for (let i = 0; i < 100; i++) await h.tick("joined");
  await h.tick("not_in_meeting");
  await h.tick("joined");
  await h.tick("not_in_meeting");
  assert.equal(h.ends(), 0);
  assert.equal(h.starts(), 1);
  h.monitor.stop();
});

test("permission loss, helper failures, and ambiguous windows never accumulate stop evidence", async () => {
  const h = harness();
  await h.enable();
  await h.tick("joined");
  for (const state of ["unknown", "permission_denied", "ambiguous", "lobby", undefined]) {
    await h.tick("not_in_meeting");
    await h.tick(state);
  }
  assert.equal(h.ends(), 0);
  h.monitor.stop();
});

test("sleep does not count toward the call-ended dwell", async () => {
  const h = harness();
  await h.enable();
  await h.tick("joined");
  await h.tick("not_in_meeting");
  await h.tick("not_in_meeting", 120_000);
  assert.equal(h.ends(), 0);
  await h.tick("not_in_meeting");
  assert.equal(h.ends(), 1);
  h.monitor.stop();
});

test("busy recording gates can defer a start without losing the call", async () => {
  let attempts = 0;
  const h = harness({ onStart: () => ++attempts > 1 });
  await h.enable();
  await h.tick("joined");
  await h.tick("joined");
  await h.tick("joined");
  assert.equal(attempts, 2);
  h.monitor.stop();
});

test("disabled and unsupported platforms never probe", async () => {
  let probes = 0;
  const h = harness({
    platform: "linux",
    runHelper: () => {
      probes += 1;
    },
  });
  await h.enable();
  await h.tick("joined");
  assert.equal(probes, 0);
  assert.equal(h.running(), false);
});

test("stopping discards an in-flight observation", async () => {
  let finish;
  const h = harness({
    runHelper: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  await h.enable();
  h.monitor.stop();
  finish({ code: 0, parsed: { state: "joined" } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.starts(), 0);
});
