// Weekly outlook: the analysis of the coming week (what I expect, what I look forward to,
// how I'll trade, the risk profile per account, chart screenshots). It lives on the same
// Notion page per week as the weekly review, in its own "Vooruitblik" section (see
// lib/weekPage.js). Like the review there is no lock beyond the site password and the
// Origin check.
//
//   GET  /week-outlook?week=YYYY-MM-DD        -> { fields, accounts, images, url }
//   POST /week-outlook                        -> saves the section
//   POST /week-outlook/image?week=...         -> raw image body, answers { uploadId }
//
// Screenshots are uploaded to Notion first (file upload API) and attached to the page on
// save. Screenshots that are already on the page stay in place, only their caption changes.
import { json } from "../lib/http.js";
import {
  ALLOWED_ORIGINS, OUTLOOK_TITLE, addDays, chunks, deleteBlocks, findPage, heading2, listChildren,
  notion, notionAccessError, notionSend, pageTitle, plain, splitSections, validWeek,
} from "../lib/weekPage.js";

const FIELDS = [
  ["expectation", "Wat verwacht ik van de week?"],
  ["forward", "Waar kijk ik naar uit?"],
  ["scenarios", "Scenario's en belangrijke levels"],
  ["plan", "Hoe ga ik traden?"],
];
const labelById = Object.fromEntries(FIELDS);
const idByLabel = Object.fromEntries(FIELDS.map(([id, label]) => [label, id]));

const PROFILES = { capital: "Kapitaal beheren", breakeven: "Break-even / uit drawdown", profit: "Winst maken" };
const profileByLabel = Object.fromEntries(Object.entries(PROFILES).map(([id, label]) => [label, id]));
const ACCOUNT_PREFIX = "Account · ";
// Lines at the start of an account paragraph. Everything after them is the free note.
const META = [["Profiel: ", "profile"], ["Risico per trade: ", "risk"], ["Stand: ", "snapshot"]];

const MAX_FIELD = 4000;
const MAX_BODY = 120000;
const MAX_IMAGE = 8 * 1024 * 1024;
const MAX_IMAGES = 12;
const MAX_ACCOUNTS = 12;
const IMAGE_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

const heading3 = (text) => ({ object: "block", type: "heading_3", heading_3: { rich_text: chunks(text) } });
const paragraph = (text) => ({ object: "block", type: "paragraph", paragraph: { rich_text: chunks(text) } });
const imageBlock = ({ uploadId, caption }) => ({
  object: "block",
  type: "image",
  image: { type: "file_upload", file_upload: { id: uploadId }, caption: caption ? chunks(caption) : [] },
});

function toTextBlocks(fields, accounts) {
  const blocks = [heading2(OUTLOOK_TITLE)];
  for (const [id, label] of FIELDS) {
    const answer = (fields[id] || "").trim();
    if (!answer) continue;
    blocks.push(heading3(label), paragraph(answer));
  }
  for (const a of accounts) {
    if (!a.profile && !a.risk && !a.note) continue;
    const lines = [];
    if (a.profile) lines.push("Profiel: " + PROFILES[a.profile]);
    if (a.risk) lines.push("Risico per trade: " + a.risk);
    if (a.snapshot) lines.push("Stand: " + a.snapshot);
    if (a.note) lines.push(a.note);
    blocks.push(heading3(ACCOUNT_PREFIX + a.name), paragraph(lines.join("\n")));
  }
  return blocks.slice(0, 99);
}

