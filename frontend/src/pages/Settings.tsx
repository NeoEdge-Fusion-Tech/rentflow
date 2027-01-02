import React, { useState, useEffect, useRef, useCallback } from "react";
import { firstError, passwordProblem } from "../components/PasswordField";
import { DeletionLog } from "../components/DeletionLog";
import { useSearchParams } from "react-router-dom";
import Cropper from "react-easy-crop";
import getCroppedImg from "../utils/cropImage";
import { useNotification } from "../context/NotificationContext";
import {
  Building,
  Upload,
  CreditCard,
  Shield,
  Check,
  Plus,
  X,
  Trash2,
  Landmark,
  Edit2,
  AlertTriangle,
} from "lucide-react";
import {
  UserService,
  AuthService,
  OrganizationService,
  CurrencyService,
  BankAccountService,
  PaymentService,
  RoleService,
} from "../api";
import { format } from "date-fns";

import { PricingCards } from "../components/PricingCards";

// IANA time zones with their current UTC offset, e.g. "(UTC+01:00) Africa/Lagos".
const timeZoneOptions = (current?: string) => {
  let zones: string[] = [];
  try {
    zones = (Intl as any).supportedValuesOf("timeZone");
  } catch {
    zones = [];
  }
  if (!zones.length) zones = ["Africa/Lagos", "UTC"];
  if (current && !zones.includes(current)) zones = [current, ...zones];
  const offsetOf = (tz: string) => {
    try {
      const part = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        timeZoneName: "longOffset",
      })
        .formatToParts(new Date())
        .find((p) => p.type === "timeZoneName")?.value;
      return part === "GMT" ? "+00:00" : (part || "").replace("GMT", "");
    } catch {
      return "";
    }
  };
  return zones
    .map((tz) => {
      const offset = offsetOf(tz);
      return {
        value: tz,
        offset,
        label: `(UTC${offset}) ${tz.replace(/_/g, " ")}`,
      };
    })
    .sort((a, b) => {
      const mins = (o: string) => {
        const m = o.match(/([+-])(\d{2}):(\d{2})/);
        return m ? (m[1] === "-" ? -1 : 1) * (+m[2] * 60 + +m[3]) : 0;
      };
      return mins(a.offset) - mins(b.offset) || a.value.localeCompare(b.value);
    });
};

// What each permission module covers, as the role editor shows it. The
// server checks the same modules (backend/users/roles.py).
const MODULE_LABELS: Record<string, string> = {
  dashboard: "Dashboard",
  bookings: "Bookings",
  invoices: "Invoices & receipts",
  quotations: "Quotations",
  inventory: "Inventory",
  clients: "Clients",
  vendors: "Vendors",
  projects: "Projects & their costs",
  expenses: "General expenses",
  payments: "Payments & Payables",
  reports: "Revenue, analytics & reports",
  team: "Team & roles",
  settings: "Company settings",
  validator_app: "Validator",
};

