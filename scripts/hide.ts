// For whoever runs the site: takes an event off the home page and the public record for good.
// Tickets already sold still work. Usage: pnpm deploy:hide <the part of the address after /e/>
import fs from "node:fs";
import { Kofa } from "../server/core.ts";
import { openDb } from "../server/db.ts";
import type { Fiber } from "../server/fiber.ts";

const slug = process.argv[2], file = process.env.DB_FILE ?? "data/kofa.db";
if (!slug || !fs.existsSync(file)) {
  console.error(slug ? `No database at ${file}` : "Say which event: pnpm deploy:hide <event address>");
  process.exit(1);
}
const app = new Kofa(openDb(file), {} as Fiber); // hiding never talks to the node
try {
  app.hide(slug);
  console.log(`Hidden: ${app.event(slug).title}`);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
