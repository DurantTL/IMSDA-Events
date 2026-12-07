import type { Metadata } from "next";
import { AdminHubPage } from "../hub-page";

export const metadata: Metadata = { title: "Staff and access" };
export const dynamic = "force-dynamic";

export default function AdminHubPeoplePage() {
  return <AdminHubPage hub="people" />;
}
