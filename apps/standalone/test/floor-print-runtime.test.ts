import { describe, expect, it, vi } from "vitest";

import {
  createPrintRuntime,
  PRINT_SEND_LIMIT_MS,
  type StartTimer,
} from "../src/floor/print/print-runtime.js";
import type {
  HardwareApi,
  PrintResult,
  PrintTarget,
  WindowsPrinting,
} from "../src/hardware/hardware.js";

const ZEBRA: PrintTarget = { kind: "tcp", host: "192.168.1.50", port: 9100 };
const ZEBRA_AGAIN: PrintTarget = { kind: "tcp", host: "192.168.1.50.", port: 9100 };
const TSC: PrintTarget = { kind: "serial", port: "COM4", baud: 9600 };
const USB = { kind: "usb", printer: "Цех" } satisfies PrintTarget;
const BYTES = new Uint8Array([0x5e, 0x58, 0x41]);

/** Timers the test fires by hand: nothing here waits for real time. */
function manualTimers() {
  const timers: { ms: number; fire: () => void; live: boolean }[] = [];
  const startTimer: StartTimer = (ms, fire) => {
    const timer = { ms, fire, live: true };
    timers.push(timer);
    return () => {
      timer.live = false;
    };
  };
  return {
    startTimer,
    timers,
    /** Fires every timer still running, as if the limit ran out now. */
    expire: () => {
      for (const timer of timers.filter((candidate) => candidate.live)) {
        timer.live = false;
        timer.fire();
      }
    },
  };
}

/** A shell whose sends wait until the test answers them, in order. */
function heldPrinter() {
  const calls: { target: PrintTarget; answer: (result: PrintResult) => void }[] = [];
  const printBytes = vi.fn<HardwareApi["printBytes"]>(
    (target) =>
      new Promise<PrintResult>((resolve) => {
        calls.push({ target, answer: resolve });
      }),
  );
  return { printBytes, calls };
}

