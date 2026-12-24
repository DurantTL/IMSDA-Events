import { describe, expect, it } from "vitest";
import { mergeMessages } from "@/modules/club-chat/domain";

const message = (id: string, minute: number, body = "") => ({ id, createdAt: `2027-01-01T00:0${minute}:00.000Z`, body });

describe("joining loaded messages", () => {
  it("keeps one of each, oldest first, with the newer answer winning", () => {
    expect(mergeMessages([message("b", 2, "old"), message("a", 1)], [message("c", 3), message("b", 2, "new")]))
      .toEqual([message("a", 1), message("b", 2, "new"), message("c", 3)]);
  });
});
