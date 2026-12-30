// Serves the app for an invoice link (/i/:token) with that invoice's own
// link preview. WhatsApp, Telegram and others read the page's tags without
// running the app, so without this every invoice link previews as the
// NeoOps home page. People get the same page and the app starts as usual.
//
// Needs API_URL (or VITE_API_URL) in the Vercel project, e.g.
// https://api.example.com/api. If anything fails, the page is sent with the
// default preview, so the link always opens.

const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const escape = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

function money(symbol, amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return "";
  return `${symbol || ""}${n.toLocaleString("en-NG", {
    minimumFractionDigits: n % 1 ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

function date(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Africa/Lagos",
  });
}

export function describe(invoice) {
  const business = invoice.organization_name || "your supplier";
  const number = invoice.invoice_number ? ` ${invoice.invoice_number}` : "";
  const title = `Invoice${number} from ${business}`;

  const symbol = invoice.currency_symbol;
  const left = Number(invoice.amount_left);
  let state;
  if (invoice.status === "cancelled") {
    state = "This invoice was cancelled.";
  } else if (invoice.status === "paid" || left <= 0) {
    state = `Paid in full: ${money(symbol, invoice.total_amount)}.`;
  } else {
    const due = date(invoice.due_date);
    state = `${money(symbol, left)} to pay${due ? ` by ${due}` : ""}.`;
  }
  const who = invoice.client_name ? `For ${invoice.client_name}. ` : "";
  const description = `${who}${state} Tap to view or download it.`;
  return { title, description, image: invoice.organization_logo || "" };
}

export function withPreview(html, { title, description, image, url }) {
  const tags = [
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="NeoOps" />`,
    `<meta property="og:title" content="${escape(title)}" />`,
    `<meta property="og:description" content="${escape(description)}" />`,
    `<meta property="og:url" content="${escape(url)}" />`,
    `<meta property="og:image" content="${escape(image)}" />`,
    `<meta name="twitter:card" content="summary" />`,
    `<meta name="twitter:title" content="${escape(title)}" />`,
    `<meta name="twitter:description" content="${escape(description)}" />`,
    `<meta name="twitter:image" content="${escape(image)}" />`,
    // An invoice is private: keep it out of search results.
    `<meta name="robots" content="noindex, nofollow" />`,
  ].join("\n    ");
  return html
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${escape(title)}</title>`)
    .replace(
      /<meta\s+name="description"[\s\S]*?\/>/,
      `<meta name="description" content="${escape(description)}" />`,
    )
    .replace("</head>", `    ${tags}\n  </head>`);
}

export default async function handler(req, res) {
  const proto = req.headers["x-forwarded-proto"] || "https";
  const origin = `${proto}://${
    req.headers["x-forwarded-host"] || req.headers.host
  }`;
  const token = String(req.query.token || "");

  let html;
  try {
    const page = await fetch(`${origin}/index.html`, {
      signal: AbortSignal.timeout(4000),
    });
    html = await page.text();
  } catch {
    res.status(502).send("Please refresh the page.");
    return;
  }

  const api = (process.env.API_URL || process.env.VITE_API_URL || "").replace(
    /\/+$/,
    "",
  );
  if (TOKEN.test(token) && api) {
    try {
      const reply = await fetch(`${api}/payment/public/invoices/${token}/`, {
        signal: AbortSignal.timeout(3000),
        headers: { Accept: "application/json" },
      });
      if (reply.ok) {
        const preview = describe(await reply.json());
        html = withPreview(html, {
          ...preview,
          image: preview.image || `${origin}/icons/icon-512.png`,
          url: `${origin}/i/${token}`,
        });
      }
    } catch {
      // Keep the default preview; the link still opens.
    }
  }

  res.setHeader("Content-Type", "text/html; charset=utf-8");
  // Short, so a payment shows in new previews soon after.
  res.setHeader(
    "Cache-Control",
    "public, s-maxage=60, stale-while-revalidate=300",
  );
  res.status(200).send(html);
}
