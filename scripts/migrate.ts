// FILE: scripts/migrate.ts
// Optional helper: `npm run db:migrate`. Opens the database (which creates every table) and prints the
// table list, so you can confirm the database is healthy.

import { db, databasePath } from "../src/lib/db";

// Opening the database applies the schema (see src/lib/schema.ts), so this is just a check.
const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
  .all() as { name: string }[];
// Print where the database file lives and which tables it contains.
console.log(`Database ready at ${databasePath}`);
console.log(`Tables: ${tables.map((t) => t.name).join(", ")}`);
