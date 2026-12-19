/** Message cost: the amount leads, the tokens follow; a failure offers Retry. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageCostResponse } from "@/types/api";

const getMessageCost = vi.hoisted(() => vi.fn());
vi.mock("@/api/costs", () => ({ costs: { getMessageCost } }));

import { openMessageCostPopup } from "@/components/MessageCostPopup";

const COST: MessageCostResponse = {
  message_id: "m1",
  cost_usd: 0.00125,
  cost: 0.03,
  currency: "CZK",
  formatted: "0.03 Kč",
  input_tokens: 12000,
  output_tokens: 345,
  model: "gemini-test",
  image_generation_cost_usd: null,
  image_generation_cost: null,
  image_generation_cost_formatted: null,
};

const popup = () => document.getElementById("message-cost-popup");

describe("MessageCostPopup", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the cost and what it was made of", async () => {
    getMessageCost.mockResolvedValue(COST);
    const opening = openMessageCostPopup("m1");
    // Waiting, the same rows hold the sheet's height
    expect(popup()?.querySelector(".money-lead")?.getAttribute("aria-busy")).toBe("true");
    const rowsWhileWaiting = popup()?.querySelectorAll("dt").length;
    expect(rowsWhileWaiting).toBe(4);
    await opening;
    expect(popup()?.querySelectorAll("dt").length).toBe(rowsWhileWaiting);
    expect(popup()?.querySelector(".money-lead")?.hasAttribute("aria-busy")).toBe(false);

    expect(getMessageCost).toHaveBeenCalledWith("m1");
    expect(popup()?.querySelector(".money-total")?.textContent).toBe("0.03 Kč");
    const text = popup()?.textContent ?? "";
    for (const part of [
      "$0.001250",
      "gemini-test",
      (12000).toLocaleString(),
      (345).toLocaleString(),
      (12345).toLocaleString(),
    ]) {
      expect(text).toContain(part);
    }
  });

  it("offers Retry when it cannot load", async () => {
    getMessageCost.mockRejectedValueOnce(new Error("down")).mockResolvedValue(COST);
    await openMessageCostPopup("m1");
    expect(popup()?.textContent).toContain("Couldn’t load message cost");
    popup()?.querySelector<HTMLElement>(".error-line button")?.click();
    await vi.waitFor(() => expect(popup()?.querySelector(".money-total")).not.toBeNull());
  });
});
