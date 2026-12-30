import { Navigate, useParams } from "react-router-dom";

/** The old customer account page: accounts have closed (see login page). */
export function ClientPortalDashboard() {
  const { identifier } = useParams();
  localStorage.removeItem("client_token");
  localStorage.removeItem("client_info");
  return <Navigate to={`/public/store/${identifier}/login`} replace />;
}
