/** The pictures an event can wear. Each is a file in web/public/img, named after its key. */
export const COVERS = ["concert", "party", "talk", "workshop", "comedy", "festival"] as const;
export type Cover = (typeof COVERS)[number];

export const COVER_NAMES: Record<Cover, string> = {
  concert: "Concert or show",
  party: "Party or night out",
  talk: "Talk or meetup",
  workshop: "Workshop or class",
  comedy: "Comedy or theatre",
  festival: "Food or festival",
};

// Checked in order, so "comedy night" is comedy, not a party.
const WORDS: [Cover, RegExp][] = [
  ["comedy", /comed|stand-?up|theat|drama|play\b|improv|open mic/i],
  ["workshop", /workshop|class|course|bootcamp|training|hackathon|hands-on|learn/i],
  ["talk", /meet-?up|talk|summit|conference|panel|forum|webinar|seminar|keynote|demo day|devcon|web3|crypto|tech/i],
  ["festival", /food|market|festival|fair\b|bazaar|brunch|tasting|carnival/i],
  ["party", /party|night out|club|rave|owambe|afterparty|mixer|social|birthday|dance/i],
  ["concert", /concert|live|gig|band|music|dj\b|show|album|tour|session/i],
];

/** The event's own choice, else one that fits its title, else a steady pick so the same event always looks the same. */
export function coverFor(e: { cover?: string | null; title: string; slug: string }): Cover {
  if (e.cover && (COVERS as readonly string[]).includes(e.cover)) return e.cover as Cover;
  for (const [cover, re] of WORDS) if (re.test(e.title)) return cover;
  let h = 0;
  for (const c of e.slug) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COVERS[h % COVERS.length]!;
}
