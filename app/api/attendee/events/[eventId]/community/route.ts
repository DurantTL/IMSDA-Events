import { z } from "zod";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { attendeeSignInStepPending } from "@/modules/attendee-accounts/portal-second-step";
import { attendeeCommunityActionSchema, attendeeCommunitySearchSchema, parseCommunityTopic } from "@/modules/community/domain";
import {
  acceptCommunityConduct,
  CommunityError,
  createCommunityPost,
  deleteCommunityPost,
  editCommunityPost,
  markCommunityNotificationsRead,
  getAttendeeCommunityPostPage,
  getCommunityMentionSuggestions,
  reportCommunityPost,
  searchAttendeeCommunityPosts,
  setCommunityAmen,
  setCommunityPollVote,
  updateCommunityNotifications,
} from "@/modules/community/repository";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { applyRateLimitHeaders, type RateLimitOutcome } from "@/modules/rate-limit/domain";
import { checkAttendeeCommunityPostRateLimit } from "@/modules/rate-limit/service";
import { youthSocialRefusal } from "@/modules/youth-accounts/social";

const privateHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
};

function json(body: unknown, init?: ResponseInit) {
  return Response.json(body, {
    ...init,
    headers: { ...privateHeaders, ...init?.headers },
  });
}

function apiError(error: unknown) {
  if (error instanceof z.ZodError) {
    return json({
      error: "INVALID_COMMUNITY_ACTION",
      message: error.issues[0]?.message ?? "Review the community action and try again.",
      issues: error.issues,
    }, { status: 400 });
  }
  if (error instanceof CommunityError) {
    return json({ error: error.code, message: error.message }, { status: error.status });
  }
  logError("Attendee community request failed", error);
  return json({
    error: "COMMUNITY_REQUEST_FAILED",
    message: "The community action could not be completed.",
  }, { status: 500 });
}

async function postHandler(
  request: Request,
  context: { params: Promise<{ eventId: string }> },
) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  let rateLimit: RateLimitOutcome | undefined;
  try {
    const { eventId } = await context.params;
    const current = await getCurrentAttendee();
    if (current.via !== "attendee" || !current.account) {
      return json({ message: "Sign in as an attendee to use the community." }, { status: 401 });
    }
    const youthRefusal = youthSocialRefusal(current.account);
    if (youthRefusal) return youthRefusal;
    // A club role that still owes its emailed sign-in code (#1410) has not finished signing in.
    if (await attendeeSignInStepPending()) return signInStepRequired();
    const input = attendeeCommunityActionSchema.parse(await request.json());
    if (input.action === "CREATE_POST" || input.action === "EDIT_POST" || input.action === "SET_AMEN" || input.action === "SET_POLL_VOTE") {
      rateLimit = await checkAttendeeCommunityPostRateLimit(
        request,
        current.account.id,
        eventId,
        input.action === "SET_AMEN" ? "amen" : input.action === "SET_POLL_VOTE" ? "vote" : input.action === "EDIT_POST" ? "edit" : input.parentId ? "reply" : "post",
      );
      if (!rateLimit.allowed) {
        return applyRateLimitHeaders(
          json({ message: "You are doing that too quickly. Please wait and try again." }, { status: 429 }),
          rateLimit,
        );
      }
    }
    let poll: unknown;
    switch (input.action) {
      case "ACCEPT_CONDUCT":
        await acceptCommunityConduct(current.account, eventId);
        break;
      case "UPDATE_NOTIFICATIONS":
        await updateCommunityNotifications(current.account, eventId, input.preference);
        break;
      case "CREATE_POST":
        await createCommunityPost(current.account, eventId, input);
        break;
      case "SET_AMEN":
        await setCommunityAmen(current.account, eventId, input);
        break;
      case "SET_POLL_VOTE":
        poll = await setCommunityPollVote(current.account, eventId, input);
        break;
      case "EDIT_POST":
        await editCommunityPost(current.account, eventId, input);
        break;
      case "DELETE_POST":
        await deleteCommunityPost(current.account, eventId, input);
        break;
      case "REPORT_POST":
        await reportCommunityPost(current.account, eventId, input);
        break;
      case "MARK_NOTIFICATIONS_READ":
        await markCommunityNotificationsRead(current.account, eventId);
        break;
    }
    return rateLimit
      ? applyRateLimitHeaders(json({ ok: true, ...(poll ? { poll } : {}) }), rateLimit)
      : json({ ok: true });
  } catch (error) {
    const response = apiError(error);
    return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
  }
}

function signInStepRequired() {
  return json(
    { code: "SECOND_STEP_REQUIRED", message: "Finish signing in to use the community." },
    { status: 403 },
  );
}

async function getHandler(
  request: Request,
  context: { params: Promise<{ eventId: string }> },
) {
  try {
    const { eventId } = await context.params;
    const current = await getCurrentAttendee();
    if (current.via !== "attendee" || !current.account) {
      return json({ message: "Sign in as an attendee to search the community." }, { status: 401 });
    }
    const youthRefusal = youthSocialRefusal(current.account);
    if (youthRefusal) return youthRefusal;
    // A club role that still owes its emailed sign-in code (#1410) has not finished signing in.
    if (await attendeeSignInStepPending()) return signInStepRequired();
    const params = new URL(request.url).searchParams;
    const mention = params.get("mention");
    if (mention !== null) {
      return json({ people: await getCommunityMentionSuggestions(current.account, eventId, attendeeCommunitySearchSchema.parse(mention)) });
    }
    const cursor = params.get("cursor");
    const topic = parseCommunityTopic(params.get("topic"));
    if (cursor !== null) {
      const validCursor = z.string().min(1).max(100).parse(cursor);
      return json(await getAttendeeCommunityPostPage(current.account, eventId, validCursor, topic));
    }
    const query = attendeeCommunitySearchSchema.parse(params.get("q") ?? "");
    // An empty search is the board's normal list, paged by cursor like any other load.
    if (query === "") {
      return json(topic
        ? await getAttendeeCommunityPostPage(current.account, eventId, undefined, topic)
        : await getAttendeeCommunityPostPage(current.account, eventId));
    }
    return json({ results: await searchAttendeeCommunityPosts(current.account, eventId, query) });
  } catch (error) {
    return apiError(error);
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
