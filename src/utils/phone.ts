// Indian mobile numbers, as typed by customers or admins: "+91 98765 43210", "098765-43210", "9876543210".

/** The 10-digit mobile number (starts with 6–9), or null if the text isn't one. */
export function normalizeMobile(text: unknown): string | null {
  if (typeof text !== "string" && typeof text !== "number") return null;
  const raw = String(text).trim();
  if (!/^[+\d\s\-().]*$/.test(raw)) return null; // only digits and the usual separators
  let d = raw.replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

/**
 * Matches every stored form of this 10-digit number: plain, with +91 / 91 / 0 in front, and with
 * spaces or dashes anywhere (stored guest phones come in all of these forms).
 */
export function storedMobilePattern(ten: string): RegExp {
  if (!/^\d{10}$/.test(ten)) throw new Error("storedMobilePattern needs a 10-digit number");
  const sep = "[\\s\\-().]*";
  return new RegExp(`^\\s*(?:\\+?${sep}9${sep}1${sep}|0${sep})?${ten.split("").join(sep)}\\s*$`);
}