export function Settings() {
  const { showNotification, showConfirm } = useNotification();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  // ?tab=billing / team / roles opens that tab (links from emails and
  // notifications).
  const TAB_FROM_PARAM: Record<string, string> = {
    billing: "Billing & Plans",
    team: "Team",
    roles: "Roles & Permissions",
  };
  const [activeTab, setActiveTab] = useState(
    (tabParam && TAB_FROM_PARAM[tabParam]) || "Workspace",
  );

  useEffect(() => {
    if (tabParam && TAB_FROM_PARAM[tabParam]) {
      setActiveTab(TAB_FROM_PARAM[tabParam]);
    } else if (!tabParam && activeTab === "Billing & Plans") {
      setActiveTab("Workspace");
    }
  }, [tabParam]);

  const [users, setUsers] = useState<any[]>([]);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [roles, setRoles] = useState<any[]>([]);
  const [showRoleModal, setShowRoleModal] = useState(false);
  const [editingRole, setEditingRole] = useState<any>(null);
  const [roleForm, setRoleForm] = useState<{
    name: string;
    description: string;
    permissions: Record<
      string,
      { read: boolean; write: boolean; delete: boolean }
    >;
  }>({
    name: "",
    description: "",
    permissions: {
      dashboard: { read: true, write: false, delete: false },
      bookings: { read: false, write: false, delete: false },
      invoices: { read: false, write: false, delete: false },
      quotations: { read: false, write: false, delete: false },
      inventory: { read: false, write: false, delete: false },
      clients: { read: false, write: false, delete: false },
      vendors: { read: false, write: false, delete: false },
      projects: { read: false, write: false, delete: false },
      expenses: { read: false, write: false, delete: false },
      payments: { read: false, write: false, delete: false },
      team: { read: false, write: false, delete: false },
      settings: { read: false, write: false, delete: false },
      reports: { read: false, write: false, delete: false },
      validator_app: { read: false, write: false, delete: false },
    },
  });

  const [showChangeRoleModal, setShowChangeRoleModal] = useState(false);
  const [userToChangeRole, setUserToChangeRole] = useState<any>(null);
  const [showAddUserModal, setShowAddUserModal] = useState(false);

  const [newUser, setNewUser] = useState({
    first_name: "",
    last_name: "",
    email: "",
    password: "",
    role: "",
  });

  // Password Reset Modal state
  const [isPasswordModalOpen, setIsPasswordModalOpen] = useState(false);
  const [selectedUser, setSelectedUser] = useState<any>(null);
  const [newPassword, setNewPassword] = useState("");
  const [isSettingPassword, setIsSettingPassword] = useState(false);

  const [myProfilePassword, setMyProfilePassword] = useState({
    current_password: "",
    new_password: "",
  });
  const [isChangingPassword, setIsChangingPassword] = useState(false);

  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [profileForm, setProfileForm] = useState({
    first_name: "",
    last_name: "",
    email: "",
  });
  const [savingProfile, setSavingProfile] = useState(false);
  useEffect(() => {
    if (currentUser)
      setProfileForm({
        first_name: currentUser.first_name || "",
        last_name: currentUser.last_name || "",
        email: currentUser.email || "",
      });
  }, [currentUser]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      const res = await AuthService.updateMe({
        first_name: profileForm.first_name.trim(),
        last_name: profileForm.last_name.trim(),
        email: profileForm.email.trim(),
      });
      setCurrentUser(res.data);
      showNotification(
        res.data.email !== currentUser?.email
          ? `Saved. Sign in with ${res.data.email} from now on.`
          : "Profile saved.",
        "success",
      );
    } catch (err: any) {
      showNotification(
        firstError(err.response?.data, "Couldn't save your profile."),
        "error",
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!myProfilePassword.current_password || !myProfilePassword.new_password)
      return;
    if (myProfilePassword.new_password !== confirmNewPassword) {
      showNotification("The two new passwords don't match.", "warning");
      return;
    }
    const problem = passwordProblem(myProfilePassword.new_password);
    if (problem) {
      showNotification(problem, "warning");
      return;
    }
    try {
      setIsChangingPassword(true);
      await AuthService.changePassword(myProfilePassword);
      showNotification("Password changed successfully.", "success");
      setMyProfilePassword({ current_password: "", new_password: "" });
      setConfirmNewPassword("");
    } catch (err: any) {
      showNotification(
        firstError(err.response?.data, "Failed to change password."),
        "error",
      );
    } finally {
      setIsChangingPassword(false);
    }
  };

  const [org, setOrg] = useState<any>(null);
  const [currencies, setCurrencies] = useState<any[]>([]);
  const currencySymbol = localStorage.getItem("currencySymbol") || "$";
  const [isUploadingLogo, setIsUploadingLogo] = useState(false);
  const logoInputRef = useRef<HTMLInputElement>(null);

  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [croppedAreaPixels, setCroppedAreaPixels] = useState<any>(null);
  const [isCropModalOpen, setIsCropModalOpen] = useState(false);
  const [logoImageToCrop, setLogoImageToCrop] = useState<string | null>(null);

  const [subscriptionDetails, setSubscriptionDetails] = useState<any>(null);
  const [subscriptionPayments, setSubscriptionPayments] = useState<any[]>([]);
  const [subscriptionPlans, setSubscriptionPlans] = useState<any[]>([]);

  useEffect(() => {
    if (activeTab === "Billing & Plans" && currentUser) {
      PaymentService.getOrganizationSubscription()
        .then((res) => setSubscriptionDetails(res.data))
        .catch(console.error);
      PaymentService.getSubscriptionPayments()
        .then((res) => setSubscriptionPayments(res.data.results || res.data))
        .catch(console.error);
      UserService.getSubscriptionPlans()
        .then((res) =>
          setSubscriptionPlans(
            (res.data.results || res.data).filter((p: any) => p.is_active),
          ),
        )
        .catch(console.error);
    }
  }, [activeTab, currentUser]);

  const [bankAccounts, setBankAccounts] = useState<any[]>([]);
  const [isBankModalOpen, setIsBankModalOpen] = useState(false);
  const [editingBankAccount, setEditingBankAccount] = useState<any>(null);
  const [bankFormData, setBankFormData] = useState({
    bank_name: "",
    account_number: "",
    account_name: "",
    account_type: "savings",
    swift_code: "",
    notes: "",
  });

  useEffect(() => {
    fetchWorkspaceData();
    fetchCurrencies();
    fetchCurrentUser();
    fetchBankAccounts();
    fetchRoles();
  }, []);

  const fetchRoles = async () => {
    try {
      const res = await RoleService.getAll();
      const fetchedRoles = res.data.results || res.data;
      setRoles(fetchedRoles);
      if (fetchedRoles.length > 0) {
        setNewUser((prev) => ({
          ...prev,
          role: fetchedRoles[0].id.toString(),
        }));
      }
    } catch (e) {
      console.error("Failed to fetch roles", e);
    }
  };

  const fetchBankAccounts = async () => {
    try {
      const res = await BankAccountService.getAll();
      setBankAccounts(res.data.results || res.data);
    } catch (e) {
      console.error("Failed to fetch bank accounts", e);
    }
  };

  const handleLogoFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !org?.id) return;

    if (file.size > 5 * 1024 * 1024) {
      showNotification("Logo file size must be less than 5MB.", "error");
      e.target.value = "";
      return;
    }

    const reader = new FileReader();
    reader.addEventListener("load", () => {
      setLogoImageToCrop(reader.result?.toString() || null);
      setIsCropModalOpen(true);
    });
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  const handleDeleteLogo = async () => {
    if (!org?.id) return;
    try {
      setIsUploadingLogo(true);
      const res = await OrganizationService.patch(org.id, {
        company_logo: null,
      });
      setOrg(res.data);
      showNotification("Logo removed!", "success");
    } catch (err) {
      console.error("Failed to remove logo", err);
      showNotification("Failed to remove logo.", "error");
    } finally {
      setIsUploadingLogo(false);
    }
  };

  const onCropComplete = useCallback(
    (_croppedArea: any, croppedAreaPixels: any) => {
      setCroppedAreaPixels(croppedAreaPixels);
    },
    [],
  );

  const handleConfirmCrop = async () => {
    if (!logoImageToCrop || !croppedAreaPixels || !org?.id) return;
    try {
      setIsUploadingLogo(true);
      const croppedImage = await getCroppedImg(
        logoImageToCrop,
        croppedAreaPixels,
        0,
      );
      if (!croppedImage) throw new Error("Failed to crop image");
      const res = await OrganizationService.uploadLogo(org.id, croppedImage);
      setOrg(res.data);
      showNotification("Logo updated!", "success");
      setIsCropModalOpen(false);
      setLogoImageToCrop(null);
    } catch (err) {
      console.error("Failed to crop/upload logo", err);
      showNotification("Failed to upload logo.", "error");
    } finally {
      setIsUploadingLogo(false);
    }
  };

  const openAddBankModal = () => {
    setEditingBankAccount(null);
    setBankFormData({
      bank_name: "",
      account_number: "",
      account_name: "",
      account_type: "savings",
      swift_code: "",
      notes: "",
    });
    setIsBankModalOpen(true);
  };

  const openEditBankModal = (account: any) => {
    setEditingBankAccount(account);
    setBankFormData({
      bank_name: account.bank_name || "",
      account_number: account.account_number || "",
      account_name: account.account_name || "",
      account_type: account.account_type || "savings",
      swift_code: account.swift_code || "",
      notes: account.notes || "",
    });
    setIsBankModalOpen(true);
  };

  const handleSaveBankAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingBankAccount) {
        await BankAccountService.update(
          editingBankAccount.bank_account_id,
          bankFormData,
        );
      } else {
        await BankAccountService.create(bankFormData);
      }
      setIsBankModalOpen(false);
      showNotification(
        editingBankAccount ? "Bank account updated!" : "Bank account added!",
        "success",
      );
      fetchBankAccounts();
    } catch (err) {
      console.error("Failed to save bank account", err);
      showNotification("Failed to save bank account.", "error");
    }
  };

  const handleDeleteBankAccount = (id: number) => {
    showConfirm({
      title: "Delete Bank Account",
      message:
        "Are you sure you want to delete this bank account? Invoices referencing it will no longer show these payment details on download.",
      type: "danger",
      confirmText: "Delete",
      onConfirm: async () => {
        try {
          await BankAccountService.delete(id);
          showNotification("Bank account deleted.", "success");
          fetchBankAccounts();
        } catch (err) {
          console.error("Failed to delete bank account", err);
          showNotification("Failed to delete bank account.", "error");
        }
      },
    });
  };

  const fetchCurrentUser = async () => {
    try {
      const res = await AuthService.getMe();
      setCurrentUser(res.data);
    } catch (e) {
      console.error("Failed to fetch current user", e);
    }
  };

  useEffect(() => {
    if (activeTab === "Team") {
      fetchUsers();
    }
  }, [activeTab]);

  const fetchCurrencies = async () => {
    try {
      const res = await CurrencyService.getAll();
      setCurrencies(res.data.results || res.data);
    } catch (e) {
      console.error("Failed to fetch currencies", e);
    }
  };

  const fetchWorkspaceData = async () => {
    try {
      const meRes = await AuthService.getMe();
      const orgId = meRes.data.organization_id;
      if (orgId) {
        const orgRes = await OrganizationService.get(orgId);
        const data = orgRes.data;
        // Pre-fill country/city from the address when they're still empty;
        // the user reviews them and saves.
        const detected = data.detected_location || {};
        setOrg({
          ...data,
          country: data.country || detected.country || "",
          city: data.city || detected.city || "",
        });
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleUpdateWorkspace = async () => {
    try {
      if (org && org.id) {
        const payload = {
          name: org.name,
          address: org.address,
          country: org.country || "",
          timezone: org.timezone || "Africa/Lagos",
          city: org.city || "",
          phone_number: org.phone_number,
          email: org.email,
          tax_id: org.tax_id,
          payout_account_id: org.payout_account_id,
          currency_id: org.currency?.id || org.currency_id || null,
          primary_color: org.primary_color,
          vendor_payment_before_event_percentage:
            org.vendor_payment_before_event_percentage !== undefined &&
            org.vendor_payment_before_event_percentage !== "" &&
            org.vendor_payment_before_event_percentage !== null
              ? Number(org.vendor_payment_before_event_percentage)
              : 70,
          vendor_payment_after_event_percentage:
            org.vendor_payment_after_event_percentage !== undefined &&
            org.vendor_payment_after_event_percentage !== "" &&
            org.vendor_payment_after_event_percentage !== null
              ? Number(org.vendor_payment_after_event_percentage)
              : 30,
        };
        await OrganizationService.patch(org.id, payload);
        showNotification("Workspace updated! Settings are saved.", "success");
        fetchWorkspaceData();
      }
    } catch (e) {
      console.error(e);
      showNotification("Failed to update workspace.", "error");
    }
  };

  const fetchUsers = async () => {
    try {
      const res = await UserService.getAll({ page_size: 1000 });
      setUsers(res.data.results || res.data);
    } catch (e) {
      console.error(e);
    }
  };

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUser.first_name || !newUser.last_name || !newUser.email) {
      showNotification("Name and email are required.", "warning");
      return;
    }
    if (newUser.password && passwordProblem(newUser.password)) {
      showNotification(passwordProblem(newUser.password)!, "warning");
      return;
    }
    try {
      // No password: they get an invite email to choose their own (issue 87).
      const res = await UserService.create({
        username: newUser.email, // using email as username
        first_name: newUser.first_name,
        last_name: newUser.last_name,
        email: newUser.email,
        ...(newUser.password ? { password: newUser.password } : {}),
        role: newUser.role,
      });
      setShowAddUserModal(false);
      setNewUser({
        first_name: "",
        last_name: "",
        email: "",
        password: "",
        role: "admin",
      });
      fetchUsers();
      showNotification(
        res.data?.invite_sent === false
          ? "Team member added, but the invite email didn't send. Use Send reset email to try again."
          : res.data?.invite_sent
            ? `Team member added. We emailed ${newUser.email} a link to choose a password.`
            : "Team member added!",
        res.data?.invite_sent === false ? "warning" : "success",
      );
    } catch (e: any) {
      console.error(e);
      showNotification(
        firstError(e.response?.data, "Failed to add user."),
        "error",
      );
    }
  };

  const handleRemoveUser = async (id: number) => {
    showConfirm({
      title: "Remove Team Member",
      message:
        "Are you sure you want to remove this team member? They will lose all access immediately.",
      type: "danger",
      confirmText: "Remove",
      onConfirm: async () => {
        try {
          await UserService.delete(id);
          fetchUsers();
          showNotification("Team member removed.", "success");
        } catch (e) {
          console.error(e);
          showNotification("Failed to remove user.", "error");
        }
      },
    });
  };

  const handleTriggerReset = async (id: number) => {
    showConfirm({
      title: "Send Password Reset",
      message: "Send a password reset email to this user?",
      onConfirm: async () => {
        try {
          await UserService.adminTriggerReset(id);
          showNotification("Reset email sent successfully.", "success");
        } catch (e) {
          console.error(e);
          showNotification("Failed to trigger reset.", "error");
        }
      },
    });
  };

  const handleDeactivate = async (id: number) => {
    try {
      await UserService.deactivate(id);
      fetchUsers();
    } catch (e) {
      console.error(e);
      showNotification("Failed to toggle active status.", "error");
    }
  };

  const handleSetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUser || !newPassword) return;

    try {
      setIsSettingPassword(true);
      await UserService.adminChangePassword(selectedUser.id, {
        new_password: newPassword,
      });
      setIsPasswordModalOpen(false);
      setNewPassword("");
      setSelectedUser(null);
      showNotification("Password updated successfully.", "success");
    } catch (error: any) {
      console.error("Failed to set password", error);
      showNotification(
        firstError(error.response?.data, "Failed to update password."),
        "error",
      );
    } finally {
      setIsSettingPassword(false);
    }
  };

  const [isUpgrading, setIsUpgrading] = useState(false);

  const handleUpgrade = async (plan_name: string) => {
    try {
      setIsUpgrading(true);
      const res = await PaymentService.createSubscriptionLink(plan_name);
      if (res.data.payment_url) {
        window.location.href = res.data.payment_url;
      }
    } catch (e: any) {
      showNotification(
        e.response?.data?.error || "Failed to initialize payment",
        "error",
      );
    } finally {
      setIsUpgrading(false);
    }
  };

  const handleSaveRole = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingRole) {
        await RoleService.update(editingRole.id, roleForm);
        showNotification("Role updated successfully", "success");
      } else {
        await RoleService.create(roleForm);
        showNotification("Role created successfully", "success");
      }
      setShowRoleModal(false);
      fetchRoles();
    } catch (err: any) {
      showNotification(
        err.response?.data?.error || "Failed to save role",
        "error",
      );
    }
  };

  const handleDeleteRole = async (id: number) => {
    if (!window.confirm("Are you sure you want to delete this role?")) return;
    try {
      await RoleService.delete(id);
      showNotification("Role deleted", "success");
      fetchRoles();
    } catch (err: any) {
      showNotification(
        err.response?.data?.error || "Failed to delete role",
        "error",
      );
    }
  };

  const DEFAULT_PERMISSIONS = (): Record<
    string,
    { read: boolean; write: boolean; delete: boolean }
  > => ({
    dashboard: { read: true, write: false, delete: false },
    bookings: { read: false, write: false, delete: false },
    invoices: { read: false, write: false, delete: false },
    quotations: { read: false, write: false, delete: false },
    inventory: { read: false, write: false, delete: false },
    clients: { read: false, write: false, delete: false },
    vendors: { read: false, write: false, delete: false },
    projects: { read: false, write: false, delete: false },
    expenses: { read: false, write: false, delete: false },
    payments: { read: false, write: false, delete: false },
    team: { read: false, write: false, delete: false },
    settings: { read: false, write: false, delete: false },
    reports: { read: false, write: false, delete: false },
    validator_app: { read: false, write: false, delete: false },
  });

  const handleOpenRoleModal = (role?: any) => {
    if (role) {
      setEditingRole(role);
      // Merge saved permissions with defaults so new modules always appear
      const merged = { ...DEFAULT_PERMISSIONS(), ...(role.permissions || {}) };
      setRoleForm({
        name: role.name,
        description: role.description || "",
        permissions: merged,
      });
    } else {
      setEditingRole(null);
      setRoleForm({
        name: "",
        description: "",
        permissions: DEFAULT_PERMISSIONS(),
      });
    }
    setShowRoleModal(true);
  };

  const handleChangeRoleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userToChangeRole) return;
    try {
      await UserService.update(userToChangeRole.id, {
        role: userToChangeRole.role_id_to_set,
      });
      showNotification("User role updated successfully", "success");
      setShowChangeRoleModal(false);
      fetchUsers();
    } catch (err: any) {
      showNotification(
        err.response?.data?.error || "Failed to update role",
        "error",
      );
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-[var(--text-main)]">Settings</h1>
        <p className="text-[var(--text-muted)]">
          Manage your workspace, billing, and team members.
        </p>
      </div>

      <div className="flex gap-6 sm:gap-8 border-b border-[var(--border-soft)] overflow-x-auto whitespace-nowrap -mx-4 px-4 sm:mx-0 sm:px-0">
        {[
          "My Profile",
          "Workspace",
          ...(currentUser?.role === "admin" || currentUser?.is_superuser
            ? ["Billing & Plans", "Team", "Roles & Permissions"]
            : []),
          ...(currentUser?.role === "admin" ? ["Deletion log"] : []),
        ].map((tab) => (
          <button
            key={tab}
            onClick={() => {
              setActiveTab(tab);
              if (tab === "Billing & Plans") {
                setSearchParams({ tab: "billing" });
              } else {
                setSearchParams({});
              }
            }}
            className={`pb-4 text-sm font-medium border-b-2 transition-colors ${
              activeTab === tab
                ? "border-brand-primary text-brand-primary"
                : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-main)]"
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      {activeTab === "My Profile" && (
        <div className="space-y-6 max-w-2xl animate-in fade-in slide-in-from-bottom-4 duration-500">
          <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] shadow-sm p-6">
            <h2 className="text-lg font-bold text-[var(--text-main)] mb-6 flex items-center gap-2">
              <Shield className="w-5 h-5" /> My Profile
            </h2>
            {/* Name and email can be changed here (issue 88). */}
            <form onSubmit={handleSaveProfile} className="mb-8 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="block">
                  <span className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    First name
                  </span>
                  <input
                    value={profileForm.first_name}
                    onChange={(e) =>
                      setProfileForm({
                        ...profileForm,
                        first_name: e.target.value,
                      })
                    }
                    required
                    className="w-full px-3 py-2 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary"
                  />
                </label>
                <label className="block">
                  <span className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    Last name
                  </span>
                  <input
                    value={profileForm.last_name}
                    onChange={(e) =>
                      setProfileForm({
                        ...profileForm,
                        last_name: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary"
                  />
                </label>
              </div>
              <label className="block">
                <span className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                  Email (you sign in with this)
                </span>
                <input
                  type="email"
                  value={profileForm.email}
                  onChange={(e) =>
                    setProfileForm({ ...profileForm, email: e.target.value })
                  }
                  required
                  className="w-full px-3 py-2 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary"
                />
              </label>
              <button
                type="submit"
                disabled={
                  savingProfile ||
                  (profileForm.first_name === (currentUser?.first_name || "") &&
                    profileForm.last_name === (currentUser?.last_name || "") &&
                    profileForm.email === (currentUser?.email || ""))
                }
                className="px-4 py-2 bg-brand-primary text-white font-bold rounded-xl hover:opacity-90 disabled:opacity-50"
              >
                {savingProfile ? "Saving..." : "Save profile"}
              </button>
            </form>
            <div className="pt-6 border-t border-[var(--border-soft)]">
              <h3 className="text-md font-bold text-[var(--text-main)] mb-4">
                Change Password
              </h3>
              <form onSubmit={handleChangePassword} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    Current Password
                  </label>
                  <input
                    type="password"
                    value={myProfilePassword.current_password}
                    onChange={(e) =>
                      setMyProfilePassword({
                        ...myProfilePassword,
                        current_password: e.target.value,
                      })
                    }
                    required
                    className="w-full px-3 py-2 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    New Password
                  </label>
                  <input
                    type="password"
                    value={myProfilePassword.new_password}
                    onChange={(e) =>
                      setMyProfilePassword({
                        ...myProfilePassword,
                        new_password: e.target.value,
                      })
                    }
                    required
                    className="w-full px-3 py-2 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    New password again
                  </label>
                  <input
                    type="password"
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    required
                    className="w-full px-3 py-2 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary"
                  />
                  {confirmNewPassword &&
                    confirmNewPassword !== myProfilePassword.new_password && (
                      <p className="mt-1 text-xs text-rose-500">
                        The two new passwords don&apos;t match.
                      </p>
                    )}
                </div>
                <button
                  type="submit"
                  disabled={
                    isChangingPassword ||
                    confirmNewPassword !== myProfilePassword.new_password
                  }
                  className="px-4 py-2 bg-brand-primary text-white font-bold rounded-xl hover:opacity-90 disabled:opacity-50"
                >
                  {isChangingPassword ? "Updating..." : "Update Password"}
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {activeTab === "Workspace" && (
        <div className="space-y-6 max-w-2xl animate-in fade-in slide-in-from-bottom-4 duration-500">
          <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] shadow-sm p-6">
            <h2 className="text-lg font-bold text-[var(--text-main)] mb-6 flex items-center gap-2">
              <Building className="w-5 h-5" /> Workspace Profile
            </h2>
            <p className="text-xs text-[var(--text-muted)] -mt-4 mb-6">
              This branding appears on every invoice and receipt you generate.
              Fields marked <span className="text-rose-500">*</span> are
              required to list products on the event marketplace.
            </p>
            {org?.marketplace_profile_missing?.length > 0 && (
              <div className="mb-6 flex items-start gap-2.5 p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400 text-sm">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <p>
                  To list on the event marketplace, add:{" "}
                  <strong>{org.marketplace_profile_missing.join(", ")}</strong>,
                  then save.
                </p>
              </div>
            )}

            <div className="space-y-6">
              <div>
                <label className="block text-sm font-medium text-[var(--text-muted)] mb-2">
                  Company Logo
                </label>
                <div className="flex items-center gap-6">
                  <div className="w-20 h-20 bg-[var(--bg-app)] border border-[var(--border-soft)] rounded-xl flex items-center justify-center border-dashed overflow-hidden">
                    {org?.company_logo ? (
                      <img
                        src={org.company_logo}
                        alt="Company logo"
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <span className="text-xs text-center text-[var(--text-muted)] px-1">
                        Square Logo
                      </span>
                    )}
                  </div>
                  <input
                    ref={logoInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleLogoFileSelected}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={isUploadingLogo || !org?.id}
                    onClick={() => logoInputRef.current?.click()}
                    className="flex items-center gap-2 px-4 py-2 border border-[var(--border-soft)] rounded-lg text-sm font-medium text-[var(--text-muted)] hover:bg-[var(--bg-app)] text-[var(--text-main)] transition-colors disabled:opacity-50"
                  >
                    <Upload className="w-4 h-4" />{" "}
                    {isUploadingLogo ? "Uploading..." : "Upload New"}
                  </button>
                  {org?.company_logo && (
                    <button
                      type="button"
                      disabled={isUploadingLogo || !org?.id}
                      onClick={handleDeleteLogo}
                      className="flex items-center gap-2 px-4 py-2 border border-rose-500/20 text-rose-500 rounded-lg text-sm font-medium hover:bg-rose-500/10 transition-colors disabled:opacity-50"
                    >
                      <Trash2 className="w-4 h-4" /> Remove
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                  Company Name
                </label>
                <input
                  type="text"
                  value={org?.name || ""}
                  onChange={(e) => setOrg({ ...org, name: e.target.value })}
                  className="w-full px-3 py-2 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary focus:border-brand-primary"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                  Company Address{" "}
                  <span
                    className="text-rose-500"
                    title="Required to list on the marketplace"
                  >
                    *
                  </span>
                </label>
                <textarea
                  value={org?.address || ""}
                  onChange={(e) => setOrg({ ...org, address: e.target.value })}
                  rows={2}
                  className="w-full px-3 py-2 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary focus:border-brand-primary resize-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    Country{" "}
                    <span
                      className="text-rose-500"
                      title="Required to list on the marketplace"
                    >
                      *
                    </span>
                  </label>
                  <input
                    type="text"
                    value={org?.country || ""}
                    onChange={(e) =>
                      setOrg({ ...org, country: e.target.value })
                    }
                    placeholder={
                      org?.detected_location?.country
                        ? `${org.detected_location.country} (from address)`
                        : "e.g. Nigeria"
                    }
                    className="w-full px-3 py-2 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary focus:border-brand-primary"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    City{" "}
                    <span
                      className="text-rose-500"
                      title="Required to list on the marketplace"
                    >
                      *
                    </span>
                  </label>
                  <input
                    type="text"
                    value={org?.city || ""}
                    onChange={(e) => setOrg({ ...org, city: e.target.value })}
                    placeholder={
                      org?.detected_location?.city
                        ? `${org.detected_location.city} (from address)`
                        : "e.g. Lagos"
                    }
                    className="w-full px-3 py-2 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary focus:border-brand-primary"
                  />
                </div>
                <p className="sm:col-span-2 text-xs text-[var(--text-muted)]">
                  Customers filter the event marketplace by location. If left
                  blank, it's read from your company address.
                </p>
              </div>

              <div>
                <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                  Time Zone
                </label>
                <select
                  value={org?.timezone || "Africa/Lagos"}
                  onChange={(e) => setOrg({ ...org, timezone: e.target.value })}
                  className="w-full px-3 py-2 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary focus:border-brand-primary"
                >
                  {timeZoneOptions(org?.timezone).map((tz) => (
                    <option key={tz.value} value={tz.value}>
                      {tz.label}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-[var(--text-muted)] mt-1">
                  Your opening hours and customers' booking times use this time
                  zone.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    Phone Number
                  </label>
                  <input
                    type="tel"
                    value={org?.phone_number || ""}
                    onChange={(e) =>
                      setOrg({ ...org, phone_number: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary focus:border-brand-primary"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    Contact Email
                  </label>
                  <input
                    type="email"
                    value={org?.email || ""}
                    onChange={(e) => setOrg({ ...org, email: e.target.value })}
                    className="w-full px-3 py-2 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary focus:border-brand-primary"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                  Tax ID / VAT Number
                </label>
                <input
                  type="text"
                  value={org?.tax_id || ""}
                  onChange={(e) => setOrg({ ...org, tax_id: e.target.value })}
                  className="w-full px-3 py-2 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary focus:border-brand-primary"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                  Default Currency{" "}
                  <span
                    className="text-rose-500"
                    title="Required to list on the marketplace"
                  >
                    *
                  </span>
                </label>
                <select
                  value={org?.currency?.id || org?.currency_id || ""}
                  onChange={(e) => {
                    const curId = parseInt(e.target.value);
                    setOrg({
                      ...org,
                      currency_id: curId,
                      currency: currencies.find((c) => c.id === curId),
                    });
                  }}
                  className="w-full px-3 py-2 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary focus:border-brand-primary"
                >
                  <option value="" className="bg-[var(--bg-surface)]">
                    Select a currency
                  </option>
                  {currencies.map((c) => (
                    <option
                      key={c.id}
                      value={c.id}
                      className="bg-[var(--bg-surface)]"
                    >
                      {c.name} ({c.symbol})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                  Primary Brand Color
                </label>
                <div className="flex items-center gap-3">
                  <input
                    type="color"
                    value={org?.primary_color || "#7c3aed"}
                    onChange={(e) =>
                      setOrg({ ...org, primary_color: e.target.value })
                    }
                    className="w-12 h-12 p-1 border border-[var(--border-soft)] bg-[var(--bg-app)] rounded-lg cursor-pointer"
                  />
                  <input
                    type="text"
                    value={org?.primary_color || "#7c3aed"}
                    onChange={(e) =>
                      setOrg({ ...org, primary_color: e.target.value })
                    }
                    placeholder="#7c3aed"
                    className="w-32 px-3 py-2 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary focus:border-brand-primary uppercase font-mono text-sm"
                  />
                </div>
                <p className="text-xs text-[var(--text-muted)] mt-1">
                  Used for invoices and receipts to match your brand.
                </p>
              </div>

              <button
                onClick={handleUpdateWorkspace}
                className="bg-brand-primary text-brand-accent px-6 py-2 rounded-lg font-medium hover:opacity-90 transition-opacity"
              >
                Save Changes
              </button>
            </div>
          </div>

          <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] shadow-sm p-6">
            <h2 className="text-lg font-bold text-[var(--text-main)] mb-2 flex items-center gap-2">
              <CreditCard className="w-5 h-5 text-brand-primary" /> Vendor
              Payment Configuration
            </h2>
            <p className="text-xs text-[var(--text-muted)] mb-6">
              Set the default payment terms for service vendors across your
              projects. New vendors will inherit these percentages by default,
              and can be overridden individually in the Vendor Directory.
            </p>

            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    Before Event Payment (%)
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      min="0"
                      max="100"
                      step="1"
                      value={
                        org?.vendor_payment_before_event_percentage !==
                          undefined &&
                        org?.vendor_payment_before_event_percentage !== null
                          ? org.vendor_payment_before_event_percentage
                          : 70
                      }
                      onChange={(e) => {
                        const val =
                          e.target.value === ""
                            ? ""
                            : Math.min(
                                100,
                                Math.max(0, Number(e.target.value)),
                              );
                        const afterVal = val === "" ? "" : 100 - Number(val);
                        setOrg({
                          ...org,
                          vendor_payment_before_event_percentage: val,
                          vendor_payment_after_event_percentage: afterVal,
                        });
                      }}
                      className="w-full px-3 py-2 pr-8 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary focus:border-brand-primary font-bold"
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-[var(--text-muted)] font-bold">
                      %
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-muted)] mt-1">
                    Deposit/advance amount paid before event starts.
                  </p>
                </div>
                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    After Event Payment (%)
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      min="0"
                      max="100"
                      step="1"
                      value={
                        org?.vendor_payment_after_event_percentage !==
                          undefined &&
                        org?.vendor_payment_after_event_percentage !== null
                          ? org.vendor_payment_after_event_percentage
                          : 30
                      }
                      onChange={(e) => {
                        const val =
                          e.target.value === ""
                            ? ""
                            : Math.min(
                                100,
                                Math.max(0, Number(e.target.value)),
                              );
                        const beforeVal = val === "" ? "" : 100 - Number(val);
                        setOrg({
                          ...org,
                          vendor_payment_after_event_percentage: val,
                          vendor_payment_before_event_percentage: beforeVal,
                        });
                      }}
                      className="w-full px-3 py-2 pr-8 border border-[var(--border-soft)] bg-[var(--bg-app)] text-[var(--text-main)] rounded-lg focus:outline-none focus:ring-brand-primary focus:border-brand-primary font-bold"
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-[var(--text-muted)] font-bold">
                      %
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-muted)] mt-1">
                    Balance amount paid after event completion.
                  </p>
                </div>
              </div>

              <div className="p-3 bg-[var(--bg-app)] rounded-xl border border-[var(--border-soft)] flex items-center justify-between text-xs">
                <span className="text-[var(--text-muted)]">
                  Current Default Split:
                </span>
                <span className="font-bold text-[var(--text-main)]">
                  {org?.vendor_payment_before_event_percentage ?? 70}% Before
                  Event / {org?.vendor_payment_after_event_percentage ?? 30}%
                  After Event
                </span>
              </div>

              <button
                onClick={handleUpdateWorkspace}
                className="bg-brand-primary text-brand-accent px-6 py-2 rounded-lg font-medium hover:opacity-90 transition-opacity"
              >
                Save Payment Config
              </button>
            </div>
          </div>

          <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] shadow-sm p-6">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-lg font-bold text-[var(--text-main)] flex items-center gap-2">
                <Landmark className="w-5 h-5" /> Bank Accounts
              </h2>
              <button
                onClick={openAddBankModal}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-brand-primary/10 text-brand-primary border border-brand-primary/20 rounded-lg hover:bg-brand-primary/20 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" /> Add Account
              </button>
            </div>
            <p className="text-xs text-[var(--text-muted)] mb-6">
              Pick which account to display when generating an invoice's payment
              details.
            </p>

            <div className="space-y-3">
              {bankAccounts.length === 0 && (
                <p className="text-sm text-[var(--text-muted)] italic py-4 text-center">
                  No bank accounts added yet.
                </p>
              )}
              {bankAccounts.map((account) => (
                <div
                  key={account.bank_account_id}
                  className="flex items-center justify-between p-4 border border-[var(--border-soft)] rounded-xl bg-[var(--bg-app)]"
                >
                  <div>
                    <p className="font-bold text-[var(--text-main)] text-sm">
                      {account.bank_name} · {account.account_number}
                    </p>
                    <p className="text-xs text-[var(--text-muted)]">
                      {account.account_name} —{" "}
                      {account.account_type === "current"
                        ? "Current"
                        : "Savings"}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => openEditBankModal(account)}
                      className="p-1.5 text-[var(--text-muted)] hover:text-brand-primary transition-colors"
                      title="Edit"
                    >
                      <Edit2 className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() =>
                        handleDeleteBankAccount(account.bank_account_id)
                      }
                      className="p-1.5 text-[var(--text-muted)] hover:text-rose-500 transition-colors"
                      title="Delete"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeTab === "Billing & Plans" && (
        <div className="space-y-6 max-w-3xl animate-in fade-in slide-in-from-bottom-4 duration-500">
          <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] shadow-sm p-6">
            <h2 className="text-lg font-bold text-[var(--text-main)] mb-2 flex items-center gap-2">
              <CreditCard className="w-5 h-5" /> Current Subscription
            </h2>
            <div className="bg-[var(--bg-app)] rounded-xl p-4 flex items-center justify-between border border-[var(--border-soft)]">
              <div>
                <p className="font-bold text-[var(--text-main)] capitalize">
                  {currentUser?.subscription_plan || "free"} Plan
                </p>
                {(currentUser?.subscription_plan || "free") !== "free" &&
                  subscriptionDetails?.subscription_details
                    ?.current_period_end && (
                    <p className="text-sm text-[var(--text-muted)]">
                      Renews on{" "}
                      {format(
                        new Date(
                          subscriptionDetails.subscription_details.current_period_end,
                        ),
                        "MMMM d, yyyy",
                      )}
                    </p>
                  )}
              </div>
              <span
                className={`text-xs font-bold px-2.5 py-1 rounded-full uppercase border ${
                  (currentUser?.subscription_plan || "free") === "free"
                    ? "bg-gray-500/10 text-gray-500 border-gray-500/20"
                    : "bg-emerald-500/10 text-emerald-500 border-emerald-500/20"
                }`}
              >
                {(currentUser?.subscription_plan || "free") === "free"
                  ? "Free"
                  : "Active"}
              </span>
            </div>
            <div className="mt-6 flex gap-3">
              {(currentUser?.subscription_plan || "free") !== "free" && (
                <button
                  onClick={() =>
                    showNotification(
                      "To cancel your plan, please contact support at support@neoedge.com or switch to the Free plan below.",
                      "info",
                    )
                  }
                  className="px-4 py-2 border border-[var(--border-soft)] rounded-lg text-sm font-medium text-[var(--text-muted)] hover:bg-[var(--bg-app)] transition-colors"
                >
                  Cancel Plan
                </button>
              )}
            </div>
          </div>

          <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] shadow-sm overflow-hidden">
            <div className="p-4 border-b border-[var(--border-soft)]">
              <h2 className="font-bold text-[var(--text-main)]">
                Subscription Payment History
              </h2>
            </div>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[var(--bg-app)] text-[var(--text-muted)] uppercase">
                  <tr>
                    <th className="px-4 py-3 font-medium">Date</th>
                    <th className="px-4 py-3 font-medium">Amount</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium">Reference</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-soft)]">
                  {subscriptionPayments.map((payment) => (
                    <tr key={payment.id} className="hover:bg-[var(--bg-app)]">
                      <td className="px-4 py-3 text-[var(--text-muted)]">
                        {payment.created_at
                          ? format(new Date(payment.created_at), "MMM d, yyyy")
                          : "-"}
                      </td>
                      <td className="px-4 py-3 font-medium text-[var(--text-main)]">
                        <span style={{ fontFamily: "'Noto Sans', sans-serif" }}>
                          <span style={{ marginRight: "0.15em" }}>₦</span>
                          {Number(payment.amount).toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                          })}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span className="px-2 py-1 rounded-full text-xs font-medium bg-emerald-500/10 text-emerald-500">
                          {payment.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-[var(--text-muted)] font-mono text-xs">
                        {payment.reference || "-"}
                      </td>
                    </tr>
                  ))}
                  {subscriptionPayments.length === 0 && (
                    <tr>
                      <td
                        colSpan={4}
                        className="px-4 py-8 text-center text-[var(--text-muted)]"
                      >
                        No payment history found.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="md:hidden divide-y divide-[var(--border-subtle)]">
              {subscriptionPayments.length === 0 ? (
                <div className="p-8 text-center text-[var(--text-muted)]">
                  No payment history found.
                </div>
              ) : (
                subscriptionPayments.map((payment) => (
                  <div
                    key={payment.id}
                    className="p-4 hover:bg-[var(--bg-app)] transition-colors"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-sm font-medium text-[var(--text-main)]">
                          {payment.created_at
                            ? format(
                                new Date(payment.created_at),
                                "MMM d, yyyy",
                              )
                            : "-"}
                        </p>
                        {payment.reference && (
                          <p className="text-xs text-[var(--text-muted)] font-mono mt-0.5">
                            {payment.reference}
                          </p>
                        )}
                      </div>
                      <div className="text-right shrink-0">
                        <p
                          className="font-bold text-[var(--text-main)]"
                          style={{ fontFamily: "'Noto Sans', sans-serif" }}
                        >
                          <span style={{ marginRight: "0.15em" }}>₦</span>
                          {Number(payment.amount).toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                          })}
                        </p>
                        <span className="inline-block px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-500/10 text-emerald-500 mt-1">
                          {payment.status}
                        </span>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <h3 className="text-lg font-bold text-[var(--text-main)] mt-12 mb-4 text-center">
            Upgrade Your Plan
          </h3>
          <PricingCards
            onUpgrade={handleUpgrade}
            onSwitchToFree={() =>
              showNotification(
                "To cancel your plan, please contact support at support@neoedge.com or downgrade to the Free plan below.",
                "info",
              )
            }
            isUpgrading={isUpgrading}
            currentPlanName={currentUser?.subscription_plan}
            subscriptionPlans={subscriptionPlans}
          />
        </div>
      )}

      {activeTab === "Team" && (
        <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] shadow-sm p-6 max-w-2xl animate-in fade-in slide-in-from-bottom-4 duration-500">
          <h2 className="text-lg font-bold text-[var(--text-main)] mb-6 flex items-center gap-2">
            <Shield className="w-5 h-5" /> Team Management
          </h2>
          <div className="space-y-4">
            {users.map((u) => (
              <div
                key={u.id}
                className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-4 border border-[var(--border-soft)] rounded-xl bg-[var(--bg-app)]"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 shrink-0 bg-brand-primary text-brand-accent rounded-full flex items-center justify-center font-bold">
                    {u.first_name?.[0]}
                    {u.last_name?.[0]}
                  </div>
                  <div>
                    <p className="font-bold text-[var(--text-main)] text-sm">
                      {u.first_name} {u.last_name}{" "}
                      {u.is_superuser && "(Superadmin)"}
                    </p>
                    <p className="text-xs text-[var(--text-muted)]">
                      {u.email}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                  <span className="text-xs font-medium bg-[var(--bg-surface)] text-[var(--text-muted)] px-2.5 py-1 rounded-full border border-[var(--border-soft)] capitalize">
                    {u.active_role?.name || "Member"}
                  </span>

                  <div className="flex flex-wrap gap-2 sm:ml-4">
                    {u.id !== currentUser?.id && (
                      <button
                        onClick={() => {
                          setUserToChangeRole({
                            ...u,
                            role_id_to_set: u.active_role?.id || "",
                          });
                          setShowChangeRoleModal(true);
                        }}
                        className="text-xs px-3 py-1.5 border border-[var(--border-soft)] rounded-lg hover:bg-[var(--bg-surface)] transition-colors shadow-sm text-[var(--text-muted)] font-medium"
                      >
                        Change Role
                      </button>
                    )}
                    {u.id !== currentUser?.id && (
                      <button
                        onClick={() => handleTriggerReset(u.id)}
                        className="text-xs px-3 py-1.5 border border-[var(--border-soft)] rounded-lg hover:bg-[var(--bg-surface)] transition-colors shadow-sm text-[var(--text-muted)] font-medium"
                      >
                        Send Reset
                      </button>
                    )}
                    {u.id !== currentUser?.id && (
                      <button
                        onClick={() => {
                          setSelectedUser(u);
                          setIsPasswordModalOpen(true);
                        }}
                        className="text-xs px-3 py-1.5 bg-brand-primary/10 text-brand-primary border border-brand-primary/20 rounded-lg hover:bg-brand-primary/20 transition-colors shadow-sm font-medium"
                      >
                        Set Password
                      </button>
                    )}
                    {u.id !== currentUser?.id && (
                      <button
                        onClick={() => handleDeactivate(u.id)}
                        className={`text-xs px-3 py-1.5 border rounded-lg transition-colors shadow-sm font-medium ${
                          u.is_active
                            ? "border-amber-500/30 text-amber-500 hover:bg-amber-500/10"
                            : "border-emerald-500/30 text-emerald-500 hover:bg-emerald-500/10"
                        }`}
                      >
                        {u.is_active ? "Deactivate" : "Activate"}
                      </button>
                    )}
                    {u.id !== currentUser?.id && (
                      <button
                        onClick={() => handleRemoveUser(u.id)}
                        className="text-rose-500 hover:bg-rose-500/10 p-1.5 rounded-lg transition-colors"
                        title="Delete User"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}

            <button
              onClick={() => setShowAddUserModal(true)}
              className="w-full border border-dashed border-[var(--border-soft)] bg-[var(--bg-app)] rounded-xl p-4 text-sm font-medium text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:border-brand-primary hover:text-brand-primary transition-colors flex justify-center items-center gap-2"
            >
              <Plus className="w-4 h-4" /> Invite Team Member
            </button>
          </div>
        </div>
      )}

      {activeTab === "Deletion log" && <DeletionLog />}

      {activeTab === "Roles & Permissions" && (
        <div className="bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-soft)] shadow-sm p-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
          <div className="flex items-center justify-between mb-6">
            <h2 className="text-lg font-bold text-[var(--text-main)] flex items-center gap-2">
              <Shield className="w-5 h-5" /> Roles & Permissions
            </h2>
            <button
              onClick={() => handleOpenRoleModal()}
              className="bg-brand-primary text-brand-accent px-4 py-2 rounded-xl text-sm font-semibold transition-all shadow-md shadow-brand-primary/20 hover:opacity-90 flex items-center gap-2"
            >
              <Plus className="w-4 h-4" /> Create Role
            </button>
          </div>
          <div className="space-y-4">
            {roles.map((r) => (
              <div
                key={r.id}
                className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-4 border border-[var(--border-soft)] rounded-xl bg-[var(--bg-app)]"
              >
                <div>
                  <p className="font-bold text-[var(--text-main)] text-sm">
                    {r.name}
                  </p>
                  <p className="text-xs text-[var(--text-muted)] mt-1">
                    {r.description || "No description provided."}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleOpenRoleModal(r)}
                    className="text-xs px-3 py-1.5 border border-[var(--border-soft)] rounded-lg hover:bg-[var(--bg-surface)] transition-colors shadow-sm text-[var(--text-muted)] font-medium"
                  >
                    Edit
                  </button>
                  <button
                    onClick={() => handleDeleteRole(r.id)}
                    className="text-xs px-3 py-1.5 border border-red-500/30 text-red-500 rounded-lg hover:bg-red-500/10 transition-colors shadow-sm font-medium"
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
            {roles.length === 0 && (
              <div className="p-8 text-center border-2 border-dashed border-[var(--border-soft)] rounded-xl">
                <Shield className="w-8 h-8 mx-auto text-[var(--text-muted)] mb-3 opacity-50" />
                <h3 className="text-[var(--text-main)] font-medium mb-1">
                  No Roles Found
                </h3>
                <p className="text-sm text-[var(--text-muted)]">
                  Create custom roles to assign granular permissions to your
                  team members.
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Role Modal */}
      {showRoleModal && (
        <div className="fixed inset-0 bg-[var(--bg-app)]/80 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--bg-surface)] rounded-2xl max-w-lg w-full shadow-xl border border-[var(--border-soft)] max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between p-6 border-b border-[var(--border-soft)] shrink-0">
              <h2 className="text-xl font-bold text-[var(--text-main)]">
                {editingRole ? "Edit Role" : "Create Role"}
              </h2>
              <button
                onClick={() => setShowRoleModal(false)}
                className="text-[var(--text-muted)] hover:text-[var(--text-main)] transition-colors"
              >
                <X className="w-6 h-6" />
              </button>
            </div>
            <form
              onSubmit={handleSaveRole}
              className="flex flex-col flex-1 min-h-0"
            >
              <div className="p-6 space-y-6 overflow-y-auto flex-1 min-h-0">
                <div className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                      Role Name
                    </label>
                    <input
                      required
                      type="text"
                      value={roleForm.name}
                      onChange={(e) =>
                        setRoleForm({ ...roleForm, name: e.target.value })
                      }
                      className="w-full border border-[var(--border-soft)] rounded-xl p-3 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)]"
                      placeholder="e.g. Support Manager"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                      Description
                    </label>
                    <input
                      type="text"
                      value={roleForm.description}
                      onChange={(e) =>
                        setRoleForm({
                          ...roleForm,
                          description: e.target.value,
                        })
                      }
                      className="w-full border border-[var(--border-soft)] rounded-xl p-3 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)]"
                      placeholder="Describe this role's purpose..."
                    />
                  </div>
                </div>

                <div>
                  <h3 className="text-sm font-bold text-[var(--text-main)] mb-3">
                    Permissions
                  </h3>
                  <div className="rounded-xl border border-[var(--border-soft)] overflow-hidden">
                    {/* Header row */}
                    <div className="grid grid-cols-[1fr_auto_auto_auto] bg-[var(--bg-app)] border-b border-[var(--border-soft)]">
                      <div className="px-4 py-2.5 text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider">
                        Module
                      </div>
                      {["Read", "Write", "Delete"].map((a) => (
                        <div
                          key={a}
                          className="px-4 py-2.5 text-xs font-bold text-[var(--text-muted)] uppercase tracking-wider text-center w-16"
                        >
                          {a}
                        </div>
                      ))}
                    </div>
                    {/* Module rows */}
                    {Object.keys(roleForm.permissions).map((mod, idx) => {
                      const modPerms = (roleForm.permissions as any)[mod] as {
                        read: boolean;
                        write: boolean;
                        delete: boolean;
                      };
                      const toggle = (
                        action: "read" | "write" | "delete",
                        val: boolean,
                      ) => {
                        const updated = { ...modPerms, [action]: val };
                        // write implies read; delete implies read+write
                        if (action === "write" && val) updated.read = true;
                        if (action === "delete" && val) {
                          updated.read = true;
                          updated.write = true;
                        }
                        if (action === "read" && !val) {
                          updated.write = false;
                          updated.delete = false;
                        }
                        if (action === "write" && !val) updated.delete = false;
                        setRoleForm({
                          ...roleForm,
                          permissions: {
                            ...roleForm.permissions,
                            [mod]: updated,
                          },
                        });
                      };
                      return (
                        <div
                          key={mod}
                          className={`grid grid-cols-[1fr_auto_auto_auto] items-center ${
                            idx % 2 === 0
                              ? "bg-[var(--bg-surface)]"
                              : "bg-[var(--bg-app)]"
                          } hover:bg-brand-primary/5 transition-colors`}
                        >
                          <div className="px-4 py-3 text-sm font-medium text-[var(--text-main)] capitalize">
                            {MODULE_LABELS[mod] || mod}
                          </div>
                          {(["read", "write", "delete"] as const).map(
                            (action) => (
                              <div
                                key={action}
                                className="flex items-center justify-center w-16 py-3"
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    toggle(action, !modPerms[action])
                                  }
                                  className={`w-5 h-5 rounded flex items-center justify-center border-2 transition-all ${
                                    modPerms[action]
                                      ? action === "delete"
                                        ? "bg-red-500 border-red-500 text-white"
                                        : action === "write"
                                          ? "bg-amber-500 border-amber-500 text-white"
                                          : "bg-brand-primary border-brand-primary text-brand-accent"
                                      : "border-[var(--border-soft)] bg-transparent"
                                  }`}
                                >
                                  {modPerms[action] && (
                                    <svg
                                      className="w-3 h-3"
                                      fill="none"
                                      viewBox="0 0 24 24"
                                      stroke="currentColor"
                                      strokeWidth={3}
                                    >
                                      <path
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        d="M5 13l4 4L19 7"
                                      />
                                    </svg>
                                  )}
                                </button>
                              </div>
                            ),
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <p className="text-xs text-[var(--text-muted)] mt-2">
                    Write implies Read. Delete implies Read + Write.
                  </p>
                </div>
              </div>
              <div className="flex justify-end gap-3 p-6 border-t border-[var(--border-soft)] shrink-0">
                <button
                  type="button"
                  onClick={() => setShowRoleModal(false)}
                  className="px-5 py-2.5 text-[var(--text-muted)] font-medium hover:bg-[var(--bg-app)] rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!roleForm.name?.trim()}
                  className="px-5 py-2.5 bg-brand-primary text-brand-accent font-semibold rounded-xl hover:opacity-90 transition-opacity shadow-sm shadow-brand-primary/20 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Save Role
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Change Role Modal */}
      {showChangeRoleModal && userToChangeRole && (
        <div className="fixed inset-0 bg-[var(--bg-app)]/80 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--bg-surface)] rounded-2xl max-w-sm w-full shadow-xl border border-[var(--border-soft)] max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between p-6 border-b border-[var(--border-soft)] shrink-0">
              <h2 className="text-xl font-bold text-[var(--text-main)]">
                Change Role
              </h2>
              <button
                onClick={() => setShowChangeRoleModal(false)}
                className="text-[var(--text-muted)] hover:text-[var(--text-main)]"
              >
                <X className="w-6 h-6" />
              </button>
            </div>
            <form
              onSubmit={handleChangeRoleSubmit}
              className="flex flex-col flex-1 min-h-0"
            >
              <div className="p-6 space-y-4 overflow-y-auto flex-1 min-h-0">
                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-2">
                    Select new role for {userToChangeRole.first_name}
                  </label>
                  <select
                    value={userToChangeRole.role_id_to_set || ""}
                    onChange={(e) =>
                      setUserToChangeRole({
                        ...userToChangeRole,
                        role_id_to_set: e.target.value,
                      })
                    }
                    className="w-full border border-[var(--border-soft)] rounded-xl p-3 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)]"
                    required
                  >
                    <option value="" disabled>
                      Select a role...
                    </option>
                    {roles.map((r) => (
                      <option
                        key={r.id}
                        value={r.id}
                        className="bg-[var(--bg-surface)]"
                      >
                        {r.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex justify-end gap-3 p-6 border-t border-[var(--border-soft)] shrink-0">
                <button
                  type="button"
                  onClick={() => setShowChangeRoleModal(false)}
                  className="px-5 py-2.5 text-[var(--text-muted)] hover:bg-[var(--bg-app)] rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!userToChangeRole.role_id_to_set}
                  className="px-5 py-2.5 bg-brand-primary text-brand-accent font-semibold rounded-xl hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Update Role
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Team Member Modal */}
      {showAddUserModal && (
        <div className="fixed inset-0 bg-[var(--bg-app)]/80 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--bg-surface)] rounded-2xl max-w-md w-full shadow-xl border border-[var(--border-soft)] max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between p-6 border-b border-[var(--border-soft)] shrink-0">
              <h2 className="text-xl font-bold text-[var(--text-main)]">
                Add Team Member
              </h2>
              <button
                onClick={() => setShowAddUserModal(false)}
                className="text-[var(--text-muted)] hover:text-[var(--text-main)]"
              >
                <X className="w-6 h-6" />
              </button>
            </div>

            <form
              onSubmit={handleAddUser}
              className="flex flex-col flex-1 min-h-0"
            >
              <div className="p-6 space-y-4 overflow-y-auto flex-1 min-h-0">
                <div className="flex flex-col sm:flex-row gap-4">
                  <div className="flex-1">
                    <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                      First Name
                    </label>
                    <input
                      required
                      type="text"
                      value={newUser.first_name}
                      onChange={(e) =>
                        setNewUser({ ...newUser, first_name: e.target.value })
                      }
                      className="w-full border border-[var(--border-soft)] rounded-xl p-2.5 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)]"
                    />
                  </div>
                  <div className="flex-1">
                    <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                      Last Name
                    </label>
                    <input
                      required
                      type="text"
                      value={newUser.last_name}
                      onChange={(e) =>
                        setNewUser({ ...newUser, last_name: e.target.value })
                      }
                      className="w-full border border-[var(--border-soft)] rounded-xl p-2.5 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)]"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    Email
                  </label>
                  <input
                    required
                    type="email"
                    value={newUser.email}
                    onChange={(e) =>
                      setNewUser({ ...newUser, email: e.target.value })
                    }
                    className="w-full border border-[var(--border-soft)] rounded-xl p-2.5 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)]"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    Password (optional)
                  </label>
                  <p className="text-xs text-[var(--text-muted)] mb-1.5">
                    Leave it empty and we&apos;ll email them a link to choose
                    their own.
                  </p>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={newUser.password}
                    onChange={(e) =>
                      setNewUser({ ...newUser, password: e.target.value })
                    }
                    className="w-full border border-[var(--border-soft)] rounded-xl p-2.5 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)]"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    Role
                  </label>
                  <select
                    value={newUser.role}
                    onChange={(e) =>
                      setNewUser({ ...newUser, role: e.target.value })
                    }
                    className="w-full border border-[var(--border-soft)] rounded-xl p-2.5 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)]"
                  >
                    {roles.map((r) => (
                      <option
                        key={r.id}
                        value={r.id}
                        className="bg-[var(--bg-surface)]"
                      >
                        {r.name.charAt(0).toUpperCase() +
                          r.name.slice(1).replace("_", " ")}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex justify-end gap-3 p-6 border-t border-[var(--border-soft)] shrink-0">
                <button
                  type="button"
                  onClick={() => setShowAddUserModal(false)}
                  className="px-5 py-2.5 text-[var(--text-muted)] font-medium hover:bg-[var(--bg-app)] rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    !newUser.first_name?.trim() ||
                    !newUser.last_name?.trim() ||
                    !newUser.email?.trim()
                  }
                  className="px-5 py-2.5 bg-brand-primary text-brand-accent font-medium rounded-xl hover:opacity-90 transition-opacity shadow-sm shadow-brand-primary/20 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Add Member
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Set Password Modal */}
      {isPasswordModalOpen && (
        <div className="fixed inset-0 bg-[var(--bg-app)]/80 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--bg-surface)] rounded-2xl max-w-md w-full shadow-xl border border-[var(--border-soft)] max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between p-6 border-b border-[var(--border-soft)] bg-[var(--bg-app)]/50 shrink-0">
              <div>
                <h2 className="text-xl font-bold text-[var(--text-main)]">
                  Set Team Member Password
                </h2>
                <p className="text-xs text-[var(--text-muted)]">
                  Updating password for: {selectedUser?.email}
                </p>
              </div>
              <button
                onClick={() => {
                  setIsPasswordModalOpen(false);
                  setNewPassword("");
                }}
                className="text-[var(--text-muted)] hover:text-[var(--text-main)]"
              >
                <X className="w-6 h-6" />
              </button>
            </div>

            <form
              onSubmit={handleSetPassword}
              className="flex flex-col flex-1 min-h-0"
            >
              <div className="p-6 space-y-4 overflow-y-auto flex-1 min-h-0">
                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    New Password
                  </label>
                  <input
                    required
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="w-full border border-[var(--border-soft)] rounded-xl p-2.5 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)]"
                    placeholder="Enter new password"
                    autoFocus
                  />
                </div>
              </div>
              <div className="flex justify-end gap-3 p-6 border-t border-[var(--border-soft)] shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setIsPasswordModalOpen(false);
                    setNewPassword("");
                  }}
                  className="px-5 py-2.5 text-[var(--text-muted)] font-medium hover:bg-[var(--bg-app)] rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSettingPassword || !newPassword}
                  className="px-5 py-2.5 bg-brand-primary text-brand-accent font-medium rounded-xl hover:opacity-90 transition-opacity shadow-sm shadow-brand-primary/20 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSettingPassword ? "Updating..." : "Update Password"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Bank Account Modal */}
      {isBankModalOpen && (
        <div className="fixed inset-0 bg-[var(--bg-app)]/80 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--bg-surface)] rounded-2xl max-w-md w-full shadow-xl border border-[var(--border-soft)] max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between p-6 border-b border-[var(--border-soft)] bg-[var(--bg-app)]/50 shrink-0">
              <h2 className="text-xl font-bold text-[var(--text-main)]">
                {editingBankAccount ? "Edit Bank Account" : "Add Bank Account"}
              </h2>
              <button
                onClick={() => setIsBankModalOpen(false)}
                className="text-[var(--text-muted)] hover:text-[var(--text-main)]"
              >
                <X className="w-6 h-6" />
              </button>
            </div>

            <form
              onSubmit={handleSaveBankAccount}
              className="flex flex-col flex-1 min-h-0"
            >
              <div className="p-6 space-y-4 overflow-y-auto flex-1 min-h-0">
                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    Bank Name
                  </label>
                  <input
                    required
                    type="text"
                    value={bankFormData.bank_name}
                    onChange={(e) =>
                      setBankFormData({
                        ...bankFormData,
                        bank_name: e.target.value,
                      })
                    }
                    className="w-full border border-[var(--border-soft)] rounded-xl p-2.5 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)]"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    Account Number
                  </label>
                  <input
                    required
                    type="text"
                    value={bankFormData.account_number}
                    onChange={(e) =>
                      setBankFormData({
                        ...bankFormData,
                        account_number: e.target.value,
                      })
                    }
                    className="w-full border border-[var(--border-soft)] rounded-xl p-2.5 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)]"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    Account Name
                  </label>
                  <input
                    required
                    type="text"
                    value={bankFormData.account_name}
                    onChange={(e) =>
                      setBankFormData({
                        ...bankFormData,
                        account_name: e.target.value,
                      })
                    }
                    className="w-full border border-[var(--border-soft)] rounded-xl p-2.5 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)]"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    Account Type
                  </label>
                  <select
                    value={bankFormData.account_type}
                    onChange={(e) =>
                      setBankFormData({
                        ...bankFormData,
                        account_type: e.target.value,
                      })
                    }
                    className="w-full border border-[var(--border-soft)] rounded-xl p-2.5 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)]"
                  >
                    <option value="savings" className="bg-[var(--bg-surface)]">
                      Savings
                    </option>
                    <option value="current" className="bg-[var(--bg-surface)]">
                      Current
                    </option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    SWIFT Code
                  </label>
                  <input
                    type="text"
                    value={bankFormData.swift_code}
                    onChange={(e) =>
                      setBankFormData({
                        ...bankFormData,
                        swift_code: e.target.value,
                      })
                    }
                    className="w-full border border-[var(--border-soft)] rounded-xl p-2.5 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)]"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-[var(--text-muted)] mb-1">
                    Note
                  </label>
                  <textarea
                    rows={2}
                    value={bankFormData.notes}
                    onChange={(e) =>
                      setBankFormData({
                        ...bankFormData,
                        notes: e.target.value,
                      })
                    }
                    className="w-full border border-[var(--border-soft)] rounded-xl p-2.5 outline-none focus:border-brand-primary bg-[var(--bg-app)] text-[var(--text-main)] resize-none"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-3 p-6 border-t border-[var(--border-soft)] shrink-0">
                <button
                  type="button"
                  onClick={() => setIsBankModalOpen(false)}
                  className="px-5 py-2.5 text-[var(--text-muted)] font-medium hover:bg-[var(--bg-app)] rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    !bankFormData.bank_name?.trim() ||
                    !bankFormData.account_number?.trim() ||
                    !bankFormData.account_name?.trim()
                  }
                  className="px-5 py-2.5 bg-brand-primary text-brand-accent font-medium rounded-xl hover:opacity-90 transition-opacity shadow-sm shadow-brand-primary/20 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {editingBankAccount ? "Save Changes" : "Add Account"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Crop Modal */}
      {isCropModalOpen && logoImageToCrop && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
          <div className="bg-[var(--bg-surface)] rounded-2xl w-full max-w-md overflow-hidden shadow-2xl border border-[var(--border-soft)] flex flex-col">
            <div className="p-4 border-b border-[var(--border-soft)] flex items-center justify-between">
              <h2 className="text-lg font-bold text-[var(--text-main)]">
                Crop Logo
              </h2>
              <button
                onClick={() => {
                  setIsCropModalOpen(false);
                  setLogoImageToCrop(null);
                }}
                className="text-[var(--text-muted)] hover:text-[var(--text-main)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="relative w-full h-[300px] sm:h-[400px] bg-black">
              <Cropper
                image={logoImageToCrop}
                crop={crop}
                zoom={zoom}
                aspect={1}
                onCropChange={setCrop}
                onCropComplete={onCropComplete}
                onZoomChange={setZoom}
              />
            </div>
            <div className="p-4 flex justify-between items-center gap-4 bg-[var(--bg-surface)]">
              <input
                type="range"
                value={zoom}
                min={1}
                max={3}
                step={0.1}
                aria-labelledby="Zoom"
                onChange={(e) => setZoom(Number(e.target.value))}
                className="w-full"
              />
              <button
                onClick={handleConfirmCrop}
                disabled={isUploadingLogo}
                className="px-5 py-2 bg-brand-primary text-brand-accent font-medium rounded-xl hover:opacity-90 transition-opacity whitespace-nowrap"
              >
                {isUploadingLogo ? "Saving..." : "Save Logo"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
