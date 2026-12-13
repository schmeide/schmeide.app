import { formatCostRange, formatEstimate, formatMinutesRange } from "../estimate";

describe("estimate formatting", () => {
  it("formats a minutes and dollar range in plain language", () => {
    expect(formatMinutesRange(3, 5)).toBe("About 3 to 5 minutes");
    expect(formatCostRange(0.6, 1.0)).toBe("about $0.60 to $1.00");
    expect(
      formatEstimate({
        minutesLow: 3,
        minutesHigh: 5,
        costLowUsd: 0.6,
        costHighUsd: 1.0,
      })
    ).toBe("About 3 to 5 minutes and about $0.60 to $1.00.");
  });

  it("collapses equal low and high bounds cleanly, including singular minute", () => {
    expect(formatMinutesRange(3, 3)).toBe("About 3 minutes");
    expect(formatMinutesRange(1, 1)).toBe("About 1 minute");
    expect(formatCostRange(0.6, 0.6)).toBe("about $0.60");
    expect(
      formatEstimate({
        minutesLow: 3,
        minutesHigh: 3,
        costLowUsd: 0.6,
        costHighUsd: 0.6,
      })
    ).toBe("About 3 minutes and about $0.60.");
  });
});
