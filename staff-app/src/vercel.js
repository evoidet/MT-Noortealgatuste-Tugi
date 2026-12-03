import { attachDatabasePool } from "@vercel/functions";
import { createStaffApp } from "./app.js";
import { loadConfig } from "./config.js";
import { openDatabase } from "./database.js";
import { deploymentEnvironment, previewBlockers } from "./deployment-safety.js";

const stateKey = Symbol.for("noortetugi.staff.vercel-state");

/** Fail-closed handler: answers 503 without opening the database. */
function unavailable(payload) {
  return (_request, response) => {
    response.statusCode = 503;
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader("Cache-Control", "no-store");
    response.end(JSON.stringify({ error: "PREVIEW_NOT_ISOLATED", ...payload }));
  };
}

function initialise() {
  const preview = deploymentEnvironment(process.env.VERCEL_ENV, true) === "preview";
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    // Production must fail loudly; a Preview with incomplete variables stays inert.
    if (!preview) throw error;
    console.error("Preview staff API disabled: configuration incomplete.", { message: error?.message });
    return { app: unavailable({ reason: "configuration" }) };
  }
  // A Preview deployment never opens a database the owner has not confirmed
  // as isolated from Production (PREVIEW_DATABASE_ISOLATED=true).
  const blockers = previewBlockers(config);
  if (blockers.length) {
    console.error("Preview staff API disabled until isolated:", blockers.join(", "));
    return { app: unavailable({ reason: "isolation", missing: blockers }), config };
  }
  const database = openDatabase(config.storageDatabaseUrl);
  attachDatabasePool(database.raw);
  attachDatabasePool(database.rawLocks);
  const { app } = createStaffApp({ config, database });
  return { app, config, database };
}

if (!globalThis[stateKey]) {
  globalThis[stateKey] = initialise();
}

export default globalThis[stateKey].app;