/** Lets the promise callbacks queued so far run. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
}

describe("the printers' runtime", () => {
  it("gives the bytes to the shell and answers with its answer; the job is in flight until then", async () => {
    const timers = manualTimers();
    const shell = heldPrinter();
    const runtime = createPrintRuntime(shell.printBytes, { startTimer: timers.startTimer });
    const sent = runtime.send("job-1", ZEBRA, BYTES);
    await flush();
    expect(shell.printBytes).toHaveBeenCalledWith(ZEBRA, BYTES);
    expect(runtime.isInFlight("job-1")).toBe(true);
    expect(runtime.inFlight()).toEqual(["job-1"]);
    expect(timers.timers.map((timer) => timer.ms)).toEqual([PRINT_SEND_LIMIT_MS]);
    shell.calls[0]?.answer({ sent: false, code: "not_sent" });
    await expect(sent).resolves.toEqual({
      kind: "answered",
      result: { sent: false, code: "not_sent" },
    });
    await flush();
    expect(runtime.isInFlight("job-1")).toBe(false);
    // The answer stopped the limit: nothing fires later.
    expect(timers.timers[0]?.live).toBe(false);
  });

  it("sends to one address one at a time, and to another address meanwhile", async () => {
    const timers = manualTimers();
    const shell = heldPrinter();
    const runtime = createPrintRuntime(shell.printBytes, { startTimer: timers.startTimer });
    const first = runtime.send("job-1", ZEBRA, BYTES);
    const second = runtime.send("job-2", ZEBRA_AGAIN, BYTES);
    const other = runtime.send("job-3", TSC, BYTES);
    await flush();
    // The same printer written another way waits; the COM printer does not.
    expect(shell.calls.map((call) => call.target)).toEqual([ZEBRA, TSC]);
    expect(runtime.isInFlight("job-2")).toBe(true);
    shell.calls[0]?.answer({ sent: true });
    await expect(first).resolves.toEqual({ kind: "answered", result: { sent: true } });
    await flush();
    expect(shell.calls.map((call) => call.target)).toEqual([ZEBRA, TSC, ZEBRA_AGAIN]);
    shell.calls[2]?.answer({ sent: true });
    shell.calls[1]?.answer({ sent: true });
    await expect(second).resolves.toEqual({ kind: "answered", result: { sent: true } });
    await expect(other).resolves.toEqual({ kind: "answered", result: { sent: true } });
  });

  it("answers timeout for bytes the shell holds past the limit, and keeps the job in flight", async () => {
    const timers = manualTimers();
    const shell = heldPrinter();
    const runtime = createPrintRuntime(shell.printBytes, { startTimer: timers.startTimer });
    const stuck = runtime.send("job-1", ZEBRA, BYTES);
    await flush();
    timers.expire();
    await expect(stuck).resolves.toEqual({ kind: "timeout" });
    expect(runtime.isInFlight("job-1")).toBe(true);
    // The limit ran out, the call did not: the printer is still the stuck call's.
    const next = runtime.send("job-2", ZEBRA, BYTES);
    await flush();
    expect(shell.calls).toHaveLength(1);
    expect(runtime.isInFlight("job-2")).toBe(true);
    // A late answer changes nothing that was said, ends the flight, and only then lets the next go.
    shell.calls[0]?.answer({ sent: true });
    await flush();
    expect(runtime.isInFlight("job-1")).toBe(false);
    expect(shell.calls).toHaveLength(2);
    shell.calls[1]?.answer({ sent: true });
    await expect(next).resolves.toEqual({ kind: "answered", result: { sent: true } });
  });

  it("never gives the shell bytes whose limit ran out while an earlier send held the printer", async () => {
    const timers = manualTimers();
    const shell = heldPrinter();
    const runtime = createPrintRuntime(shell.printBytes, { startTimer: timers.startTimer });
    const stuck = runtime.send("job-1", ZEBRA, BYTES);
    const queued = runtime.send("job-2", ZEBRA, BYTES);
    await flush();
    timers.expire();
    await expect(stuck).resolves.toEqual({ kind: "timeout" });
    await expect(queued).resolves.toEqual({ kind: "busy" });
    // The stuck call settles at last: the queued bytes still do not go.
    shell.calls[0]?.answer({ sent: true });
    await flush();
    expect(shell.printBytes).toHaveBeenCalledTimes(1);
    expect(runtime.inFlight()).toEqual([]);
    // The next send goes at once.
    const next = runtime.send("job-3", ZEBRA, BYTES);
    await flush();
    expect(shell.printBytes).toHaveBeenCalledTimes(2);
    shell.calls[1]?.answer({ sent: true });
    await expect(next).resolves.toEqual({ kind: "answered", result: { sent: true } });
  });

  it("reads a failed IPC call as outcome_unknown and keeps the queue going", async () => {
    const timers = manualTimers();
    const printBytes = vi
      .fn<HardwareApi["printBytes"]>()
      .mockRejectedValueOnce(new Error("ipc gone"))
      .mockResolvedValueOnce({ sent: true });
    const runtime = createPrintRuntime(printBytes, { startTimer: timers.startTimer });
    await expect(runtime.send("job-1", ZEBRA, BYTES)).resolves.toEqual({
      kind: "answered",
      result: { sent: false, code: "outcome_unknown" },
    });
    await expect(runtime.send(null, ZEBRA, BYTES)).resolves.toEqual({
      kind: "answered",
      result: { sent: true },
    });
    expect(runtime.inFlight()).toEqual([]);
  });

  it("waits for a real limit by default", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const shell = heldPrinter();
      const runtime = createPrintRuntime(shell.printBytes, { limitMs: 1_000 });
      const stuck = runtime.send("job-1", ZEBRA, BYTES);
      await vi.advanceTimersByTimeAsync(999);
      const early = await Promise.race([stuck, Promise.resolve("waiting")]);
      expect(early).toBe("waiting");
      await vi.advanceTimersByTimeAsync(1);
      await expect(stuck).resolves.toEqual({ kind: "timeout" });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the printers' runtime, beyond a single send", () => {
  it("gives a send 20 seconds", () => {
    expect(PRINT_SEND_LIMIT_MS).toBe(20_000);
  });

  it("makes a third send to an address wait for the second, not only for the first", async () => {
    const timers = manualTimers();
    const shell = heldPrinter();
    const runtime = createPrintRuntime(shell.printBytes, { startTimer: timers.startTimer });
    const first = runtime.send("job-1", ZEBRA, BYTES);
    const second = runtime.send("job-2", ZEBRA, BYTES);
    await flush();
    shell.calls[0]?.answer({ sent: true });
    await first;
    await flush();
    // The second holds the printer now; the third, asked later, does not slip in beside it.
    const third = runtime.send("job-3", ZEBRA, BYTES);
    await flush();
    expect(shell.calls).toHaveLength(2);
    shell.calls[1]?.answer({ sent: true });
    await second;
    await flush();
    expect(shell.calls).toHaveLength(3);
    shell.calls[2]?.answer({ sent: true });
    await expect(third).resolves.toEqual({ kind: "answered", result: { sent: true } });
    expect(runtime.inFlight()).toEqual([]);
  });

  it("keeps a job in flight until every send of it has really ended", async () => {
    const timers = manualTimers();
    const shell = heldPrinter();
    const runtime = createPrintRuntime(shell.printBytes, { startTimer: timers.startTimer });
    const stuck = runtime.send("job-1", ZEBRA, BYTES);
    await flush();
    timers.expire();
    await stuck;
    // The same job asked again behind its own stuck call.
    const again = runtime.send("job-1", ZEBRA, BYTES);
    await flush();
    shell.calls[0]?.answer({ sent: true });
    await flush();
    expect(runtime.isInFlight("job-1")).toBe(true);
    shell.calls[1]?.answer({ sent: true });
    await again;
    await flush();
    expect(runtime.isInFlight("job-1")).toBe(false);
  });

  it("does not count a test label as a job in flight", async () => {
    const timers = manualTimers();
    const shell = heldPrinter();
    const runtime = createPrintRuntime(shell.printBytes, { startTimer: timers.startTimer });
    const label = runtime.send(null, ZEBRA, BYTES);
    await flush();
    expect(shell.calls).toHaveLength(1);
    expect(runtime.inFlight()).toEqual([]);
    shell.calls[0]?.answer({ sent: true });
    await label;
  });

  it("leaves no timer running once the shell has answered", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const printBytes = vi.fn<HardwareApi["printBytes"]>(async () => ({ sent: true }));
      const runtime = createPrintRuntime(printBytes);
      await expect(runtime.send("job-1", ZEBRA, BYTES)).resolves.toEqual({
        kind: "answered",
        result: { sent: true },
      });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the printers' runtime, a stuck call and the clock", () => {
  it("keeps every later send of the address behind a call that outlives its limit, by the clock", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const shell = heldPrinter();
      const runtime = createPrintRuntime(shell.printBytes, { limitMs: 1_000 });
      const stuck = runtime.send("job-1", ZEBRA, BYTES);
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(stuck).resolves.toEqual({ kind: "timeout" });
      // A second send a minute after: its own limit runs out while the first call is stuck.
      await vi.advanceTimersByTimeAsync(60_000);
      const second = runtime.send("job-2", ZEBRA, BYTES);
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(second).resolves.toEqual({ kind: "busy" });
      expect(shell.calls).toHaveLength(1);
      // The second one's limit running out does not free the printer for a third.
      const third = runtime.send("job-2b", ZEBRA, BYTES);
      await vi.advanceTimersByTimeAsync(0);
      expect(shell.calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(third).resolves.toEqual({ kind: "busy" });
      expect(shell.calls).toHaveLength(1);
      // Only the call holding the printer could still produce a label.
      expect(runtime.inFlight()).toEqual(["job-1"]);
      // Another printer is not held by it.
      const other = runtime.send("job-3", TSC, BYTES);
      await vi.advanceTimersByTimeAsync(0);
      expect(shell.calls.map((call) => call.target)).toEqual([ZEBRA, TSC]);
      shell.calls[1]?.answer({ sent: true });
      await expect(other).resolves.toEqual({ kind: "answered", result: { sent: true } });
      // The stuck call settles: the expired bytes do not go, the printer is free.
      shell.calls[0]?.answer({ sent: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(shell.calls).toHaveLength(2);
      expect(runtime.inFlight()).toEqual([]);
      const next = runtime.send("job-4", ZEBRA, BYTES);
      await vi.advanceTimersByTimeAsync(0);
      expect(shell.calls).toHaveLength(3);
      shell.calls[2]?.answer({ sent: true });
      await expect(next).resolves.toEqual({ kind: "answered", result: { sent: true } });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("retention on a long-running station", () => {
  it("drops 64 expired pages immediately, leaving the held call and the next live send in order", async () => {
    const timers = manualTimers();
    const shell = heldPrinter();
    const runtime = createPrintRuntime(shell.printBytes, { startTimer: timers.startTimer });
    const first = runtime.send("held", ZEBRA, BYTES);
    const waiting = Array.from({ length: 64 }, (_, i) =>
      runtime.send(`expired-${i}`, ZEBRA_AGAIN, new Uint8Array(1024)),
    );
    await flush();
    expect(runtime.inFlight()).toHaveLength(65);
    timers.expire();
    await expect(first).resolves.toEqual({ kind: "timeout" });
    expect(await Promise.all(waiting)).toEqual(waiting.map(() => ({ kind: "busy" })));
    expect(runtime.inFlight()).toEqual(["held"]);
    const next = runtime.send("next", ZEBRA, BYTES);
    await flush();
    expect(shell.calls).toHaveLength(1);
    shell.calls[0]?.answer({ sent: true });
    await flush();
    expect(shell.calls).toHaveLength(2);
    expect(runtime.inFlight()).toEqual(["next"]);
    shell.calls[1]?.answer({ sent: true });
    await expect(next).resolves.toEqual({ kind: "answered", result: { sent: true } });
    expect(runtime.inFlight()).toEqual([]);
  });

  it("bounds both receipt histories without letting ordinary traffic evict uncertain jobs", async () => {
    let serial = 0;
    let uncertain = true;
    const windows: WindowsPrinting = {
      supportsWindowsPrinting: async () => true,
      getWindowsPrintJob: async ({ jobId }) => ({ state: "present", statusFlags: jobId }),
      printWindowsRaster: async (queue, _bytes, documentName) => {
        const receipt = { queue, jobId: ++serial, documentName };
        return uncertain
          ? { sent: false, code: "driver_unknown", receipt }
          : { sent: true, receipt };
      },
    };
    const runtime = createPrintRuntime(async () => ({ sent: true }), { windows });
    for (let i = 1; i <= 2_000; i++) {
      uncertain = i <= 1_000;
      await runtime.send(`driver-${i}`, USB, BYTES, "windows_driver");
      await runtime.send(`raw-${i}`, ZEBRA, BYTES);
    }
    expect(runtime.inFlight()).toEqual([]);
    for (const i of [1, 1_001]) {
      await expect(runtime.checkWindowsJob(`driver-${i}`)).resolves.toEqual({
        state: "no_receipt",
      });
    }
    for (const i of [1_000, 2_000]) {
      await expect(runtime.checkWindowsJob(`driver-${i}`)).resolves.toEqual({
        state: "present",
        statusFlags: i,
      });
    }
    await runtime.send("driver-1000", USB, BYTES);
    await expect(runtime.checkWindowsJob("driver-1000")).resolves.toEqual({ state: "no_receipt" });
  });

  it("ignores an older send on a different printer even when the new call finished first", async () => {
    const timers = manualTimers();
    let finishOld: (result: PrintResult) => void = () => {
      throw new Error("old send not started");
    };
    const windows: WindowsPrinting = {
      supportsWindowsPrinting: async () => true,
      getWindowsPrintJob: async ({ jobId }) => ({ state: "present", statusFlags: jobId }),
      printWindowsRaster: async (queue, _bytes, documentName) => {
        if (queue === USB.printer)
          return new Promise<PrintResult>((resolve) => {
            finishOld = resolve;
          });
        return { sent: true, receipt: { queue, jobId: 2, documentName } };
      },
    };
    const runtime = createPrintRuntime(async () => ({ sent: true }), {
      windows,
      startTimer: timers.startTimer,
    });
    const first = runtime.send("same", USB, BYTES, "windows_driver");
    await flush();
    timers.expire();
    await expect(first).resolves.toEqual({ kind: "timeout" });
    await runtime.send("same", { kind: "usb", printer: "Другой" }, BYTES, "windows_driver");
    expect(runtime.inFlight()).toEqual(["same"]);
    finishOld({
      sent: false,
      code: "driver_unknown",
      receipt: { queue: USB.printer, documentName: "old", jobId: 1 },
    });
    await flush();
    expect(runtime.inFlight()).toEqual([]);
    await expect(runtime.checkWindowsJob("same")).resolves.toEqual({
      state: "present",
      statusFlags: 2,
    });
  });

  it("does not report a late spooler observation for a job that has since been sent again", async () => {
    let respond: () => void = () => {
      throw new Error("no query pending");
    };
    const windows: WindowsPrinting = {
      supportsWindowsPrinting: async () => true,
      printWindowsRaster: async (queue, _bytes, documentName) => ({
        sent: true,
        receipt: { queue, jobId: 1, documentName },
      }),
      getWindowsPrintJob: () =>
        new Promise((resolve) => {
          respond = () => resolve({ state: "present", statusFlags: 0 });
        }),
    };
    const runtime = createPrintRuntime(async () => ({ sent: true }), { windows });
    await runtime.send("same", USB, BYTES, "windows_driver");
    const observation = runtime.checkWindowsJob("same");
    await runtime.send("same", USB, BYTES);
    respond();
    await expect(observation).resolves.toEqual({ state: "no_receipt" });
  });
});

describe("the printers' runtime never sends the same bytes again", () => {
  const answers: [string, () => Promise<PrintResult>][] = [
    ["outcome_unknown", async () => ({ sent: false, code: "outcome_unknown" })],
    ["not_sent", async () => ({ sent: false, code: "not_sent" })],
    ["a failed call", async () => Promise.reject(new Error("ipc gone"))],
  ];

  for (const [name, answer] of answers) {
    it(`gives the shell the bytes once after ${name}, with the clock running on`, async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval"] });
      try {
        const printBytes = vi.fn<HardwareApi["printBytes"]>(answer);
        const runtime = createPrintRuntime(printBytes);
        const sent = runtime.send("job-1", ZEBRA, BYTES);
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        await sent;
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        await flush();
        expect(printBytes).toHaveBeenCalledTimes(1);
        expect(runtime.inFlight()).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });
  }
});
