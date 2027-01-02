export type ActionType = "read" | "write" | "delete";

export function usePermissions(currentUser?: any) {
  const hasPermission = (module: string, action: ActionType) => {
    if (!currentUser) return false;

    // Superusers have full access across the entire platform
    if (currentUser.is_superuser) {
      return true;
    }

    const permissions = currentUser.active_role_permissions;
    if (!permissions) return false;

    // Catch-all override for super admins returned from backend
    if (permissions._all?.includes(action)) {
      return true;
    }

    // Check specific module
    const modulePerms = permissions[module];
    if (!modulePerms) return false;

    // Lists (["read"]) or, from the role editor, flags ({ read: true }).
    return Array.isArray(modulePerms)
      ? modulePerms.includes(action)
      : !!modulePerms[action];
  };

  return { hasPermission };
}

const allows = (perms: any, action: ActionType) =>
  Array.isArray(perms) ? perms.includes(action) : !!perms?.[action];

/** Admins, validators, and any role granted the Validator module (e.g. Support). */
export function canUseValidator(currentUser?: any): boolean {
  if (!currentUser) return false;
  if (currentUser.is_superuser) return true;
  if (["admin", "validator"].includes(currentUser.role)) return true;
  const perms = currentUser.active_role_permissions || {};
  return (
    (perms._all || []).includes("read") || allows(perms.validator_app, "read")
  );
}

/**
 * Validator-only users see nothing but the Validator: the `validator` user
 * type, or a role whose only permission is the Validator module.
 */
export function isValidatorOnly(currentUser?: any): boolean {
  if (!currentUser || currentUser.is_superuser) return false;
  if (currentUser.role === "validator") return true;
  if (currentUser.role === "admin") return false;
  const perms = currentUser.active_role_permissions || {};
  if ((perms._all || []).length) return false;
  const granted = Object.entries(perms)
    .filter(([module, p]) => module !== "dashboard" && allows(p, "read"))
    .map(([module]) => module);
  return granted.length === 1 && granted[0] === "validator_app";
}

/**
 * Which permission module each app page needs (read). The server checks the
 * same modules on every request (backend/users/roles.py); this keeps the
 * menu and the pages in step, and shows the 403 page instead of a page
 * whose data would be refused anyway. First match wins.
 */
export const PAGE_MODULES: [prefix: string, module: string][] = [
  ["/analytics", "reports"],
  ["/reports", "reports"],
  ["/inventory", "inventory"],
  ["/clients", "clients"],
  ["/vendors", "vendors"],
  ["/bookings", "bookings"],
  ["/invoices", "invoices"],
  ["/quotations", "quotations"],
  ["/events", "projects"],
  ["/feedback-forms", "projects"],
  ["/task-checklist", "projects"],
  ["/general-expenses", "expenses"],
  ["/payables", "payments"],
  ["/payments", "payments"],
  ["/rental-settings", "settings"],
];

/** The app's own pages (signed in). Anything else is a 404. */
export const APP_PAGE_PREFIXES = [
  "/dashboard",
  "/scanner",
  "/settings",
  "/support",
  "/validation",
  "/superadmin",
  ...PAGE_MODULES.map(([prefix]) => prefix),
];

const matchesPrefix = (path: string, prefix: string) =>
  path === prefix || path.startsWith(`${prefix}/`);

export const isAppPage = (path: string) =>
  APP_PAGE_PREFIXES.some((prefix) => matchesPrefix(path, prefix));

export function pageModule(path: string): string | undefined {
  return PAGE_MODULES.find(([prefix]) => matchesPrefix(path, prefix))?.[1];
}

/** May this user open this page? Pages without a module are open to all
 * members; Settings needs Settings or Team. */
export function canOpenPage(currentUser: any, path: string): boolean {
  if (!currentUser) return true; // still loading: the server decides
  if (currentUser.is_superuser || currentUser.role === "admin") return true;
  const perms = currentUser.active_role_permissions || {};
  const can = (module: string) =>
    (perms._all || []).includes("read") || allows(perms[module], "read");
  if (matchesPrefix(path, "/settings")) return can("settings") || can("team");
  const module = pageModule(path);
  return module ? can(module) : true;
}

/** May this user see money totals (revenue, profit, Cash collected)? */
export function canSeeMoney(currentUser: any): boolean {
  if (!currentUser) return false;
  if (currentUser.is_superuser || currentUser.role === "admin") return true;
  const perms = currentUser.active_role_permissions || {};
  return (perms._all || []).includes("read") || allows(perms.reports, "read");
}

/** May this user see a project's costs (Expenses & P&L)? Expenses or
 * Reports; Operations can't. */
export function canSeeProjectExpenses(currentUser: any): boolean {
  if (!currentUser) return false;
  if (currentUser.is_superuser || currentUser.role === "admin") return true;
  const perms = currentUser.active_role_permissions || {};
  return (
    (perms._all || []).includes("read") ||
    allows(perms.expenses, "read") ||
    allows(perms.reports, "read")
  );
}
