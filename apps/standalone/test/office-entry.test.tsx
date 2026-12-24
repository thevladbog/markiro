import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OfficeEntry } from "../src/app/OfficeEntry.js";
import { fakeOfficeSession } from "./support/office.js";

describe("office module startup", () => {
  it("can retry a local chunk load without losing the signed-in session", async () => {
    const session = fakeOfficeSession();
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValueOnce({ Office: () => <h1>Рабочий стол</h1> });
    render(<OfficeEntry session={session} load={load} />);
    expect(screen.getByText("Загрузка…", { selector: "p" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Повторить" }));
    expect(await screen.findByRole("heading", { name: "Рабочий стол" })).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
    expect(session.logout).not.toHaveBeenCalled();
  });
  it("can close the session without loading the office", async () => {
    const session = fakeOfficeSession();
    render(<OfficeEntry session={session} load={() => Promise.reject(new Error("offline"))} />);
    fireEvent.click(await screen.findByRole("button", { name: "Завершить сеанс" }));
    expect(session.logout).toHaveBeenCalledOnce();
  });
});
