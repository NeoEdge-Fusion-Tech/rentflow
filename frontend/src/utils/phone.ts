/** The same phone rule as the server (users/phone.py). Empty is fine:
 * whether a phone is required is up to the form. */
export const PHONE_HINT = "Enter a phone number like 0801 234 5678.";

export function phoneProblem(value: string | null | undefined): string | null {
  const v = (value || "").trim();
  if (!v) return null;
  const digits = v.replace(/\D/g, "");
  if (!/^\+?[\d\s().-]+$/.test(v) || digits.length < 7 || digits.length > 15)
    return PHONE_HINT;
  return null;
}