function parseOutlook(blocks) {
  const fields = {};
  const accounts = [];
  const images = [];
  let field = null;
  let account = null;
  for (const block of blocks) {
    if (block.type === "heading_3") {
      const title = plain(block.heading_3.rich_text);
      field = idByLabel[title] || null;
      account = null;
      if (title.startsWith(ACCOUNT_PREFIX)) {
        account = { name: title.slice(ACCOUNT_PREFIX.length), profile: null, risk: "", snapshot: "", note: "" };
        accounts.push(account);
      }
    } else if (block.type === "paragraph") {
      const text = plain(block.paragraph.rich_text);
      if (field) fields[field] = fields[field] ? fields[field] + "\n" + text : text;
      else if (account) {
        const lines = text.split("\n");
        while (lines.length) {
          const meta = META.find(([prefix]) => lines[0].startsWith(prefix));
          if (!meta) break;
          const value = lines.shift().slice(meta[0].length);
          account[meta[1]] = meta[1] === "profile" ? profileByLabel[value] || null : value;
        }
        account.note = lines.join("\n");
      }
    } else if (block.type === "image") {
      const file = block.image.type === "external" ? block.image.external : block.image.file;
      images.push({ blockId: block.id, url: file?.url || null, caption: plain(block.image.caption) });
    }
  }
  return { fields, accounts, images };
}

function validate(payload) {
  const { week } = payload || {};
  if (!validWeek(week)) return { error: "Invalid week" };
  const input = payload.fields && typeof payload.fields === "object" ? payload.fields : {};
  const fields = {};
  for (const id of Object.keys(labelById)) {
    const value = input[id];
    if (value === undefined || value === null || value === "") continue;
    if (typeof value !== "string" || value.length > MAX_FIELD) return { error: "Invalid " + id };
    fields[id] = value;
  }
  const accounts = [];
  for (const a of Array.isArray(payload.accounts) ? payload.accounts : []) {
    if (accounts.length >= MAX_ACCOUNTS) return { error: "Too many accounts" };
    const name = typeof a?.name === "string" ? a.name.trim().slice(0, 120) : "";
    const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
    if (!name || /\n/.test(name)) return { error: "Invalid account" };
    if (a.profile && !PROFILES[a.profile]) return { error: "Invalid profile" };
    accounts.push({
      name,
      profile: a.profile || null,
      risk: text(a.risk, 200).replace(/\n/g, " "),
      snapshot: text(a.snapshot, 300).replace(/\n/g, " "),
      note: text(a.note, MAX_FIELD),
    });
  }
  const images = [];
  for (const i of Array.isArray(payload.images) ? payload.images : []) {
    if (images.length >= MAX_IMAGES) return { error: "Too many images" };
    const caption = typeof i?.caption === "string" ? i.caption.trim().slice(0, 300) : "";
    if (typeof i?.blockId === "string" && /^[0-9a-f-]{32,36}$/i.test(i.blockId)) images.push({ blockId: i.blockId, caption });
    else if (typeof i?.uploadId === "string" && /^[0-9a-f-]{32,36}$/i.test(i.uploadId)) images.push({ uploadId: i.uploadId, caption });
    else return { error: "Invalid image" };
  }
  if (!Object.keys(fields).length && !accounts.some((a) => a.profile || a.risk || a.note) && !images.length) return { error: "Nothing to save" };
  return { week, fields, accounts, images };
}

