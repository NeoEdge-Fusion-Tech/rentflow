import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AuthService, PaymentService } from "../api";
import { useNotification } from "../context/NotificationContext";
import { MarketingLayout } from "../components/marketing/MarketingLayout";
import { Faq, FinalCta } from "../components/marketing/sections";
import {
  Plan,
  PricingPlans,
  premiumAnswer,
  usePlans,
} from "../components/marketing/plans";
import { MARKETPLACE_ACCESS_CONFIG } from "../config/marketplaceAccess";

/**
 * Public pricing page. Plans come from the API; signed-out visitors are
 * sent to sign up, signed-in users go through the Paystack upgrade.
 */
export function Pricing() {
  const navigate = useNavigate();
  const { showNotification } = useNotification();
  const plans = usePlans();
  const [isUpgrading, setIsUpgrading] = useState(false);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const token =
    localStorage.getItem("token") || sessionStorage.getItem("token");

  useEffect(() => {
    if (!token) return;
    AuthService.getMe()
      .then((res) => setCurrentUser(res.data))
      .catch(() => {});
  }, [token]);

  const handleUpgrade = async (plan: Plan) => {
    if (!token) {
      navigate("/register");
      return;
    }
    try {
      setIsUpgrading(true);
      // Same endpoint the Settings billing tab uses.
      const res = await PaymentService.createSubscriptionLink(plan.name);
      if (res.data.payment_url) {
        window.location.href = res.data.payment_url;
      } else {
        showNotification("Plan updated successfully", "success");
        navigate("/settings?tab=billing");
      }
    } catch (e: any) {
      console.error(e);
      showNotification(
        e.response?.data?.error || "Failed to initialize subscription.",
        "error",
      );
    } finally {
      setIsUpgrading(false);
    }
  };

  const handleDowngrade = () => {
    if (!token) {
      navigate("/register");
      return;
    }
    showNotification(
      "To cancel your plan, please contact support at support@neoedge.com or downgrade from your workspace settings.",
      "info",
    );
  };

  // The same switch as the store's Coming Soon mask (fix list 12).
  const storeNotOpen = MARKETPLACE_ACCESS_CONFIG.enabled;

  return (
    <MarketingLayout title="Pricing | NeoOps">
      <div className="ne-page-top">
        {storeNotOpen && (
          <div
            className="ne-wrap"
            style={{ textAlign: "center", marginBottom: "24px" }}
          >
            <span className="ne-soon" style={{ fontSize: "14px" }}>
              Coming soon
            </span>
            <p style={{ marginTop: "10px" }}>
              Paid plans open when the NeoOps store opens. The prices below may
              still change.
            </p>
          </div>
        )}
        <PricingPlans
          comingSoon={storeNotOpen}
          data={plans}
          onChooseFree={handleDowngrade}
          onChoosePremium={handleUpgrade}
          isUpgrading={isUpgrading}
          currentPlanName={currentUser?.subscription_plan}
        />
      </div>
      <Faq premiumAnswer={premiumAnswer(plans)} />
      <FinalCta />
    </MarketingLayout>
  );
}
