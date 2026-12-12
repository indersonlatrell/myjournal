// Shared by the weekly review (looking back) and the weekly outlook (looking ahead).
// Both live on the same Notion page per trading week in "Weekly Performance Review".
// The page body is split in two sections by a heading_2: "Vooruitblik" (outlook) and
// "Terugblik" (review). Each route only rewrites its own section. Blocks before any
// heading_2 belong to the review, which is how pages from before the split read.
import { NOTION_VERSION } from "./notion.js";

export const ALLOWED_ORIGINS = ["https://myjournal-6nce.onrender.com", "http://localhost:5173"];
export const OUTLOOK_TITLE = "Vooruitblik";
export const REVIEW_TITLE = "Terugblik";

export const notion = async (env, path, method = "GET", body) => {
  const res = await fetch("https://api.notion.com/v1" + path, {
    method,
    headers: {
      Authorization: `Bearer ${env.NOTION_API_KEY}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.message || `Notion ${res.status}`);
    err.status = res.status;
    err.code = data?.code;
    throw err;
  }
  return data;
};

// multipart upload of the file bytes (the Content-Type header, with boundary, is set by fetch).
export async function notionSend(env, path, form) {
  const res = await fetch("https://api.notion.com/v1" + path, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.NOTION_API_KEY}`, "Notion-Version": NOTION_VERSION },
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.message || `Notion ${res.status}`);
    err.status = res.status;
    err.code = data?.code;
    throw err;
  }
  return data;
}

export const isoDay = (date) => date.toISOString().slice(0, 10);
export const addDays = (week, days) => {
  const d = new Date(week + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return isoDay(d);
};
export function validWeek(week) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week || "")) return false;
  const d = new Date(week + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && isoDay(d) === week && d.getUTCDay() === 1;
}

// Notion allows 2000 characters per text object.
export const chunks = (text) => {
  const out = [];
  for (let i = 0; i < text.length; i += 2000) out.push({ type: "text", text: { content: text.slice(i, i + 2000) } });
  return out.length ? out : [{ type: "text", text: { content: "" } }];
};
export const plain = (rich) => (rich || []).map((t) => t.plain_text).join("");

export const heading2 = (text) => ({ object: "block", type: "heading_2", heading_2: { rich_text: chunks(text) } });

export async function listChildren(env, id) {
  const results = [];
  let cursor;
  for (let i = 0; i < 5; i++) {
    const data = await notion(env, `/blocks/${id}/children?page_size=100${cursor ? "&start_cursor=" + cursor : ""}`);
    results.push(...data.results);
    if (!data.has_more) break;
    cursor = data.next_cursor;
  }
  return results;
}

export function splitSections(blocks) {
  const out = { review: [], outlook: [] };
  let current = "review";
  for (const block of blocks) {
    if (block.type === "heading_2") {
      const title = plain(block.heading_2.rich_text);
      if (title === OUTLOOK_TITLE) current = "outlook";
      else if (title === REVIEW_TITLE) current = "review";
    }
    out[current].push(block);
  }
  return out;
}

export async function deleteBlocks(env, blocks) {
  for (let i = 0; i < blocks.length; i += 8) {
    await Promise.all(blocks.slice(i, i + 8).map((b) => notion(env, `/blocks/${b.id}`, "DELETE")));
  }
}

export async function findPage(env, week) {
  const data = await notion(env, `/databases/${env.WEEKREVIEW_DATABASE_ID}/query`, "POST", {
    page_size: 1,
    filter: { and: [
      { property: "Review Date", date: { on_or_after: week } },
      { property: "Review Date", date: { on_or_before: addDays(week, 6) } },
    ] },
  });
  return data.results[0] || null;
}

export function pageTitle(week) {
  const d = new Date(week + "T00:00:00Z");
  const jan4 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const firstMonday = new Date(jan4);
  firstMonday.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() + 6) % 7));
  const number = Math.floor((d - firstMonday) / (7 * 86400000)) + 1;
  return `Week ${number} · ${week} t/m ${addDays(week, 4)}`;
}

export const notionAccessError = (err) => {
  const missing = err.status === 404 || err.code === "object_not_found";
  return { missing, body: { success: false, code: missing ? "notion_access" : "notion_error", message: missing ? "Notion database not shared with the integration" : "Notion error" }, status: missing ? 424 : 502 };
};
