import { describe, expect, it } from "vitest";
import { buildApi } from "../server/api.ts";
import { COVERS, coverFor } from "../shared/covers.ts";
import { setup } from "./fake.ts";

process.env.LOG = "off";
const view = async (s: ReturnType<typeof setup>, slug: string) => (await (await buildApi(s.app).request(`/api/events/${slug}`)).json()) as { cover: string };

describe("event pictures", () => {
  it("an organizer's choice is kept and shown", async () => {
    const s = setup(), { event } = s.makeEvent({ cover: "comedy" });
    expect((await view(s, event.slug)).cover).toBe("comedy");
  });
  it("without a choice the title picks a fitting picture", () => {
    expect(coverFor({ title: "Campus Comedy Night", slug: "a" })).toBe("comedy");
    expect(coverFor({ title: "Rooftop party", slug: "a" })).toBe("party");
    expect(coverFor({ title: "Web3 meetup", slug: "a" })).toBe("talk");
    expect(coverFor({ title: "Pottery workshop", slug: "a" })).toBe("workshop");
  });
  it("with nothing to go on, the same event always gets the same picture", () => {
    const a = coverFor({ title: "Zzz", slug: "zzz-1a2b3c" });
    expect(COVERS).toContain(a);
    expect(coverFor({ title: "Zzz", slug: "zzz-1a2b3c" })).toBe(a);
  });
  it("a choice beats the title", () => {
    expect(coverFor({ title: "Comedy night", slug: "a", cover: "concert" })).toBe("concert");
  });
  it("an event made before pictures existed still gets one", async () => {
    const s = setup(), { event } = s.makeEvent();
    s.db.prepare("update events set cover = null where id = ?").run(event.id);
    expect(COVERS).toContain((await view(s, event.slug)).cover);
  });
  it("an unknown picture name is refused", async () => {
    const s = setup(), body = { title: "X", description: "", venue: "V", organizer: "O", startsAt: Date.now() + 36e5, endsAt: Date.now() + 72e5, priceCkb: 5, capacity: 5, cover: "../../etc/passwd" };
    const r = await buildApi(s.app).request("/api/events", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(r.status).toBe(400);
  });
});
