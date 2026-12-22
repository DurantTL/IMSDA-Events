import { externalApiListRoute } from "@/modules/external-api/list-route";
import { listApiRegistrations } from "@/modules/external-api/resources";

export const GET = externalApiListRoute("registrations:read", "registrations", listApiRegistrations);
