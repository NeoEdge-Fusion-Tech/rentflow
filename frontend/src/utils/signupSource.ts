// Where a visitor came from, kept until they sign up (first visit wins).
// Sign-up links carry ?ref= or utm_source, e.g. /register?ref=ig.
const KEY = "signupSource";
const DAYS = 30;

type Source = {
  source: string;
  campaign: string;
  referrer: string;
  at: number;
};

export function captureSignupSource() {
  try {
    const q = new URLSearchParams(window.location.search);
    const source = q.get("ref") || q.get("utm_source") || "";
    const campaign = q.get("utm_campaign") || "";
    const referrer = document.referrer || "";
    const saved = read();
    // A tagged link replaces an untagged visit; otherwise the first visit stays.
    if (saved && (saved.source || !source)) return;
    const fromOutside =
      referrer && new URL(referrer).host !== window.location.host;
    if (!source && !fromOutside && saved) return;
    localStorage.setItem(
      KEY,
      JSON.stringify({
        source,
        campaign,
        referrer: fromOutside ? referrer : "",
        at: Date.now(),
      }),
    );
  } catch {
    /* storage or URL not available: nothing to keep */
  }
}

function read(): Source | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "null") as Source | null;
    if (!s || Date.now() - s.at > DAYS * 864e5) return null;
    return s;
  } catch {
    return null;
  }
}

export function signupSourceFields() {
  const s = read();
  return {
    signup_source: s?.source || "",
    signup_campaign: s?.campaign || "",
    signup_referrer: s?.referrer || "",
  };
}
