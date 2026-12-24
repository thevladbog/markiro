import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSyncRetry } from "../src/app/sync-retry.js";

describe("independent retry timers on a host link", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps a failed queue due across a lost link, without delaying the others", () => {
    const shifts = createSyncRetry(),
      grants = createSyncRetry();
    const read = vi.fn(),
      verify = vi.fn();
    shifts.fail(true, read);
    grants.fail(true, verify);
    expect(grants.due()).toBe(false);
    grants.cancel();
    expect(grants.due()).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(read).toHaveBeenCalledOnce();
    expect(verify).not.toHaveBeenCalled();
    shifts.succeed();
    grants.fail(true, verify);
    vi.advanceTimersByTime(3999);
    expect(verify).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(verify).toHaveBeenCalledOnce();
    expect(shifts.due()).toBe(false);
  });

  it("replaces a pending timer and restarts the delay after success", () => {
    const retry = createSyncRetry(),
      run = vi.fn();
    retry.fail(false, run);
    vi.advanceTimersByTime(120000);
    expect(retry.due()).toBe(true);
    expect(run).not.toHaveBeenCalled();
    retry.fail(true, run);
    retry.fail(true, run);
    vi.advanceTimersByTime(4000);
    expect(run).not.toHaveBeenCalled();
    retry.succeed();
    expect(retry.due()).toBe(false);
    retry.fail(true, run);
    vi.advanceTimersByTime(2000);
    expect(run).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(120000);
    expect(run).toHaveBeenCalledOnce();
  });
});
