import { costs } from "../api/costs";
import type { MessageCostResponse } from "../types/api";
import { createLogger } from "../utils/logger";
import { openDialog, type Dialog } from "./Dialog";
import { createErrorLine, detailRows } from "./PageParts";
import { moneyLead } from "./money-parts";

const log = createLogger("message-cost");

const TITLE = "Message cost";

const PENDING = "…";

/** The cost, or (``null``) the same rows waiting for it, so the sheet keeps
 * its height and its header stays put when the numbers arrive. */
function messageCost(data: MessageCostResponse | null): HTMLElement[] {
  const value = (format: (d: MessageCostResponse) => string): string =>
    data ? format(data) : PENDING;
  const lead = moneyLead(
    "This reply",
    value((d) => d.formatted),
    value((d) => `$${d.cost_usd.toFixed(6)}`),
  );
  if (!data) lead.setAttribute("aria-busy", "true");
  return [
    lead,
    detailRows([
      ["Model", value((d) => d.model)],
      ["Input tokens", value((d) => d.input_tokens.toLocaleString("en-GB"))],
      ["Output tokens", value((d) => d.output_tokens.toLocaleString("en-GB"))],
      ["Total tokens", value((d) => (d.input_tokens + d.output_tokens).toLocaleString("en-GB"))],
    ]),
  ];
}

async function fill(dialog: Dialog, messageId: string): Promise<void> {
  dialog.show({ title: TITLE, body: messageCost(null) });
  try {
    dialog.show({ title: TITLE, body: messageCost(await costs.getMessageCost(messageId)) });
  } catch (error) {
    log.warn("Failed to fetch message cost", { error, messageId });
    const retry = createErrorLine(
      "Couldn’t load message cost",
      "Try again in a moment.",
      () => void fill(dialog, messageId),
    );
    dialog.show({ title: TITLE, body: [retry] });
  }
}

export async function openMessageCostPopup(messageId: string): Promise<void> {
  await fill(
    openDialog({ id: "message-cost-popup", title: TITLE, body: [], className: "dialog-stack" }),
    messageId,
  );
}
