// Weekly review: reads and writes one page per trading week in the Notion
// database "Weekly Performance Review" (env.WEEKREVIEW_DATABASE_ID).
//
// The page has no lock: like the rest of this public journal, anyone who can reach
// the Worker can read it. The Origin check below only keeps other websites from
// calling it from a browser. It is not authentication.
import { json } from "../lib/http.js";
import {
  ALLOWED_ORIGINS, REVIEW_TITLE, addDays, chunks, deleteBlocks, findPage, heading2, listChildren,
  notion, notionAccessError, pageTitle, plain, splitSections, validWeek,
} from "../lib/weekPage.js";
import { loadAllTrades } from "./trades.js";

// Labels are the headings written to the Notion page body. They are also how the
// page is read back, so changing one orphans the answers saved under the old name.
const FIELDS = [
  ["story", "Hoe was mijn week?"],
  ["worked", "Wat werkte goed?"],
  ["failed", "Wat werkte niet?"],
  ["recurring", "Herken ik dit? Komt het terug?"],
  ["focus", "Mijn focus voor volgende week"],
  ["tradeType", "Type trade dat wel of niet werkte"],
  ["market", "Markt die wel of niet werkte"],
  ["daytime", "Dag of tijd die wel of niet werkte"],
  ["entryEarly", "Te vroeg ingestapt?"],
  ["entryLate", "Te laat ingestapt?"],
  ["tpEarly", "Te vroeg winst genomen?"],
  ["tpLate", "Te laat winst genomen?"],
  ["stops", "Stops te strak?"],
  ["riskReward", "Slechte risk/reward trades genomen?"],
  ["risk", "Te veel of te weinig risico genomen?"],
  ["missed", "Trades gemist?"],
  ["deviation", "Afgeweken van mijn plan? Waarom en wat was de uitkomst?"],
];
const labelById = Object.fromEntries(FIELDS);
const idByLabel = Object.fromEntries(FIELDS.map(([id, label]) => [label, id]));

const MAX_FIELD = 4000;
const MAX_BODY = 60000;

function toBlocks(fields) {
  const blocks = [];
  for (const [id, label] of FIELDS) {
    const answer = (fields[id] || "").trim();
    if (!answer) continue;
    blocks.push({ object: "block", type: "heading_3", heading_3: { rich_text: chunks(label) } });
    for (const line of answer.split(/\n+/)) {
      if (line.trim()) blocks.push({ object: "block", type: "paragraph", paragraph: { rich_text: chunks(line) } });
    }
  }
  return [heading2(REVIEW_TITLE), ...blocks.slice(0, 99)];
}

// Reads the review section only; the outlook section on the same page is not ours.
function readFields(blocks) {
  const fields = {};
  let current = null;
  for (const block of blocks) {
    if (block.type === "heading_3") {
      current = idByLabel[plain(block.heading_3.rich_text)] || null;
    } else if (current && block.type === "paragraph") {
      const line = plain(block.paragraph.rich_text);
      fields[current] = fields[current] ? fields[current] + "\n" + line : line;
    }
  }
  return fields;
}

async function weekStats(env, week) {
  const end = addDays(week, 6);
  const trades = (await loadAllTrades(env)).filter((t) => t.date.slice(0, 10) >= week && t.date.slice(0, 10) <= end);
  return {
    trades: trades.length,
    wins: trades.filter((t) => t.win).length,
    netProfit: Math.round(trades.reduce((s, t) => s + t.pnl, 0) * 100) / 100,
    totalR: Math.round(trades.reduce((s, t) => s + t.r, 0) * 100) / 100,
  };
}

function describe(page, fields, stats) {
  const p = page?.properties || {};
  return {
    found: !!page,
    url: page?.url || null,
    rating: p["Week Rate (1-10)"]?.number ?? null,
    fields: fields || {},
    stats,
  };
}

export async function handleWeekReview(request, env) {
  const origin = request.headers.get("Origin");
  if (!ALLOWED_ORIGINS.includes(origin)) return json({ success: false, message: "Forbidden" }, 403);
  if (!env.WEEKREVIEW_DATABASE_ID || !env.NOTION_API_KEY) return json({ success: false, message: "Not configured" }, 503);

  const url = new URL(request.url);
  try {
    if (request.method === "GET") {
      const week = url.searchParams.get("week");
      if (!validWeek(week)) return json({ success: false, message: "Invalid week" }, 400);
      const [page, stats] = await Promise.all([findPage(env, week), weekStats(env, week)]);
      const fields = page ? readFields(splitSections(await listChildren(env, page.id)).review) : {};
      return json({ success: true, week, ...describe(page, fields, stats) });
    }

    if (request.method !== "POST") return json({ success: false, message: "Method not allowed" }, 405);
    const raw = await request.text();
    if (raw.length > MAX_BODY) return json({ success: false, message: "Too large" }, 413);
    let payload;
    try { payload = JSON.parse(raw); } catch { return json({ success: false, message: "Invalid JSON" }, 400); }

    const { week, rating } = payload || {};
    const input = payload?.fields && typeof payload.fields === "object" ? payload.fields : {};
    if (!validWeek(week)) return json({ success: false, message: "Invalid week" }, 400);
    if (rating !== null && rating !== undefined && !(Number.isInteger(rating) && rating >= 1 && rating <= 10)) {
      return json({ success: false, message: "Invalid rating" }, 400);
    }
    const fields = {};
    for (const id of Object.keys(labelById)) {
      const value = input[id];
      if (value === undefined || value === null || value === "") continue;
      if (typeof value !== "string" || value.length > MAX_FIELD) return json({ success: false, message: "Invalid " + id }, 400);
      fields[id] = value;
    }
    if (!Object.keys(fields).length && !rating) return json({ success: false, message: "Nothing to save" }, 400);

    const properties = {
      Questions: { title: [{ type: "text", text: { content: pageTitle(week) } }] },
      "Review Date": { date: { start: addDays(week, 4) } },
      "Week Rate (1-10)": { number: rating ?? null },
      Notes: { rich_text: chunks((fields.story || "").slice(0, 2000)) },
      Reviewed: { checkbox: true },
    };

    let page = await findPage(env, week);
    if (page) {
      await notion(env, `/pages/${page.id}`, "PATCH", { properties });
      const { review } = splitSections(await listChildren(env, page.id));
      await deleteBlocks(env, review);
      await notion(env, `/blocks/${page.id}/children`, "PATCH", { children: toBlocks(fields) });
    } else {
      page = await notion(env, "/pages", "POST", {
        parent: { database_id: env.WEEKREVIEW_DATABASE_ID },
        properties,
        children: toBlocks(fields),
      });
    }
    return json({ success: true, week, found: true, url: page.url, rating: rating ?? null, fields });
  } catch (err) {
    console.error("week-review", err.status, err.code);
    const failure = notionAccessError(err);
    return json(failure.body, failure.status);
  }
}
