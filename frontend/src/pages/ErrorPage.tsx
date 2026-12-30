import { Link } from "react-router-dom";
import { clearSession } from "../api";

/**
 * 404 (page not found) and 403 (no permission), from the developer pack
 * designs (4-error-pages). Shown full page to visitors, and inside the app
 * layout to signed-in people, who get "Go to dashboard" instead of the
 * marketing links.
 */

type Kind = "404" | "403";

const COPY = {
  "404": {
    code: "Error 404 · Page not found",
    title: "Lost in the load-out.",
    highlight: "This page didn't make it back.",
    lead: "We scanned every shelf and couldn't find it. The page may have moved, the link may have a typo, or it may never have existed.",
    pass: {
      label: "Return scan",
      sub: "Item not found in inventory",
      rows: [
        ["Serial", "SN-000404"],
        ["Last seen", "Unknown"],
      ],
      status: "? Not found",
      note: "Scanned at return. This page isn't on the shelf.",
    },
    help: "tell us the link you followed, so we can fix it.",
  },
  "403": {
    code: "Error 403 · Forbidden",
    title: "Backstage only.",
    highlight: "You need a pass for this page.",
    lead: "You don't have permission to open this page. It belongs to a team or account you're not signed in to, or your role doesn't include it.",
    pass: {
      label: "Crew pass",
      sub: "Access not on your pass",
      rows: [
        ["Area", "Restricted"],
        ["Your role", "Not permitted"],
      ],
      status: "✕ Not valid here",
      note: "Scanned at the door. This pass doesn't open this page.",
    },
    help: "tell us the page you were trying to open.",
  },
} as const;

const STYLES = `
.ep{--navy:#07294C;--peach:#FFC17D;--cream:#FFF8EF;--muted:#66717C;--body:#4A5663;--line:rgba(7,41,76,.1);--sky:#F1F5FA;--warn:#9A5B12;--warn-tint:#FFF4E6;color:#0A0D12;font-family:Inter,system-ui,sans-serif}
.ep-page{min-height:100vh;display:flex;flex-direction:column;background:linear-gradient(180deg,var(--cream) 0%,#fff 70%)}
.ep-wrap{width:100%;max-width:1240px;margin:0 auto;padding:0 24px}
.ep-head{height:76px;display:flex;align-items:center;justify-content:space-between;gap:16px}
.ep-brand{display:inline-flex;align-items:center;gap:12px;text-decoration:none}
.ep-mark{width:40px;height:40px;border-radius:12px;background:var(--navy);display:inline-flex;align-items:center;justify-content:center}
.ep-brand b{display:block;font-size:21px;font-weight:800;letter-spacing:-.04em;color:var(--navy);line-height:1}
.ep-brand small{display:block;font-size:10px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--muted);margin-top:4px}
.ep-btn{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:12px 22px;border-radius:999px;font-weight:800;font-size:15px;text-decoration:none;transition:transform .2s ease;cursor:pointer;border:0}
.ep-btn:hover{transform:translateY(-2px)}
.ep-btn:focus-visible{outline:3px solid var(--peach);outline-offset:3px}
.ep-navy{background:var(--navy);color:#fff;box-shadow:0 10px 24px rgba(7,41,76,.22)}
.ep-paper{background:#fff;color:var(--navy);border:1px solid var(--line)}
.ep-sm{min-height:40px;padding:10px 18px;font-size:14px}
.ep-main{flex:1;display:flex;align-items:center}
.ep-door{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,.9fr);gap:56px;align-items:center;padding:56px 0 80px}
.ep-in .ep-door{padding:24px 0 40px}
.ep-code{display:inline-flex;align-items:center;gap:8px;font-size:12px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--warn);background:var(--warn-tint);padding:6px 12px;border-radius:999px}
.ep-code i{width:7px;height:7px;border-radius:50%;background:var(--warn);display:inline-block}
.ep h1{font-size:clamp(40px,6.2vw,76px);line-height:.98;letter-spacing:-.055em;font-weight:700;color:var(--navy);margin:22px 0 0;text-wrap:balance}
.ep-in h1{font-size:clamp(34px,4.6vw,56px)}
.ep h1 span{box-shadow:inset 0 -.26em 0 var(--peach)}
.ep-lead{font-size:19px;line-height:1.6;color:var(--body);margin:22px 0 0;max-width:34em}
.ep-actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:30px}
.ep-checks{list-style:none;padding:0;margin:34px 0 0;display:grid;gap:12px;max-width:34em}
.ep-checks li{display:flex;gap:12px;align-items:flex-start;font-size:15px;line-height:1.55;color:var(--body)}
.ep-checks b{color:var(--navy)}
.ep-checks a,.ep-help a{color:var(--navy);font-weight:700}
.ep-dot{width:24px;height:24px;border-radius:50%;background:var(--peach);color:var(--navy);display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;flex:none}
.ep-help{font-size:14px;color:var(--muted);margin:28px 0 0}
.ep-stage{position:relative;display:flex;justify-content:center;padding-top:40px}
.ep-lanyard{position:absolute;top:0;left:50%;width:14px;height:64px;transform:translateX(-50%);background:repeating-linear-gradient(180deg,var(--navy) 0 10px,#0D3763 10px 20px);border-radius:3px}
.ep-pass{position:relative;width:300px;max-width:100%;background:#fff;border-radius:26px;box-shadow:0 34px 80px rgba(7,41,76,.2),0 2px 6px rgba(7,41,76,.08);overflow:hidden;transform:rotate(-4deg);animation:ep-sway 6s ease-in-out infinite;transform-origin:50% -40px}
.ep-pass:before{content:"";position:absolute;top:14px;left:50%;width:56px;height:10px;border-radius:9px;transform:translateX(-50%);background:var(--sky)}
.ep-pass-top{background:var(--navy);color:#fff;padding:40px 24px 22px}
.ep-pass-top small{display:block;font-size:10px;font-weight:800;letter-spacing:.16em;text-transform:uppercase;color:var(--peach)}
.ep-pass-top strong{display:block;font-size:44px;font-weight:800;letter-spacing:-.05em;line-height:1;margin-top:8px}
.ep-pass-top span{display:block;font-size:13px;color:rgba(255,255,255,.72);margin-top:6px}
.ep-pass-body{padding:20px 24px 24px;display:grid;gap:16px}
.ep-row{display:flex;justify-content:space-between;gap:12px;font-size:13px;border-bottom:1px dashed var(--line);padding-bottom:10px}
.ep-row em{font-style:normal;color:var(--muted)}
.ep-row b{color:var(--navy);text-align:right}
.ep-qr{display:flex;align-items:center;gap:14px}
.ep-qr-box{position:relative;width:88px;height:88px;border-radius:12px;background:var(--sky);display:flex;align-items:center;justify-content:center;flex:none;overflow:hidden}
.ep-scan{position:absolute;left:8px;right:8px;height:2px;background:var(--warn);box-shadow:0 0 10px var(--warn);animation:ep-scan 2.4s ease-in-out infinite}
.ep-status{display:inline-flex;font-size:12px;font-weight:800;color:var(--warn);background:var(--warn-tint);padding:6px 10px;border-radius:9px}
.ep-qr p{margin:6px 0 0;font-size:12px;line-height:1.45;color:var(--muted)}
.ep-foot{border-top:1px solid var(--line);font-size:13px;color:var(--muted)}
.ep-foot .ep-wrap{display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px;padding-top:20px;padding-bottom:20px}
.ep-foot a{color:var(--muted);text-decoration:none;margin-left:16px}
@keyframes ep-sway{0%,100%{transform:rotate(-4deg)}50%{transform:rotate(2deg)}}
@keyframes ep-scan{0%,100%{top:10px}50%{top:76px}}
@media (max-width:860px){.ep-door{grid-template-columns:1fr;gap:36px;padding:32px 0 56px}.ep-stage{order:-1}.ep-pass{width:260px}.ep-pass-top strong{font-size:38px}}
@media (max-width:620px){.ep-wrap{padding:0 16px}}
@media (prefers-reduced-motion:reduce){.ep-pass,.ep-scan{animation:none}.ep-btn{transition:none}}
`;

