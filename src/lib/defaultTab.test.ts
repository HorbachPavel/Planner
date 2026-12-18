import { describe, expect, it } from "vitest";
import { defaultTab } from "./defaultTab";

// December 2026: the 14th is a Monday, the 19th a Saturday.
const at = (day: number, hour: number, minute = 0) => defaultTab(new Date(2026, 11, day, hour, minute));

describe("default tab", () => {
  it("is Work on weekdays during the day", () => {
    expect(at(14, 2)).toBe("work");
    expect(at(15, 9)).toBe("work");
    expect(at(18, 18, 59)).toBe("work");
  });

  it("is Personal in the evening and at night", () => {
    expect(at(15, 19)).toBe("personal");
    expect(at(15, 23, 30)).toBe("personal");
    expect(at(16, 1, 59)).toBe("personal");
  });

  it("is Personal all day on Saturday and Sunday", () => {
    expect(at(19, 10)).toBe("personal");
    expect(at(20, 14)).toBe("personal");
  });
});
