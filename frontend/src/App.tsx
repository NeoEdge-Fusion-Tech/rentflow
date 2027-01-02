/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from "react";
import {
  BrowserRouter as Router,
  Routes,
  Route,
  useLocation,
  useNavigate,
  Navigate,
} from "react-router-dom";
import { Sidebar } from "./components/Sidebar";
import {
  canOpenPage,
  isAppPage,
  isValidatorOnly,
} from "./context/usePermissions";
import { ForbiddenPage, NotFoundPage } from "./pages/ErrorPage";
import { Dashboard } from "./pages/Dashboard";
import { Inventory } from "./pages/Inventory";
import { Clients } from "./pages/Clients";
import { Vendors } from "./pages/Vendors";
import { Bookings } from "./pages/Bookings";
import { Invoices } from "./pages/Invoices";
import { InvoiceEditor } from "./pages/InvoiceEditor";
import { InvoicePreview } from "./pages/InvoicePreview";
import { Quotations } from "./pages/Quotations";
import { QuotationEditor } from "./pages/QuotationEditor";
import { QuotationPreview } from "./pages/QuotationPreview";
import { Events } from "./pages/Events";
import { EventDetail } from "./pages/EventDetail";
import { GeneralExpenses } from "./pages/GeneralExpenses";
import { Payables } from "./pages/Payables";
import { TaskChecklist } from "./pages/TaskChecklist";
import { Support } from "./pages/Support";
import { Payments } from "./pages/Payments";
import { Settings } from "./pages/Settings";
import { BookingSettings } from "./pages/BookingSettings";
import { Validation } from "./pages/Validation";
import { BookingValidation } from "./pages/Validation/BookingValidation";
import { Organizations } from "./pages/SuperAdmin/Organizations";
import { OrganizationDetail } from "./pages/SuperAdmin/OrganizationDetail";
import { Users as SuperAdminUsers } from "./pages/SuperAdmin/Users";
import { Admins as SuperAdminAdmins } from "./pages/SuperAdmin/Admins";
import { Currencies } from "./pages/SuperAdmin/Currencies";
import { MarketplaceTags } from "./pages/SuperAdmin/MarketplaceTags";
import { SubscriptionBanner } from "./components/SubscriptionBanner";
import { PendingVendorReviewsBanner } from "./components/VendorReviews";
import { Dashboard as SuperAdminDashboard } from "./pages/SuperAdmin/Dashboard";
import { Bookings as SuperAdminBookings } from "./pages/SuperAdmin/Bookings";
import { Invoices as SuperAdminInvoices } from "./pages/SuperAdmin/Invoices";
import { Quotations as SuperAdminQuotations } from "./pages/SuperAdmin/Quotations";
import { Subscriptions as SuperAdminSubscriptions } from "./pages/SuperAdmin/Subscriptions";
import { SubscriptionPlans as SuperAdminSubscriptionPlans } from "./pages/SuperAdmin/SubscriptionPlans";
import { GlobalConfig } from "./pages/SuperAdmin/GlobalConfig";
import { Revenue as SuperAdminRevenue } from "./pages/SuperAdmin/Revenue";
import { UserOrganizationSelector } from "./components/UserOrganizationSelector";
import { Login } from "./pages/Login";
import { Register } from "./pages/Register";
import { Onboarding } from "./pages/Onboarding";
import { VerifyEmail } from "./pages/VerifyEmail";
import { ForgotPassword } from "./pages/ForgotPassword";
import { ResetPassword } from "./pages/ResetPassword";
import { SetPassword } from "./pages/SetPassword";
import {
  Menu,
  Bell,
  User,
  LogOut,
  Settings as SettingsIcon,
  X,
  AlertCircle,
} from "lucide-react";
import { ThemeToggle } from "./components/ThemeToggle";
import { UserHint } from "./components/UserHint";
import { NotificationService, AuthService, clearSession } from "./api";
import { useTheme } from "./context/ThemeContext";
import { useNotification } from "./context/NotificationContext";

