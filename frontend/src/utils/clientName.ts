/** A client's name (fix list 6): individual = first and last name,
 * business = its name; else email or phone. Same rule as the server. */
export function clientName(c: any): string {
  if (!c) return "";
  const person = `${c.first_name || ""} ${c.last_name || ""}`.trim();
  if (c.client_type === "business" && c.business_name) return c.business_name;
  return (
    person ||
    c.business_name ||
    c.contact_name ||
    c.email ||
    c.phone_number ||
    (c.client_id ? `Client ${c.client_id}` : "")
  );
}
