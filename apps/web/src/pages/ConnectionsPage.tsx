import React, { useContext } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { OrganizationContext } from "../components/layouts/DashboardLayout";
import { ConnectionsView } from "../components/outreach/ConnectionsMap";

/**
 * An owner's buyers and sellers, drawn on a page of its own so the map has the whole screen.
 * /outreach/connections/<owner id>?name=<owner's name>&from=<the Outreach page it was opened from>
 */
const ConnectionsPage: React.FC = () => {
  const { selectedOrg } = useContext(OrganizationContext);
  const organizationId = selectedOrg?.id || undefined;
  const { contactId = "" } = useParams<{ contactId: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const name = searchParams.get("name") ?? "";
  const from = searchParams.get("from") ?? "";
  // Back to the list it came from, with this owner's sheet open again.
  const leave = () =>
    navigate(
      `${from.startsWith("/outreach") ? from : "/outreach"}?owner=${encodeURIComponent(contactId)}`,
    );
  if (!organizationId)
    return <p className="p-6 text-sm text-gray-500">Reading…</p>;
  return (
    <ConnectionsView
      key={contactId}
      organizationId={organizationId}
      contactId={contactId}
      name={name}
      onLeave={leave}
    />
  );
};

export default ConnectionsPage;