async function save(env, { week, fields, accounts, images }) {
  const textBlocks = toTextBlocks(fields, accounts);
  const fresh = images.filter((i) => i.uploadId).map(imageBlock);
  let page = await findPage(env, week);

  if (!page) {
    page = await notion(env, "/pages", "POST", {
      parent: { database_id: env.WEEKREVIEW_DATABASE_ID },
      properties: {
        Questions: { title: [{ type: "text", text: { content: pageTitle(week) } }] },
        "Review Date": { date: { start: addDays(week, 4) } },
      },
      children: [...textBlocks, ...fresh].slice(0, 100),
    });
    return page;
  }

  const { outlook } = splitSections(await listChildren(env, page.id));
  const marker = outlook[0]?.type === "heading_2" ? outlook[0] : null;
  const wanted = new Map(images.filter((i) => i.blockId).map((i) => [i.blockId, i]));
  const kept = outlook.filter((b) => b.type === "image" && wanted.has(b.id));
  const keptIds = new Set(kept.map((b) => b.id));
  await deleteBlocks(env, outlook.filter((b) => b !== marker && !keptIds.has(b.id)));

  for (const block of kept) {
    const caption = wanted.get(block.id).caption;
    if (plain(block.image.caption) !== caption) {
      await notion(env, `/blocks/${block.id}`, "PATCH", { image: { caption: caption ? chunks(caption) : [] } });
    }
  }

  if (!marker) {
    // No section on the page yet: it goes to the end, together with the new screenshots.
    await notion(env, `/blocks/${page.id}/children`, "PATCH", { children: [...textBlocks, ...fresh].slice(0, 100) });
    return page;
  }

  // Text goes right under the heading, above the screenshots that stayed.
  if (textBlocks.length > 1) {
    await notion(env, `/blocks/${page.id}/children`, "PATCH", { children: textBlocks.slice(1), after: marker.id });
  }
  if (fresh.length) {
    const last = splitSections(await listChildren(env, page.id)).outlook.at(-1);
    await notion(env, `/blocks/${page.id}/children`, "PATCH", { children: fresh, after: last.id });
  }
  return page;
}

async function uploadImage(request, env, week) {
  const type = (request.headers.get("Content-Type") || "").split(";")[0].trim();
  if (!IMAGE_TYPES[type]) return json({ success: false, message: "Unsupported image type" }, 415);
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) return json({ success: false, message: "Empty image" }, 400);
  if (bytes.byteLength > MAX_IMAGE) return json({ success: false, message: "Image too large" }, 413);
  const filename = `chart-${week}-${Date.now()}.${IMAGE_TYPES[type]}`;
  const created = await notion(env, "/file_uploads", "POST", { filename, content_type: type });
  const form = new FormData();
  form.append("file", new Blob([bytes], { type }), filename);
  await notionSend(env, `/file_uploads/${created.id}/send`, form);
  return json({ success: true, uploadId: created.id });
}

export async function handleWeekOutlook(request, env, path) {
  const origin = request.headers.get("Origin");
  if (!ALLOWED_ORIGINS.includes(origin)) return json({ success: false, message: "Forbidden" }, 403);
  if (!env.WEEKREVIEW_DATABASE_ID || !env.NOTION_API_KEY) return json({ success: false, message: "Not configured" }, 503);

  const url = new URL(request.url);
  try {
    if (path === "/week-outlook/image") {
      if (request.method !== "POST") return json({ success: false, message: "Method not allowed" }, 405);
      const week = url.searchParams.get("week");
      if (!validWeek(week)) return json({ success: false, message: "Invalid week" }, 400);
      return await uploadImage(request, env, week);
    }

    if (request.method === "GET") {
      const week = url.searchParams.get("week");
      if (!validWeek(week)) return json({ success: false, message: "Invalid week" }, 400);
      const page = await findPage(env, week);
      const outlook = page ? parseOutlook(splitSections(await listChildren(env, page.id)).outlook) : { fields: {}, accounts: [], images: [] };
      return json({ success: true, week, found: !!page, url: page?.url || null, ...outlook });
    }

    if (request.method !== "POST") return json({ success: false, message: "Method not allowed" }, 405);
    const raw = await request.text();
    if (raw.length > MAX_BODY) return json({ success: false, message: "Too large" }, 413);
    let payload;
    try { payload = JSON.parse(raw); } catch { return json({ success: false, message: "Invalid JSON" }, 400); }
    const checked = validate(payload);
    if (checked.error) return json({ success: false, message: checked.error }, 400);
    const page = await save(env, checked);
    return json({ success: true, week: checked.week, found: true, url: page.url });
  } catch (err) {
    console.error("week-outlook", err.status, err.code, err.message);
    const failure = notionAccessError(err);
    return json(failure.body, failure.status);
  }
}
