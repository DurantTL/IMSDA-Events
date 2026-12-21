import "server-only";

import { hasDirectoryOptionSource, withDirectoryOptions } from "@/modules/organizations/directory-form-options";
import { getOrganizationDirectory } from "@/modules/organizations/directory-options";
import type { InformationFormDefinition } from "@/modules/information-forms/definition";

/** Fills a club, church or school picker with the live directory plus "Not listed", as registration forms do. */
export async function withLiveDirectory(definition: InformationFormDefinition): Promise<InformationFormDefinition> {
  return hasDirectoryOptionSource(definition) ? withDirectoryOptions(definition, await getOrganizationDirectory()) : definition;
}
