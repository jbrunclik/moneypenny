/** A stored JSON value as named rows and lists. */
import { describe, expect, it } from "vitest";
import { createDataValue, keyLabel } from "@/components/data-value";

const rows = (el: HTMLElement): string[] =>
  [...el.querySelectorAll(".data-rows > div:not(.data-nested)")].map(
    (row) => `${row.querySelector("dt")!.textContent}: ${row.querySelector("dd")!.textContent}`,
  );

describe("a stored value", () => {
  it("names what it holds in words", () => {
    expect(["monthly_km", "targetPace", "2026-W09", "run:81c0", "km"].map(keyLabel)).toEqual([
      "Monthly km",
      "Target pace",
      "2026-W09",
      "run:81c0",
      "Km",
    ]);
  });

  it("is rows, with a group under its name", () => {
    const el = createDataValue(
      '{"monthly_km": 100, "done": false, "note": null, "race": {"name": "Half <b>"}, "days": ["Mon", "Thu"]}',
      "x",
    );
    expect(rows(el)).toEqual([
      "Monthly km: 100",
      "Done: No",
      "Note: –",
      "Name: Half <b>",
      "Days: Mon, Thu",
    ]);
    expect(el.querySelector(".data-nested > dt")!.textContent).toBe("Race");
    expect(el.textContent).not.toMatch(/[{}"[\]]/);
  });

  it("a long or mixed list gets a line per item", () => {
    const el = createDataValue(
      JSON.stringify({ articles: [{ title: "One" }, { title: "Two" }] }),
      "x",
    );
    expect(el.querySelectorAll(".data-list > li")).toHaveLength(2);
  });

  it("a calendar date reads as a date, other text as it is", () => {
    const el = createDataValue('{"race_date": "2027-05-16", "week": "2026-W09"}', "x");
    expect(rows(el)).toEqual(["Race date: 16 May 2027", "Week: 2026-W09"]);
  });

  it("text that is not JSON stays as it is", () => {
    expect(createDataValue("seen: 4\nnext", "x").textContent).toBe("seen: 4\nnext");
  });
});
