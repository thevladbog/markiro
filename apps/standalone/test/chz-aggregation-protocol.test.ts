import { expect, it } from "vitest";

import current from "../proto/fixtures/chz-aggregation-current.json";
import legacy from "../proto/fixtures/chz-aggregation.json";
import { shiftAggregationSchema } from "../src/host/chz-aggregation.js";

for (const [name, fixture] of Object.entries({ legacy, ...current })) {
  it(`keeps the complete ${name} aggregation wire response`, () => {
    expect(shiftAggregationSchema.parse(fixture)).toEqual(fixture);
  });
}
