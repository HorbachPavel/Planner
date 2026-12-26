import { describe, expect, it } from "vitest";
import { formatMinutes, splitEstimate } from "./estimate";

describe("estimates", () => {
  it("formats minutes", () => {
    expect([5, 60, 90, 195].map(formatMinutes)).toEqual(["5m", "1h", "1h 30m", "3h 15m"]);
  });

  it.each([
    ["Отчёт 30m", "Отчёт", 30],
    ["Отчёт 30 мин", "Отчёт", 30],
    ["Report 1h", "Report", 60],
    ["Report 1h 30m", "Report", 90],
    ["Report 1h30m ", "Report", 90],
    ["Report 1.5h", "Report", 90],
  ])("takes the estimate from %s", (text, title, estimateMinutes) => {
    expect(splitEstimate(text)).toEqual({ title, estimateMinutes });
  });

  it.each(["30m", "Budget 10M", "Кабель 10м", "Встреча в 15ч", "30m run", "Run 0m", "Wait 100h", "Room A30m"])("leaves %s as it is", (text) => {
    expect(splitEstimate(text)).toEqual({ title: text, estimateMinutes: null });
  });
});
