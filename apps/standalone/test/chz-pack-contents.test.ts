import { describe, expect, it } from "vitest";
import { comparePackContents, packCis } from "../src/office/chz/pack-contents.js";

describe("CHZ pack reconciliation", () => {
  it("uses only the first layer and compares canonical SSCC and marking codes", () => {
    expect(packCis("(00)046006820000000019")).toBe("00046006820000000019");
    expect(
      comparePackContents(
        ["(00)046006820000000019", "010460068200001321SerialA"],
        ["00046006820000000019", "010460068200001321SerialB"],
      ),
    ).toEqual({
      onlyLocal: ["010460068200001321SerialA"],
      onlyRemote: ["010460068200001321SerialB"],
    });
  });

  it("ignores order and repeated members", () => {
    expect(comparePackContents(["A", "B"], ["B", "A", "A"])).toEqual({
      onlyLocal: [],
      onlyRemote: [],
    });
  });
});