function QrMark() {
  return (
    <svg width="64" height="64" viewBox="-1 -1 23 23" aria-hidden="true">
      <path
        fill="#07294C"
        d="M0 0h7v7H0zM1 1v5h5V1zM2 2h3v3H2zM14 0h7v7h-7zM15 1v5h5V1zM16 2h3v3h-3zM0 14h7v7H0zM1 15v5h5v-5zM2 16h3v3H2zM9 0h1v2H9zM11 1h2v1h-2zM8 3h2v2H8zM11 4h1v3h-1zM9 6h1v2H9zM8 9h3v1H8zM12 8h2v2h-2zM15 9h2v1h-2zM18 8h3v1h-3zM0 9h2v1H0zM3 8h2v2H3zM6 10h1v2H6zM9 11h1v3H9zM11 12h3v1h-3zM15 11h1v3h-1zM17 11h2v2h-2zM20 11h1v4h-1zM12 14h2v2h-2zM8 15h2v1H8zM10 17h3v1h-3zM14 16h1v3h-1zM16 15h3v1h-3zM18 17h1v4h-1zM8 19h2v2H8zM11 19h2v1h-2zM15 20h2v1h-2zM20 18h1v1h-1z"
      />
    </svg>
  );
}

function Pass({ kind }: { kind: Kind }) {
  const p = COPY[kind].pass;
  return (
    <div className="ep-stage" aria-hidden="true">
      <span className="ep-lanyard" />
      <div className="ep-pass">
        <div className="ep-pass-top">
          <small>{p.label}</small>
          <strong>{kind}</strong>
          <span>{p.sub}</span>
        </div>
        <div className="ep-pass-body">
          {p.rows.map(([k, v]) => (
            <div className="ep-row" key={k}>
              <em>{k}</em>
              <b>{v}</b>
            </div>
          ))}
          <div className="ep-qr">
            <div className="ep-qr-box">
              <QrMark />
              <span className="ep-scan" />
            </div>
            <div>
              <span className="ep-status">{p.status}</span>
              <p>{p.note}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Message({ kind, inApp }: { kind: Kind; inApp: boolean }) {
  const c = COPY[kind];
  const switchAccount = () => {
    clearSession();
    window.location.assign("/login");
  };
  return (
    <section aria-labelledby="ep-title">
      <span className="ep-code">
        <i />
        {c.code}
      </span>
      <h1 id="ep-title">
        {c.title} <span>{c.highlight}</span>
      </h1>
      <p className="ep-lead">{c.lead}</p>
      <div className="ep-actions">
        {kind === "403" && (
          <button
            type="button"
            className="ep-btn ep-navy"
            onClick={switchAccount}
          >
            Log in with another account
          </button>
        )}
        {inApp ? (
          <Link
            className={`ep-btn ${kind === "403" ? "ep-paper" : "ep-navy"}`}
            to="/dashboard"
          >
            Go to dashboard
          </Link>
        ) : (
          <>
            <Link
              className={`ep-btn ${kind === "403" ? "ep-paper" : "ep-navy"}`}
              to="/"
            >
              Go to homepage
            </Link>
            {kind === "404" && (
              <Link className="ep-btn ep-paper" to="/features">
                See what NeoOps does
              </Link>
            )}
          </>
        )}
      </div>
      <ul className="ep-checks">
        {kind === "404" && !inApp && (
          <>
            <li>
              <span className="ep-dot">→</span>
              <span>
                <b>Running events?</b> See <Link to="/features">features</Link>{" "}
                and <Link to="/pricing">pricing</Link>, or go straight to{" "}
                <Link to="/register">start for free</Link>.
              </span>
            </li>
            <li>
              <span className="ep-dot">→</span>
              <span>
                <b>Looking for gear to rent?</b> The{" "}
                <Link to="/marketplace">event marketplace</Link> is coming soon.
              </span>
            </li>
            <li>
              <span className="ep-dot">→</span>
              <span>
                <b>Already a customer?</b> <Link to="/login">Log in</Link> to
                get back to your bookings, inventory and invoices.
              </span>
            </li>
          </>
        )}
        {kind === "404" && inApp && (
          <li>
            <span className="ep-dot">→</span>
            <span>
              <b>Followed a link?</b> Check it was copied in full. Use the menu
              to find your bookings, inventory and invoices.
            </span>
          </li>
        )}
        {kind === "403" && (
          <>
            <li>
              <span className="ep-dot">→</span>
              <span>
                <b>Signed in to the right business?</b> If you work across
                several businesses, switch to the one that owns this page.
              </span>
            </li>
            <li>
              <span className="ep-dot">→</span>
              <span>
                <b>Need access?</b> Ask the account owner or an admin to update
                your role and permissions.
              </span>
            </li>
            <li>
              <span className="ep-dot">→</span>
              <span>
                <b>Followed a link?</b> It may have been meant for someone else,
                or for a team member with a different role.
              </span>
            </li>
          </>
        )}
      </ul>
      <p className="ep-help">
        Still stuck? Email{" "}
        <a href="mailto:info@neoedgefusion.com">info@neoedgefusion.com</a> and{" "}
        {c.help}
      </p>
    </section>
  );
}

export function ErrorPage({
  kind,
  inApp = false,
}: {
  kind: Kind;
  inApp?: boolean;
}) {
  const door = (
    <div className="ep-wrap ep-door">
      <Message kind={kind} inApp={inApp} />
      <Pass kind={kind} />
    </div>
  );
  if (inApp) {
    return (
      <div className="ep ep-in">
        <style>{STYLES}</style>
        {door}
      </div>
    );
  }
  return (
    <div className="ep ep-page">
      <style>{STYLES}</style>
      <meta name="robots" content="noindex" />
      <header className="ep-wrap ep-head">
        <Link className="ep-brand" to="/" aria-label="NeoOps home">
          <span className="ep-mark">
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M5 18V6l14 12V6"
                stroke="#FFFFFF"
                strokeWidth="2.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="19" cy="5" r="2.4" fill="#FFC17D" />
            </svg>
          </span>
          <span>
            <b>NeoOps</b>
            <small>by NeoEdge Fusion</small>
          </span>
        </Link>
        <Link className="ep-btn ep-navy ep-sm" to="/login">
          Log in
        </Link>
      </header>
      <main className="ep-main">{door}</main>
      <footer className="ep-foot">
        <div className="ep-wrap">
          <span>© {new Date().getFullYear()} NeoEdge Fusion</span>
          {/* Privacy and Terms join these links once those pages exist. */}
          <span>
            <Link to="/">Home</Link>
            <Link to="/pricing">Pricing</Link>
          </span>
        </div>
      </footer>
    </div>
  );
}

export const NotFoundPage = (props: { inApp?: boolean }) => (
  <ErrorPage kind="404" {...props} />
);
export const ForbiddenPage = (props: { inApp?: boolean }) => (
  <ErrorPage kind="403" {...props} />
);