import { Pricing } from "./pages/Pricing";
import { Features } from "./pages/Features";
import { About } from "./pages/About";

import { FeedbackForms } from "./pages/FeedbackForms";
import { PublicFeedback } from "./pages/PublicFeedback";
import { PublicInvoiceView } from "./pages/PublicInvoiceView";
import { CustomerBooking } from "./pages/CustomerBooking";
import { setCacheOrg } from "./components/Loading";
import { Landing } from "./pages/Landing";
import { Analytics } from "./pages/Analytics";
import { ReportDetail, Reports } from "./pages/Reports";
import { EventBudgetCalculator } from "./pages/EventBudgetCalculator";
import { PublicRentals } from "./pages/PublicRentals";
import { PublicRentalCheckout } from "./pages/PublicRentalCheckout";
import { PublicPaymentComplete } from "./pages/PublicPaymentComplete";
import { ClientPortalLogin } from "./pages/ClientPortalLogin";
import { ClientPortalDashboard } from "./pages/ClientPortalDashboard";
import { Marketplace } from "./pages/Marketplace";
import { ComingSoonMask } from "./components/ComingSoonMask";
import { PwaProvider } from "./context/PwaContext";
import { PwaBanner } from "./components/PwaBanner";
import { Footer } from "./components/Footer";

