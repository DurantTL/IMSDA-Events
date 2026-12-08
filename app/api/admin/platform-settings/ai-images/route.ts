import { z } from "zod";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { AiImageSettingsError, getAiImageSettingsView, removeOpenAiKey, saveMonthlyCap, saveOpenAiKey } from "@/modules/image-generation/key-settings";
import { getMonthUsed } from "@/modules/image-generation/header-images";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

/**
 * The AI header image key and monthly cap (#1913 part 2): system administrators only, checked on every call. The key
 * arrives in a PUT body and is never returned, logged or audited.
 */
async function requireSystemAdmin() {
  const { user } = await getCurrentSession();
  return user && user.globalRole === "SYSTEM_ADMIN" ? user : null;
}

const forbidden = () =>
  Response.json({ error: "SYSTEM_ADMIN_REQUIRED", message: "Only a system administrator can change the image generator settings." }, { status: 403 });

const keySchema = z.object({ key: z.string().max(400) }).strict();
const capSchema = z.object({ monthlyCap: z.number() }).strict();

function failure(error: unknown, what: string) {
  if (error instanceof AiImageSettingsError) return Response.json({ error: "AI_IMAGES_INVALID", message: error.message }, { status: 400 });
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return Response.json({ error: "INVALID_REQUEST", message: "That request was not understood." }, { status: 400 });
  }
  logError(`${what} failed`, error);
  return Response.json({ error: "AI_IMAGES_FAILED", message: "The change could not be saved." }, { status: 500 });
}

async function view() {
  return getAiImageSettingsView(await getMonthUsed());
}

async function putHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  const user = await requireSystemAdmin();
  if (!user) return forbidden();
  try {
    const input = keySchema.parse(await request.json());
    await saveOpenAiKey(input.key, user.id);
    return Response.json({ settings: await view() });
  } catch (error) {
    return failure(error, "Saving the image generator key");
  }
}

async function patchHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  const user = await requireSystemAdmin();
  if (!user) return forbidden();
  try {
    const input = capSchema.parse(await request.json());
    await saveMonthlyCap(input.monthlyCap, user.id);
    return Response.json({ settings: await view() });
  } catch (error) {
    return failure(error, "Changing the image generator cap");
  }
}

async function deleteHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  const user = await requireSystemAdmin();
  if (!user) return forbidden();
  try {
    await removeOpenAiKey(user.id);
    return Response.json({ settings: await view() });
  } catch (error) {
    return failure(error, "Removing the image generator key");
  }
}

export const PUT = withRequestContext(putHandler);
export const PATCH = withRequestContext(patchHandler);
export const DELETE = withRequestContext(deleteHandler);
