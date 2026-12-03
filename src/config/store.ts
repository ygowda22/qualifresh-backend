import { Setting } from "../models/Setting";

// Store-wide ordering switch (admin Settings → "Cart"). The single reader for every route.
// Missing document / field = ON, so a fresh database behaves exactly as before.
export const ORDERING_PAUSED_MESSAGE = "Ordering is paused right now. Please check back soon.";

export async function isOrderingEnabled(): Promise<boolean> {
  const doc: any = await Setting.findOne({ key: "store" }).lean();
  return doc?.orderingEnabled !== false;
}

export async function setOrderingEnabled(orderingEnabled: boolean, updatedBy: string): Promise<boolean> {
  const doc: any = await Setting.findOneAndUpdate(
    { key: "store" },
    { $set: { orderingEnabled, updatedAt: new Date(), updatedBy } },
    { upsert: true, new: true, lean: true },
  );
  return doc.orderingEnabled !== false;
}

// For the customer order routes: true when the request was answered with 503 (paused).
export async function refuseIfPaused(res: { status: (n: number) => { json: (b: unknown) => unknown } }): Promise<boolean> {
  if (await isOrderingEnabled()) return false;
  res.status(503).json({ message: ORDERING_PAUSED_MESSAGE, code: "ORDERING_PAUSED" });
  return true;
}