function AppLayout() {
  const { theme, toggleTheme } = useTheme();
  const { showNotification, showConfirm } = useNotification();
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [showNotifications, setShowNotifications] = useState(false);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [profileData, setProfileData] = useState({
    first_name: "",
    last_name: "",
    email: "",
  });

  const location = useLocation();
  const navigate = useNavigate();

  const hasToken = !!(
    localStorage.getItem("token") || sessionStorage.getItem("token")
  );
  const isKnownPublicPage =
    [
      "/",
      "/pricing",
      "/features",
      "/about",
      "/event-budget-calculator",
      "/budget-calculator",
      "/login",
      "/register",
      "/onboarding",
      "/verify-email",
      "/forgot-password",
      "/reset-password",
      "/set-password",
    ].includes(location.pathname) ||
    location.pathname.startsWith("/f/") ||
    location.pathname.startsWith("/i/") ||
    location.pathname.startsWith("/q/") ||
    location.pathname.startsWith("/b/") ||
    location.pathname.startsWith("/marketplace") ||
    location.pathname.startsWith("/public/store/") ||
    location.pathname.startsWith("/public/organizations/");
  // A wrong address: visitors get the 404 page (not the sign-in page), and
  // signed-in people get it inside the app.
  const isUnknownPage = !isKnownPublicPage && !isAppPage(location.pathname);
  const isAuthRoute = isKnownPublicPage || (isUnknownPage && !hasToken);
  // Public pages anyone may view, signed in or not (no dashboard redirect).
  const isPublicPage =
    location.pathname === "/pricing" ||
    location.pathname === "/event-budget-calculator" ||
    location.pathname === "/budget-calculator" ||
    location.pathname.startsWith("/f/") ||
    location.pathname.startsWith("/i/") ||
    location.pathname.startsWith("/q/") ||
    location.pathname.startsWith("/b/") ||
    location.pathname.startsWith("/marketplace") ||
    location.pathname.startsWith("/public/store/") ||
    location.pathname.startsWith("/public/organizations/") ||
    (isUnknownPage && !hasToken);

  // Validator-only users can't open the rest of the app.
  useEffect(() => {
    if (
      currentUser &&
      isValidatorOnly(currentUser) &&
      !isAuthRoute &&
      !location.pathname.startsWith("/validation")
    ) {
      navigate("/validation", { replace: true });
    }
  }, [currentUser, location.pathname]);

  // Super admins work at platform level only: organization pages
  // (bookings, inventory, expenses...) are each organization's own.
  useEffect(() => {
    if (
      currentUser?.is_superuser &&
      !isAuthRoute &&
      !isPublicPage &&
      !location.pathname.startsWith("/superadmin")
    ) {
      navigate("/superadmin", { replace: true });
    }
  }, [currentUser?.is_superuser, location.pathname, isAuthRoute, isPublicPage]);

  useEffect(() => {
    const token =
      localStorage.getItem("token") || sessionStorage.getItem("token");
    if (!token && !isAuthRoute) {
      navigate("/login");
    } else if (
      token &&
      isAuthRoute &&
      !isPublicPage &&
      location.pathname !== "/onboarding"
    ) {
      navigate("/dashboard", { replace: true });
    }

    if (token) {
      // After /me: loading the app can generate notifications (e.g. annual
      // reports on the first visit of the year), so fetch them afterwards.
      fetchMe().finally(fetchNotifications);
    }
  }, [location.pathname, navigate, isAuthRoute]);

  // Other parts of the app ask the bell to reload (e.g. annual reports
  // were just generated, opened or dismissed).
  useEffect(() => {
    const onRefresh = () => fetchNotifications();
    window.addEventListener("notifications:refresh", onRefresh);
    return () => window.removeEventListener("notifications:refresh", onRefresh);
  }, []);

  const fetchNotifications = async () => {
    try {
      const res = await NotificationService.getAll();
      setNotifications(res.data.results || res.data);
    } catch (e) {
      console.error(e);
    }
  };

  const fetchMe = async () => {
    try {
      const res = await AuthService.getMe();
      setCurrentUser(res.data);
      // Saved lists belong to one company: switching clears them.
      setCacheOrg(res.data?.organization?.id ?? res.data?.organization);
      setProfileData({
        first_name: res.data.first_name || "",
        last_name: res.data.last_name || "",
        email: res.data.email || "",
      });
      localStorage.setItem("currencySymbol", res.data.currency_symbol || "$");

      if (
        isValidatorOnly(res.data) &&
        !location.pathname.startsWith("/validation")
      ) {
        navigate("/validation", { replace: true });
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleUpdateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await AuthService.updateMe({
        first_name: profileData.first_name,
        last_name: profileData.last_name,
      });
      setShowProfileModal(false);
      fetchMe();
      showNotification("Profile updated successfully!", "success");
    } catch (e) {
      console.error(e);
      showNotification("Failed to update profile.", "error");
    }
  };

  const handleDeleteAccount = async () => {
    showConfirm({
      title: "Delete Account",
      message:
        "Are you absolutely sure you want to delete your account? This action cannot be undone.",
      type: "danger",
      confirmText: "Delete My Account",
      onConfirm: async () => {
        try {
          await AuthService.deleteMe();
          clearSession();
          navigate("/login");
        } catch (e) {
          console.error(e);
          showNotification("Failed to delete account.", "error");
        }
      },
    });
  };

  const handleLogout = () => {
    clearSession();
    navigate("/login");
  };

  const unreadCount = notifications.filter((n) => !n.is_read).length;

  if (isAuthRoute) {
    return (
      <div className="flex flex-col min-h-screen bg-[var(--bg-app)] transition-colors duration-300">
        <PwaBanner showInstall={false} />
        <div className="flex-1 flex flex-col">
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/pricing" element={<Pricing />} />
            <Route path="/features" element={<Features />} />
            <Route path="/about" element={<About />} />
            <Route
              path="/event-budget-calculator"
              element={<EventBudgetCalculator />}
            />
            <Route
              path="/budget-calculator"
              element={<EventBudgetCalculator />}
            />

            <Route path="/login" element={<Login />} />
            <Route path="/register" element={<Register />} />
            <Route path="/verify-email" element={<VerifyEmail />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/set-password" element={<SetPassword />} />
            <Route path="/onboarding" element={<Onboarding />} />
            <Route path="/f/:uuid" element={<PublicFeedback />} />
            <Route path="/i/:token" element={<PublicInvoiceView />} />
            <Route
              path="/q/:token"
              element={<PublicInvoiceView kind="quotation" />}
            />
            <Route path="/b/:token" element={<CustomerBooking />} />

            {/* Public Rentals / Marketplace */}
            <Route
              path="/marketplace"
              element={
                <ComingSoonMask type="marketplace">
                  <Marketplace />
                </ComingSoonMask>
              }
            />
            <Route
              path="/public/store/:identifier"
              element={
                <ComingSoonMask type="storefront">
                  <PublicRentals />
                </ComingSoonMask>
              }
            />
            <Route
              path="/public/store/:identifier/checkout"
              element={
                <ComingSoonMask type="storefront">
                  <PublicRentalCheckout />
                </ComingSoonMask>
              }
            />
            <Route
              path="/public/store/:identifier/payment/complete"
              element={
                <ComingSoonMask type="storefront">
                  <PublicPaymentComplete />
                </ComingSoonMask>
              }
            />
            <Route
              path="/public/store/:identifier/login"
              element={
                <ComingSoonMask type="storefront">
                  <ClientPortalLogin />
                </ComingSoonMask>
              }
            />
            <Route
              path="/public/store/:identifier/portal"
              element={
                <ComingSoonMask type="storefront">
                  <ClientPortalDashboard />
                </ComingSoonMask>
              }
            />
            {/* Backward compatibility */}
            <Route
              path="/public/organizations/:org_id/rentals"
              element={
                <ComingSoonMask type="storefront">
                  <PublicRentals />
                </ComingSoonMask>
              }
            />
            <Route
              path="/public/organizations/:org_id/checkout"
              element={
                <ComingSoonMask type="storefront">
                  <PublicRentalCheckout />
                </ComingSoonMask>
              }
            />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </div>
        {location.pathname !== "/" && !isUnknownPage && <Footer />}
      </div>
    );
  }

  return (
    <div className="fixed inset-0 flex bg-[var(--bg-app)] text-[var(--text-main)] overflow-hidden transition-colors duration-300">
      <PwaBanner />
      <Sidebar
        isOpen={isSidebarOpen}
        toggle={() => setIsSidebarOpen(!isSidebarOpen)}
        isSuperuser={currentUser?.is_superuser}
        currentUser={currentUser}
      />

      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Header */}
        <header className="z-40 h-16 bg-[var(--bg-surface)] border-b border-[var(--border-soft)] flex items-center px-4 lg:px-8 shrink-0 transition-colors duration-300">
          <button
            onClick={() => setIsSidebarOpen(true)}
            className="p-2 text-[var(--text-muted)] hover:bg-[var(--border-subtle)] rounded-lg lg:hidden"
          >
            <Menu className="w-6 h-6" />
          </button>
          <div className="ml-4 lg:ml-0 flex-1 flex items-center gap-4">
            <div className="relative max-w-md hidden md:block">
              {/* Global search could go here */}
            </div>
          </div>
          <div className="flex items-center gap-2 md:gap-4">
            <ThemeToggle className="bg-transparent border-0 shadow-none p-2 rounded-full hover:bg-[var(--border-subtle)]" />

            <div className="relative">
              <button
                onClick={() => setShowNotifications(!showNotifications)}
                className="relative p-2 text-[var(--text-muted)] hover:bg-[var(--bg-app)] rounded-full transition-colors"
              >
                <Bell className="w-5 h-5 text-[var(--text-main)]" />
                {unreadCount > 0 && (
                  <span className="absolute top-1 right-1 w-2 h-2 bg-brand-primary rounded-full ring-2 ring-[var(--bg-surface)]"></span>
                )}
              </button>

              {showNotifications && (
                <div className="absolute right-0 sm:right-0 fixed sm:absolute left-0 sm:left-auto top-[60px] sm:top-full mt-2 w-full sm:w-80 bg-[var(--bg-surface)] rounded-xl shadow-xl border border-[var(--border-soft)] z-50 overflow-hidden animate-in fade-in slide-in-from-top-2 duration-200">
                  <div className="p-4 border-b border-[var(--border-soft)] flex justify-between items-center bg-[var(--bg-app)]/50">
                    <h3 className="font-bold text-[var(--text-main)] text-sm">
                      Notifications
                    </h3>
                    {unreadCount > 0 && (
                      <button
                        onClick={async () => {
                          await NotificationService.markAllRead();
                          fetchNotifications();
                        }}
                        className="text-xs text-brand-primary font-medium hover:text-brand-accent transition-colors"
                      >
                        Mark all read
                      </button>
                    )}
                  </div>
                  <div className="max-h-96 overflow-y-auto">
                    {notifications.length === 0 ? (
                      <div className="p-8 text-center text-sm text-[var(--text-muted)]">
                        No notifications yet.
                      </div>
                    ) : (
                      notifications.map((notif: any) => (
                        <div
                          key={notif.id}
                          onClick={async () => {
                            if (notif.link) {
                              setShowNotifications(false);
                              navigate(notif.link);
                            }
                            if (!notif.is_read) {
                              await NotificationService.markRead(notif.id);
                              fetchNotifications();
                            }
                          }}
                          className={`p-4 border-b border-[var(--border-subtle)] last:border-0 hover:bg-[var(--bg-app)] transition-colors cursor-pointer ${
                            notif.is_read ? "opacity-70" : "bg-brand-primary/5"
                          }`}
                        >
                          <p
                            className={`text-sm ${
                              notif.is_read
                                ? "text-[var(--text-muted)]"
                                : "text-[var(--text-main)] font-medium"
                            }`}
                          >
                            {notif.title || "Notification"}
                          </p>
                          <p className="text-xs text-[var(--text-muted)] mt-1 line-clamp-2">
                            {notif.message}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="text-right hidden sm:block border-l border-[var(--border-soft)] pl-4 ml-2">
              <p className="text-sm font-bold text-[var(--text-main)]">
                {currentUser
                  ? `${currentUser.first_name} ${currentUser.last_name}`
                  : "NeoOps User"}
              </p>
              <p className="text-xs text-[var(--text-muted)] capitalize">
                {currentUser?.role || "Operator"}
              </p>
            </div>

            <div className="relative">
              <button
                onClick={() => setShowProfileMenu(!showProfileMenu)}
                className="w-10 h-10 rounded-2xl bg-brand-primary flex items-center justify-center text-brand-accent font-bold shadow-lg shadow-brand-primary/10 hover:opacity-90 transition-opacity"
              >
                {currentUser?.first_name?.[0] || "U"}
              </button>

              {showProfileMenu && (
                <div className="absolute right-0 mt-2 w-56 bg-[var(--bg-surface)] rounded-xl shadow-xl border border-[var(--border-soft)] z-50 overflow-hidden animate-in fade-in slide-in-from-top-2 duration-200">
                  <div className="p-4 border-b border-[var(--border-soft)] bg-[var(--bg-app)]/50">
                    <p className="font-bold text-[var(--text-main)] text-sm truncate">
                      {currentUser?.email}
                    </p>
                  </div>
                  <div className="p-2 space-y-1">
                    <button
                      onClick={() => {
                        setShowProfileMenu(false);
                        setShowProfileModal(true);
                      }}
                      className="w-full text-left px-3 py-2 text-sm text-[var(--text-main)] hover:bg-[var(--bg-app)] flex items-center gap-2 rounded-lg transition-colors"
                    >
                      <User className="w-4 h-4 text-[var(--text-muted)]" />{" "}
                      Manage Profile
                    </button>
                    <button
                      onClick={() => {
                        setShowProfileMenu(false);
                        navigate("/settings");
                      }}
                      className="w-full text-left px-3 py-2 text-sm text-[var(--text-main)] hover:bg-[var(--bg-app)] flex items-center gap-2 rounded-lg transition-colors"
                    >
                      <SettingsIcon className="w-4 h-4 text-[var(--text-muted)]" />{" "}
                      Workspace Settings
                    </button>
                    <div className="border-t border-[var(--border-subtle)] my-1"></div>
                    <button
                      onClick={handleLogout}
                      className="w-full text-left px-3 py-2 text-sm text-rose-500 hover:bg-rose-500/10 flex items-center gap-2 rounded-lg transition-colors font-medium"
                    >
                      <LogOut className="w-4 h-4 text-rose-500" /> Log out
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Main Content */}
        <main className="flex-1 overflow-y-auto p-4 pb-20 lg:p-8 flex flex-col">
          <div className="max-w-7xl mx-auto flex-1 w-full">
            {currentUser && !currentUser.is_superuser && (
              <SubscriptionBanner
                state={currentUser.subscription_state}
                canManage={currentUser.role !== "staff"}
              />
            )}
            {currentUser &&
              !currentUser.is_superuser &&
              currentUser.organization_id && (
                <PendingVendorReviewsBanner key={currentUser.organization_id} />
              )}
            {currentUser && !canOpenPage(currentUser, location.pathname) ? (
              // The server refuses this page's data for this role anyway.
              <ForbiddenPage inApp />
            ) : (
              <Routes>
                <Route path="/dashboard" element={<Dashboard />} />
                <Route path="/inventory" element={<Inventory />} />
                <Route path="/clients" element={<Clients />} />
                <Route path="/vendors" element={<Vendors />} />
                <Route path="/bookings" element={<Bookings />} />
                <Route path="/invoices" element={<Invoices />} />
                <Route path="/invoices/new" element={<InvoiceEditor />} />
                <Route path="/invoices/:id/edit" element={<InvoiceEditor />} />
                <Route
                  path="/invoices/:id/preview"
                  element={<InvoicePreview />}
                />
                <Route path="/quotations" element={<Quotations />} />
                <Route path="/quotations/new" element={<QuotationEditor />} />
                <Route
                  path="/quotations/:id/edit"
                  element={<QuotationEditor />}
                />
                <Route
                  path="/quotations/:id/preview"
                  element={<QuotationPreview />}
                />
                <Route path="/events" element={<Events />} />
                <Route path="/events/:id" element={<EventDetail />} />
                <Route path="/general-expenses" element={<GeneralExpenses />} />
                <Route path="/payables" element={<Payables />} />
                <Route path="/analytics" element={<Analytics />} />
                <Route path="/reports" element={<Reports />} />
                <Route path="/reports/now/:kind" element={<ReportDetail />} />
                <Route path="/reports/:id" element={<ReportDetail />} />
                <Route path="/feedback-forms" element={<FeedbackForms />} />
                <Route path="/task-checklist" element={<TaskChecklist />} />
                <Route path="/support" element={<Support />} />
                <Route path="/payments" element={<Payments />} />
                {/* The scanner now lives inside the Validator. */}
                <Route
                  path="/scanner"
                  element={<Navigate to="/validation" replace />}
                />
                <Route path="/settings" element={<Settings />} />
                <Route path="/rental-settings" element={<BookingSettings />} />
                <Route path="/validation" element={<Validation />} />
                <Route path="/validation/:id" element={<BookingValidation />} />

                {/* Super Admin Routes */}
                <Route path="/superadmin" element={<SuperAdminDashboard />} />
                <Route
                  path="/superadmin/organizations"
                  element={<Organizations />}
                />
                <Route
                  path="/superadmin/organizations/:id"
                  element={<OrganizationDetail />}
                />
                <Route path="/superadmin/users" element={<SuperAdminUsers />} />
                <Route
                  path="/superadmin/admins"
                  element={<SuperAdminAdmins />}
                />
                <Route path="/superadmin/currencies" element={<Currencies />} />
                <Route
                  path="/superadmin/marketplace-tags"
                  element={<MarketplaceTags />}
                />
                <Route
                  path="/superadmin/bookings"
                  element={<SuperAdminBookings />}
                />
                <Route
                  path="/superadmin/invoices"
                  element={<SuperAdminInvoices />}
                />
                <Route
                  path="/superadmin/quotations"
                  element={<SuperAdminQuotations />}
                />
                <Route
                  path="/superadmin/subscriptions"
                  element={<SuperAdminSubscriptions />}
                />
                <Route
                  path="/superadmin/subscription-plans"
                  element={<SuperAdminSubscriptionPlans />}
                />
                <Route
                  path="/superadmin/global-config"
                  element={<GlobalConfig />}
                />
                <Route
                  path="/superadmin/revenue"
                  element={<SuperAdminRevenue />}
                />
                <Route path="*" element={<NotFoundPage inApp />} />
              </Routes>
            )}
          </div>
          <Footer className="mt-8" />
        </main>
      </div>

      <UserHint />

      {/* Profile Management Modal */}
      {showProfileModal && (
        <div className="fixed inset-0 bg-[var(--bg-app)]/80 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--bg-surface)] rounded-2xl max-w-md w-full max-h-[90vh] flex flex-col overflow-hidden shadow-2xl animate-in zoom-in-95 duration-200 border border-[var(--border-soft)]">
            <div className="flex items-center justify-between p-6 border-b border-[var(--border-soft)] shrink-0">
              <h2 className="text-xl font-bold text-[var(--text-main)]">
                My Profile
              </h2>
              <button
                onClick={() => setShowProfileModal(false)}
                className="text-[var(--text-muted)] hover:text-[var(--text-main)] transition-colors p-1 rounded-lg hover:bg-[var(--bg-app)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1 min-h-0">
              <form
                id="profile-form"
                onSubmit={handleUpdateProfile}
                className="space-y-4"
              >
                <div className="flex gap-4">
                  <div className="flex-1">
                    <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                      First Name
                    </label>
                    <input
                      type="text"
                      value={profileData.first_name}
                      onChange={(e) =>
                        setProfileData({
                          ...profileData,
                          first_name: e.target.value,
                        })
                      }
                      className="w-full border border-[var(--border-soft)] rounded-xl p-2.5 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)] transition-colors"
                    />
                  </div>
                  <div className="flex-1">
                    <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                      Last Name
                    </label>
                    <input
                      type="text"
                      value={profileData.last_name}
                      onChange={(e) =>
                        setProfileData({
                          ...profileData,
                          last_name: e.target.value,
                        })
                      }
                      className="w-full border border-[var(--border-soft)] rounded-xl p-2.5 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)] transition-colors"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    Email{" "}
                    <span className="text-[var(--text-muted)] opacity-60 font-normal">
                      (Cannot be changed directly)
                    </span>
                  </label>
                  <input
                    type="email"
                    value={profileData.email}
                    disabled
                    className="w-full border border-[var(--border-soft)] rounded-xl p-2.5 outline-none bg-[var(--bg-app)] opacity-60 text-[var(--text-main)]"
                  />
                </div>
              </form>

              <div className="mt-6 pt-6 border-t border-[var(--border-soft)]">
                <h3 className="text-sm font-bold text-rose-500 mb-2 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4" /> Danger Zone
                </h3>
                <p className="text-xs text-[var(--text-muted)] mb-4">
                  Once you delete your account, there is no going back. Please
                  be certain.
                </p>
                <button
                  onClick={handleDeleteAccount}
                  className="w-full py-2.5 bg-rose-500/10 text-rose-500 font-bold rounded-xl border border-rose-500/20 hover:bg-rose-500/20 transition-colors"
                >
                  Delete My Account
                </button>
              </div>
            </div>

            <div className="flex justify-end gap-3 p-6 border-t border-[var(--border-soft)] shrink-0">
              <button
                type="button"
                onClick={() => setShowProfileModal(false)}
                className="px-5 py-2.5 text-[var(--text-muted)] font-medium hover:bg-[var(--bg-app)] rounded-xl transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="profile-form"
                disabled={
                  !profileData.first_name?.trim() ||
                  !profileData.last_name?.trim()
                }
                className="px-5 py-2.5 bg-brand-primary text-white font-medium rounded-xl hover:opacity-90 transition-opacity shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <PwaProvider>
      <Router>
        <AppLayout />
      </Router>
    </PwaProvider>
  );
}
