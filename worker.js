const GRAPH_API_VERSION = "v27.0";

const PAHINGAHAN_PROPERTIES = {
  cabin1: {
    key: "cabin1", name: "Cabin 1 — Exclusive Cabin", rate: 2500, baseGuests: 2, maxGuests: 4, extraGuestRate: 350,
    priceLabel: "₱2,500 for 2 guests / 1 night",
    location: "Sitio Mayagay 2, Brgy. Cuyambay, Tanay, Rizal",
    amenities: ["mountain view", "seasonal sea of clouds", "front veranda", "solar-powered cabin", "private CR", "full kitchen with cookware and utensils", "30L cooler", "griller and samgyupsal pan", "mobile data", "charging outlets", "electric fan"],
    notes: ["Children aged 3 and below are free", "Parking is about a 10-minute walk from the cabin", "Bonfire setup: ₱300", "No corkage fee; guests may bring their own food and drinks", "Guests should bring charcoal, food and beverages, toiletries, and towels"]
  },
  cabin2: {
    key: "cabin2", name: "Cabin 2 — Cabin Gold", rate: 3899, baseGuests: 2, maxGuests: 10, extraGuestRate: 350,
    priceLabel: "₱3,899 for 2 guests",
    location: null,
    amenities: ["private mini pool", "seasonal sea of clouds", "private kitchen with cookware", "griller and samgyupsal pan", "free Wi-Fi", "Smart TV with Netflix", "Bluetooth speaker with microphone", "free tent pitching", "front and back veranda", "private CR", "solar-powered cabin"],
    notes: ["Check-in: 3:00 PM", "Check-out: 1:00 PM", "Cooking use: ₱100", "Bonfire setup: ₱250", "Guests may bring their own food and drinks"]
  },
  property1: {
    key: "property1", name: "Property 1 — Blue Lagoon + Bohol Views", rate15: 9599, rate20: 10599, maxGuests: 20,
    priceLabel: "₱9,599 for up to 15 guests or ₱10,599 for up to 20 guests",
    location: null,
    amenities: ["private dipping pool", "nature and Bohol-inspired views", "comfortable bedrooms", "air-conditioned rooms", "private bathroom with shower", "kitchen and cooking essentials", "refrigerator", "TV and entertainment area", "Wi-Fi", "dining area", "outdoor grilling / BBQ area", "spacious outdoor relaxation area", "basic toiletries and bath essentials", "free breakfast", "special setup and complimentary freebies"],
    notes: ["Pet-friendly accommodation is advertised; confirm pet arrangements with the owner before booking"]
  }
};

function getPropertyPublicInfo(propertyKey) {
  const p = PAHINGAHAN_PROPERTIES[propertyKey];
  if (!p) return null;
  return {
    key: p.key, name: p.name, priceLabel: p.priceLabel, maxGuests: p.maxGuests,
    location: p.location, amenities: p.amenities, notes: p.notes,
    bookingPolicy: "50% downpayment or full payment accepted. Owner personally provides payment details, verifies payment, and gives final booking confirmation."
  };
}

const HANDOFF =
  "Para po sa payment or downpayment, please wait lang po muna sandali. Ako po ang magbibigay sa inyo ng payment details kung saan ninyo puwedeng i-send ang downpayment. Thank you po! 😊";

export default {
  async scheduled(controller, env, ctx) {
    // Dedicated 5:00 AM Philippine-time cron runs Mia's public prospect research only.
    // The existing 9:00 AM cron continues the manager and daily marketing routines.
    if (controller.cron === "0 21 * * *") {
      ctx.waitUntil(runMiaProspectSearch(env));
      return;
    }
    ctx.waitUntil(Promise.all([
      runManagerRoutine(env),
      runDailyMarketingRoutine(env)
    ]));
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/office")) {
      return handleOfficeApi(request, env);
    }

    if (request.method === "GET") {
      const mode = url.searchParams.get("hub.mode");
      const token = url.searchParams.get("hub.verify_token");
      const challenge = url.searchParams.get("hub.challenge");

      if (mode === "subscribe" && token && token === env.VERIFY_TOKEN) {
        return new Response(challenge || "", { status: 200 });
      }
      return new Response("Pahingahan Messenger Worker is running.", { status: 200 });
    }

    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    const rawBody = await request.text();
    const signature = request.headers.get("x-hub-signature-256");
    console.log("Messenger webhook POST received:", JSON.stringify({
      bodyBytes: new TextEncoder().encode(rawBody).length,
      signaturePresent: Boolean(signature),
      appSecretConfigured: Boolean(env.APP_SECRET)
    }));
    let valid = false;
    try {
      valid = await verifySignature(rawBody, signature, env.APP_SECRET);
    } catch (error) {
      console.error("Messenger signature verification threw an error:", error && error.message);
      return new Response("Signature verification error", { status: 500 });
    }

    console.log("Messenger webhook signature result:", valid ? "valid" : "invalid");
    if (!valid) return new Response("Invalid signature", { status: 401 });

    let body;
    try {
      body = JSON.parse(rawBody);
    } catch {
      console.error("Messenger webhook received invalid JSON.");
      return new Response("Invalid JSON", { status: 400 });
    }

    const entryCount = Array.isArray(body.entry) ? body.entry.length : 0;
    const messagingCount = Array.isArray(body.entry)
      ? body.entry.reduce((total, entry) => total + (Array.isArray(entry.messaging) ? entry.messaging.length : 0), 0)
      : 0;
    console.log("Messenger webhook payload accepted:", JSON.stringify({
      object: body.object || null,
      entryCount,
      messagingEventCount: messagingCount
    }));

    ctx.waitUntil(processWebhookEvents(body, env));
    return new Response("EVENT_RECEIVED", { status: 200 });
  }
};

async function runManagerRoutine(env) {
  if (!env.DB) {
    console.error("Manager routine skipped: D1 binding DB is missing.");
    return;
  }

  try {
    const result = await env.DB.prepare(
      "SELECT status, COUNT(*) AS total FROM tasks GROUP BY status"
    ).all();

    const counts = { pending: 0, in_progress: 0, completed: 0, blocked: 0 };
    for (const row of result.results || []) {
      if (Object.prototype.hasOwnProperty.call(counts, row.status)) {
        counts[row.status] = Number(row.total) || 0;
      }
    }

    const details =
      "Scheduled operations check. Pending: " + counts.pending +
      ", in progress: " + counts.in_progress +
      ", completed: " + counts.completed +
      ", blocked: " + counts.blocked +
      ". This routine monitors task status only; it does not execute tasks.";

    await env.DB.prepare(
      "INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)"
    ).bind("General Manager", "Automatic operations check", details).run();

    console.log(details);
  } catch (error) {
    console.error("Manager routine failed:", error && error.message);
  }
}

async function runDailyMarketingRoutine(env) {
  if (!env.DB || !env.AI || typeof env.AI.run !== "function") {
    console.error("Daily Mia routine skipped: DB or Workers AI binding is missing.");
    return;
  }

  try {
    await ensureMarketingPostsTable(env);
    await ensureMarketingProspectsTables(env);
    const [leadRows, postRows, recentRows, prospectRows, searchUsage] = await Promise.all([
      env.DB.prepare("SELECT status, source, COUNT(*) AS total FROM leads GROUP BY status, source").all(),
      env.DB.prepare("SELECT status, COUNT(*) AS total FROM marketing_posts GROUP BY status").all(),
      env.DB.prepare("SELECT action, COUNT(*) AS total FROM activity_logs WHERE created_at >= datetime('now', '-7 days') GROUP BY action").all(),
      env.DB.prepare("SELECT prospect_type, status, title, url, snippet, discovered_at FROM marketing_prospects ORDER BY discovered_at DESC LIMIT 20").all(),
      env.DB.prepare("SELECT search_date, query_count, credits_used, status FROM marketing_search_runs ORDER BY search_date DESC LIMIT 1").first()
    ]);

    const leadSummary = (leadRows.results || []).map(row => ({
      status: row.status || "unknown",
      source: row.source || "unspecified",
      total: Number(row.total) || 0
    }));
    const postSummary = (postRows.results || []).map(row => ({
      status: row.status || "unknown",
      total: Number(row.total) || 0
    }));
    const activitySummary = (recentRows.results || []).map(row => ({
      action: row.action || "unknown",
      total: Number(row.total) || 0
    }));
    const date = new Intl.DateTimeFormat("en-PH", {
      timeZone: "Asia/Manila", dateStyle: "full"
    }).format(new Date());

    const result = await env.AI.run("@cf/meta/llama-3.1-8b-instruct-fast", {
      messages: [
        {
          role: "system",
          content: "You are Mia, Marketing Manager of Pahingahan Staycation. Create a concise daily organic-growth operations report in natural Filipino/Taglish. Keep two research tracks separate: (A) client and Facebook group research must be exclusively about Tanay, Rizal staycation cabins, private pool villas, and Tanay family getaways; (B) ethical follow-to-follow/page-growth discovery may target relevant public Facebook Pages and creators anywhere in the Philippines or abroad, not only Tanay. Never treat a nationwide page-growth result as a Tanay booking lead. Clearly label each track. Use only the database summaries supplied. Use the supplied prospect-search summary if present, but clearly say results are public-web discoveries and need owner review. Never claim to have contacted anyone, verified private group content, or checked follower counts. If no prospects are supplied, say no public prospects were saved today. Never invent group names, page names, URLs, follower counts, engagement metrics, or campaign results. No scraping, auto-joining, auto-following, mass messaging, fake followers, or spam. Include: (1) what the recorded data says, (2) today's practical group-research actions, (3) today's relevant-page/follow-to-follow actions, (4) one measurable KPI, and (5) a clear note of what requires owner review. Keep it actionable and under 300 words."
        },
        {
          role: "user",
          content: "Daily report date (Philippine time): " + date +
            "\nRecorded lead summary: " + JSON.stringify(leadSummary) +
            "\nMarketing post summary: " + JSON.stringify(postSummary) +
            "\nPublic Facebook prospect results (unverified; owner review required): " + JSON.stringify((prospectRows.results || []).slice(0, 12).map(row => ({ prospect_type: row.prospect_type, status: row.status, title: row.title, url: row.url, snippet: String(row.snippet || "").slice(0, 350) }))) +
            "\nLatest prospect search usage: " + JSON.stringify(searchUsage || null) +
            "\nOffice activity summary for the last 7 days: " + JSON.stringify(activitySummary)
        }
      ]
    });

    function extractText(value, depth) {
      if (typeof value === "string") return value;
      if (!value || typeof value !== "object" || depth > 5) return "";
      if (typeof value.response === "string") return value.response;
      if (typeof value.output_text === "string") return value.output_text;
      if (Array.isArray(value)) {
        for (const item of value) {
          const found = extractText(item, depth + 1);
          if (found) return found;
        }
      } else {
        for (const key of ["result", "output", "content", "message", "text"]) {
          if (value[key] !== undefined) {
            const found = extractText(value[key], depth + 1);
            if (found) return found;
          }
        }
      }
      return "";
    }

    const report = extractText(result, 0).trim();
    if (!report) throw new Error("Workers AI returned no readable daily marketing report.");

    await env.DB.prepare(
      "INSERT INTO agent_memory (agent_name, memory) VALUES (?, ?)"
    ).bind("Marketing Department", "MIA DAILY GROWTH REPORT · " + date + "\\n" + report.slice(0, 3800)).run();

    await env.DB.prepare(
      "INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)"
    ).bind("Marketing Department", "Daily marketing report generated", "Mia generated the daily organic-growth report for " + date + ". This report uses recorded office data and does not represent live Facebook prospect discovery.").run();

    console.log("Mia daily marketing report generated for " + date + ".");
  } catch (error) {
    console.error("Daily Mia routine failed:", error && error.message);
  }
}


async function ensureMarketingProspectsTables(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS marketing_prospects (id INTEGER PRIMARY KEY AUTOINCREMENT, prospect_type TEXT NOT NULL, title TEXT, url TEXT NOT NULL UNIQUE, snippet TEXT, source_query TEXT, status TEXT NOT NULL DEFAULT 'needs_review', discovered_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS marketing_search_runs (search_date TEXT PRIMARY KEY, query_count INTEGER NOT NULL DEFAULT 0, credits_used INTEGER NOT NULL DEFAULT 0, status TEXT, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
}

async function runMiaProspectSearch(env) {
  if (!env.DB) {
    console.log("Mia routine skipped: D1 binding DB is missing.");
    return;
  }
  if (!env.TAVILY_API_KEY) {
    console.log("Mia public prospect research skipped: TAVILY_API_KEY is missing. Daily content drafts will still be generated.");
    try {
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
      await createFollowToFollowPostDraft(env, day);
      await createDailyPropertyPromoDraft(env, day);
    } catch (error) {
      console.error("Mia daily post generation failed without Tavily:", error && error.message);
    }
    return;
  }
  try {
    await ensureMarketingProspectsTables(env);
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const existing = await env.DB.prepare("SELECT query_count FROM marketing_search_runs WHERE search_date = ?").bind(day).first();
    let used = Number(existing && existing.query_count) || 0;
    if (used >= 2) return;
    // Track A: Owner-supplied Facebook Groups already joined by the Page.
    // These 15 unique share links are used as seed references for Tanay/Rizal group research.
    const approvedTanayGroupLinks = [
      { name: "Approved Tanay/Rizal Group 1", url: "https://www.facebook.com/share/g/1CVibQErTd/" },
      { name: "Approved Tanay/Rizal Group 2", url: "https://www.facebook.com/share/g/1JNj8fkrVc/" },
      { name: "Approved Tanay/Rizal Group 3", url: "https://www.facebook.com/share/g/1EzWTLZTBB/" },
      { name: "Approved Tanay/Rizal Group 4", url: "https://www.facebook.com/share/g/1D3m8weVVe/" },
      { name: "Approved Tanay/Rizal Group 5", url: "https://www.facebook.com/share/g/1A4zjL5orB/" },
      { name: "Approved Tanay/Rizal Group 6", url: "https://www.facebook.com/share/g/1EQj1qavwb/" },
      { name: "Approved Tanay/Rizal Group 7", url: "https://www.facebook.com/share/g/18d3xqa9B6/" },
      { name: "Approved Tanay/Rizal Group 8", url: "https://www.facebook.com/share/g/1KQFV4iJfc/" },
      { name: "Approved Tanay/Rizal Group 9", url: "https://www.facebook.com/share/g/1MR31f43JZ/" },
      { name: "Approved Tanay/Rizal Group 10", url: "https://www.facebook.com/share/g/1Fmw4RPyMa/" },
      { name: "Approved Tanay/Rizal Group 11", url: "https://www.facebook.com/share/g/1TCvqyiJiS/" },
      { name: "Approved Tanay/Rizal Group 12", url: "https://www.facebook.com/share/g/1FeuHbKR5b/" },
      { name: "Approved Tanay/Rizal Group 13", url: "https://www.facebook.com/share/g/1JL754DURp/" },
      { name: "Approved Tanay/Rizal Group 14", url: "https://www.facebook.com/share/g/1LygB3tiBy/" },
      { name: "Approved Tanay/Rizal Group 15", url: "https://www.facebook.com/share/g/1AThxNXMj8/" }
    ];
    const tanayPriorityQuery = "site:facebook.com/groups Tanay Rizal staycation cabin private pool villa family getaway " + approvedTanayGroupLinks.map(group => '"' + group.url + '"').join(" ");
    const tanayRotatingQueries = [
      "site:facebook.com/groups Tanay Rizal cabin staycation mountain view sea of clouds",
      "site:facebook.com/groups Tanay Rizal private pool villa family staycation",
      "site:facebook.com/groups Tanay Rizal family outing overnight cabin booking"
    ];
    // Track B: follow-to-follow/page-growth discovery is intentionally location-independent.
    // Search public pages/creators relevant to travel, family outings, camping, and staycations.
    const followToFollowQueries = [
      "site:facebook.com Philippines travel family outing camping staycation public page",
      "site:facebook.com Philippines travel content creator family getaway outdoor adventure page",
      "site:facebook.com Philippines staycation travel lifestyle public Facebook page"
    ];
    const dayNumber = Math.floor(new Date(day + "T00:00:00+08:00").getTime() / 86400000);
    const selected = [
      ...(approvedTanayGroupLinks.length ? [tanayPriorityQuery] : []),
      followToFollowQueries[dayNumber % followToFollowQueries.length]
    ];
    await env.DB.prepare("INSERT INTO marketing_search_runs (search_date, query_count, credits_used, status) VALUES (?, 0, 0, 'running') ON CONFLICT(search_date) DO NOTHING").bind(day).run();
    for (const query of selected) {
      const reservation = await env.DB.prepare("UPDATE marketing_search_runs SET query_count = query_count + 1, status = 'running', updated_at = CURRENT_TIMESTAMP WHERE search_date = ? AND query_count < 2").bind(day).run();
      if (!reservation.meta || reservation.meta.changes !== 1) break;
      try {
        const response = await fetch("https://api.tavily.com/search", {
          method: "POST",
          headers: { "Authorization": "Bearer " + env.TAVILY_API_KEY, "Content-Type": "application/json" },
          body: JSON.stringify({ query, search_depth: "basic", topic: "general", max_results: 5, include_answer: false, include_raw_content: false, include_usage: true })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error("Tavily HTTP " + response.status + ": " + String(data.error || data.detail || "search failed").slice(0, 180));
        const credits = Number(data.usage && data.usage.credits) || 1;
        await env.DB.prepare("UPDATE marketing_search_runs SET credits_used = credits_used + ?, status = 'completed', updated_at = CURRENT_TIMESTAMP WHERE search_date = ?").bind(credits, day).run();
        for (const item of (Array.isArray(data.results) ? data.results : [])) {
          let parsed;
          try { parsed = new URL(item.url); } catch { continue; }
          if (!/(^|\.)facebook\.com$/i.test(parsed.hostname)) continue;
          const url = parsed.origin + parsed.pathname + parsed.search;
          const title = String(item.title || "Facebook result").slice(0, 500);
          const snippet = String(item.content || "").slice(0, 1800);
          const path = parsed.pathname.toLowerCase();
          const combined = (title + " " + snippet).toLowerCase();
          const isFacebookGroup = path.includes("/groups/");
          // Keep ALL group/client research strictly Tanay-related. Non-Tanay results are discarded.
          if (isFacebookGroup && !/\btanay\b/i.test(combined + " " + url)) continue;
          const buyerIntent = /\b(looking for|lf|need|recommend|suggest|where can i|any suggestion|any recommendations|may alam ba|saan may|hanap ko|naghahanap)\b/i.test(combined);
          // A booking lead must be a specific public post, have buyer intent, and mention Tanay.
          const isSpecificPost = /\/groups\/[^/]+\/(posts|permalink)\/[^/]+|\/posts\/[^/]+/i.test(parsed.pathname);
          const tanayRelated = /\btanay\b/i.test(combined + " " + url);
          const type = buyerIntent && isSpecificPost && tanayRelated ? "client" : (isFacebookGroup ? "group" : "page");
          await env.DB.prepare("INSERT INTO marketing_prospects (prospect_type, title, url, snippet, source_query) VALUES (?, ?, ?, ?, ?) ON CONFLICT(url) DO UPDATE SET title = excluded.title, snippet = excluded.snippet, source_query = excluded.source_query, updated_at = CURRENT_TIMESTAMP").bind(type, title, url, snippet, query).run();
          if (type === "client") {
            const saved = await env.DB.prepare("SELECT id FROM marketing_prospects WHERE url = ?").bind(url).first();
            if (saved && saved.id) await createMessagingProspectTask(env, Number(saved.id), true);
          }
        }
      } catch (error) {
        await env.DB.prepare("UPDATE marketing_search_runs SET status = 'partial_or_error', updated_at = CURRENT_TIMESTAMP WHERE search_date = ?").bind(day).run();
        console.error("Mia Tavily search failed:", error && error.message);
      }
    }
    await createFollowToFollowPostDraft(env, day);
    await createDailyPropertyPromoDraft(env, day);
    await env.DB.prepare("INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)").bind("Marketing Department", "Daily public prospect search", "Mia used up to 2 basic public-web searches: Tanay/Rizal group research is seeded by the 15 owner-supplied group links; a separate location-independent search finds relevant follow-to-follow Pages/creators nationwide. Nationwide page-growth results are saved as page-growth prospects, never booking leads. Mia also creates a daily property-specific promotional post for one of the three active Tanay properties, plus the existing follow-to-follow community post; both are saved for owner approval. No automatic following, mass messaging, or paid spend.").run();
  } catch (error) {
    console.error("Mia prospect search routine failed:", error && error.message);
  }
}

async function createMessagingProspectTask(env, prospectId, discoveredAutomatically = false) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS prospect_handoffs (prospect_id INTEGER PRIMARY KEY, task_id INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  const existing = await env.DB.prepare("SELECT task_id FROM prospect_handoffs WHERE prospect_id = ?").bind(prospectId).first();
  if (existing) return { created: false, task_id: existing.task_id || null, assigned_agent: "Messaging Team" };

  const details = await env.DB.prepare("SELECT prospect_type, title, url, snippet FROM marketing_prospects WHERE id = ?").bind(prospectId).first();
  if (!details || details.prospect_type !== "client") return null;

  const taskTitle = "Prepare public approach for Tanay staycation prospect: " + String(details.title || ("Prospect #" + prospectId)).slice(0, 100);
  const openingSpiel = "Hello po! 😊 If naghahanap pa po kayo ng staycation around Tanay, baka po swak sa inyo ang Pahingahan Staycation. May cozy cabin at private-pool options po kami, depende sa budget at number of guests. Message lang po kayo sa Pahingahan Staycation Page para ma-assist namin kayo at mahanapan ng option na bagay sa preferred date at budget ninyo. Happy to help po! ❤️";
  const taskDescription = [
    discoveredAutomatically
      ? "Mia automatically found a specific public post with buyer-intent wording about Tanay. Treat this as an unverified lead; check that the post is still current and read the destination's rules."
      : "Owner-reviewed public prospect marked relevant by the owner.",
    "AUTOMATIC DRAFT: Prepare a personalized, respectful Taglish public comment. Generating this draft does not require owner approval.",
    "Suggested public comment (personalize only with details clearly stated in the public post): " + openingSpiel,
    "Posting rule: publish automatically only if the destination is a public Page/post and the official Meta API explicitly supports commenting on that exact destination with the connected Page permissions. Do not use unofficial endpoints, browser automation, or workarounds. If the API does not support that destination (including Facebook Groups), save this ready-to-copy draft and mark the lead as needing manual posting instead.",
    "Do not send unsolicited Messenger DMs. Invite the prospect to message the Pahingahan Staycation Page; reply automatically only after the person initiates an eligible Page conversation.",
    "Do not assume the post author is the account owner or that the post is still current. Do not expose or repeat personal contact details from the post.",
    "Ask for preferred date and number of guests; do not promise rates, availability, amenities, or a specific property until verified.",
    "Prospect type: " + String(details.prospect_type || "unknown"),
    "Title: " + String(details.title || ""),
    "Public URL: " + String(details.url || ""),
    "Search snippet: " + String(details.snippet || "").slice(0, 1200)
  ].join("\\n");

  const task = await env.DB.prepare("INSERT INTO tasks (title, description, assigned_agent, status, priority) VALUES (?, ?, 'Messaging Team', 'pending', 'normal')").bind(taskTitle, taskDescription).run();
  const taskId = task.meta && task.meta.last_row_id;
  await env.DB.prepare("INSERT INTO prospect_handoffs (prospect_id, task_id) VALUES (?, ?)").bind(prospectId, taskId || null).run();
  await env.DB.prepare("INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)").bind(
    "Marketing Department",
    "Prospect handed to Messaging Team",
    "Mia found prospect #" + prospectId + " -> Messaging Team task #" + (taskId || "pending") + ". Opening spiel prepared; owner approval required before outreach."
  ).run();
  return { created: true, task_id: taskId || null, assigned_agent: "Messaging Team" };
}

async function verifySignature(rawBody, signatureHeader, appSecret) {
  if (!signatureHeader || !appSecret) return false;
  const supplied = signatureHeader.replace(/^sha256=/, "").toLowerCase();
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(appSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(rawBody)
  );
  const expected = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return constantTimeEqual(supplied, expected);
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

async function ensureMessengerTables(env) {
  if (!env.DB) return;
  const statements = [
    "CREATE TABLE IF NOT EXISTS messenger_preferences (sender_id TEXT PRIMARY KEY, language TEXT NOT NULL DEFAULT 'filipino', updated_at TEXT DEFAULT CURRENT_TIMESTAMP)",
    "CREATE TABLE IF NOT EXISTS messenger_property_preferences (sender_id TEXT PRIMARY KEY, property_key TEXT NOT NULL, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)",
    "CREATE TABLE IF NOT EXISTS booking_inquiries (id INTEGER PRIMARY KEY AUTOINCREMENT, sender_id TEXT NOT NULL, requested_date TEXT NOT NULL, client_name TEXT, guests INTEGER, property_key TEXT, status TEXT NOT NULL DEFAULT 'awaiting_details', created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)",
    "CREATE TABLE IF NOT EXISTS messenger_handoffs (sender_id TEXT PRIMARY KEY, task_id INTEGER NOT NULL, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)"
  ];
  if (typeof env.DB.batch === "function") {
    await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)));
  } else {
    for (const sql of statements) await env.DB.prepare(sql).run();
  }
  try {
    await env.DB.prepare("ALTER TABLE booking_inquiries ADD COLUMN property_key TEXT").run();
  } catch (error) {
    if (!/duplicate column name/i.test(String(error && error.message || error))) throw error;
  }
}

async function processWebhookEvents(body, env) {
  if (body.object !== "page" || !Array.isArray(body.entry)) {
    console.warn("Messenger webhook ignored: unexpected object or missing entries.", JSON.stringify({
      object: body && body.object || null,
      hasEntryArray: Boolean(body && Array.isArray(body.entry))
    }));
    return;
  }
  const events = [];
  for (const entry of body.entry) {
    for (const event of entry.messaging || []) {
      if (!event || !event.sender || !event.sender.id || (event.message && event.message.is_echo)) continue;
      if (!event.message && !event.postback) continue;
      events.push(event);
    }
  }
  console.log("Messenger event processing started:", JSON.stringify({ entryCount: body.entry.length, customerEventCount: events.length }));
  if (!events.length) return;
  if (env.DB) {
    try { await ensureMessengerTables(env); }
    catch (error) { console.error("Messenger table initialization failed:", error && error.message); }
  }
  let processedCount = 0;
  let failedCount = 0;
  for (const event of events) {
    const senderId = event.sender.id;
    try {
      const incoming = event.message && event.message.text;
      const postbackText = event.postback && (event.postback.title || event.postback.payload);
      console.log("Messenger inbound event accepted:", JSON.stringify({
        hasText: Boolean(incoming && incoming.trim()),
        hasPostback: Boolean(event.postback),
        hasAttachments: Boolean(event.message && event.message.attachments && event.message.attachments.length)
      }));
      const messageText = incoming && incoming.trim() ? incoming.trim() : (postbackText || "");
      const reply = messageText
        ? await buildMessengerReply(messageText, env, senderId)
        : "Salamat po sa pag-message! Maaari po bang i-type ang inyong tanong para matulungan namin kayo?";
      await sendMessengerReply(senderId, reply, env);
      processedCount++;
      console.log("Messenger reply sent successfully.");
      if (env.DB) {
        try {
          await createMessengerTeamHandoff(env, senderId, messageText, reply);
        } catch (handoffError) {
          console.error("Messenger Team handoff failed without interrupting the customer reply:", String(handoffError && handoffError.message || handoffError).slice(0, 400));
        }
      }
    } catch (error) {
      failedCount++;
      const detail = String(error && error.message || error || "Unknown error");
      console.error("Messenger event error:", detail.slice(0, 500));
      if (env.DB) {
        try {
          const failedIncoming = event.message && event.message.text;
          const failedPostback = event.postback && (event.postback.title || event.postback.payload);
          const failedMessageText = failedIncoming && failedIncoming.trim() ? failedIncoming.trim() : (failedPostback || "");
          await createMessengerTeamHandoff(env, senderId, failedMessageText, "AI reply was not confirmed as sent. Error: " + detail.slice(0, 300));
        } catch (handoffError) {
          console.error("Messenger Team fallback handoff failed:", String(handoffError && handoffError.message || handoffError).slice(0, 400));
        }
      }
      if (/too many subrequests/i.test(detail)) {
        console.error("Messenger fallback skipped because the Worker subrequest quota was exhausted.");
        continue;
      }
      try {
        await sendMessengerReply(senderId, "Pasensya na po, may temporary issue sa pag-check ng message ninyo. Pakisubukan po ulit mamaya. 😊", env);
        console.log("Messenger fallback reply sent successfully.");
      } catch (sendError) {
        console.error("Messenger fallback reply failed:", sendError && sendError.message);
      }
    }
  }
  console.log("Messenger event processing finished:", JSON.stringify({ processedCount, failedCount }));
}
async function createMessengerTeamHandoff(env, senderId, messageText, aiReply) {
  if (!env.DB || !senderId) return { created: false, reason: "database unavailable" };
  const existing = await env.DB.prepare(
    "SELECT mh.task_id, t.status FROM messenger_handoffs mh LEFT JOIN tasks t ON t.id = mh.task_id WHERE mh.sender_id = ? LIMIT 1"
  ).bind(senderId).first();

  const customerMessage = String(messageText || "[Customer sent an attachment or postback without text]").slice(0, 1200);
  const handoffNote = [
    "",
    "",
    "NEW CUSTOMER MESSAGE (" + new Date().toISOString() + "):",
    customerMessage,
    "AI reply sent/attempted: " + String(aiReply || "").slice(0, 700),
    "Action: Review the conversation, answer follow-up questions, collect preferred property/date/guest count as needed, and coordinate with Booking & Scheduling. Never promise availability or confirm a reservation without owner verification. Owner personally provides payment details, verifies payment, and gives final confirmation."
  ].join("\n");

  if (existing && existing.task_id && existing.status && !["completed", "blocked"].includes(existing.status)) {
    await env.DB.prepare(
      "UPDATE tasks SET description = substr(description || ?, 1, 6000), updated_at = CURRENT_TIMESTAMP WHERE id = ?"
    ).bind(handoffNote, existing.task_id).run();
    await env.DB.prepare(
      "UPDATE messenger_handoffs SET updated_at = CURRENT_TIMESTAMP WHERE sender_id = ?"
    ).bind(senderId).run();
    return { created: false, updated: true, task_id: existing.task_id };
  }

  const title = "New Facebook Page inquiry — customer " + String(senderId).slice(-8);
  const description = [
    "AUTOMATIC MESSENGER HANDOFF",
    "A customer initiated a conversation with the Pahingahan Staycation Facebook Page.",
    "Internal Messenger sender ID: " + String(senderId),
    "Latest customer message: " + customerMessage,
    "AI reply sent/attempted: " + String(aiReply || "").slice(0, 700),
    "Messaging Team: Review and continue the conversation. Ask for preferred property, date, and number of guests when relevant. Do not claim availability or confirm a booking without owner verification. Owner personally provides payment details, verifies payment, and gives final confirmation."
  ].join("\n");

  const task = await env.DB.prepare(
    "INSERT INTO tasks (title, description, assigned_agent, status, priority) VALUES (?, ?, 'Messaging Team', 'pending', 'high')"
  ).bind(title, description).run();
  const taskId = task.meta && task.meta.last_row_id;
  if (!taskId) throw new Error("Messaging Team task was not assigned an ID.");
  await env.DB.prepare(
    "INSERT INTO messenger_handoffs (sender_id, task_id, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(sender_id) DO UPDATE SET task_id = excluded.task_id, updated_at = CURRENT_TIMESTAMP"
  ).bind(senderId, taskId).run();
  await env.DB.prepare(
    "INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)"
  ).bind("Messaging Team", "Messenger inquiry handed off", "New Page conversation assigned to Messaging Team task #" + taskId + ".").run();
  return { created: true, task_id: taskId, assigned_agent: "Messaging Team" };
}

function extractRequestedDate(message) {
  const text = String(message || "").toLowerCase();
  let match = text.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
  if (match) return makeDateString(Number(match[1]), Number(match[2]), Number(match[3]));
  match = text.match(/\b(\d{1,2})[\/.-](\d{1,2})[\/.-](20\d{2})\b/);
  if (match) return makeDateString(Number(match[3]), Number(match[2]), Number(match[1]));

  const months = {
    january:1, jan:1, february:2, feb:2, march:3, mar:3, april:4, apr:4,
    may:5, june:6, jun:6, july:7, jul:7, august:8, aug:8, september:9,
    sep:9, sept:9, october:10, oct:10, november:11, nov:11, december:12, dec:12
  };
  match = text.match(/\b(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?\b/);
  if (match) {
    const now = new Date();
    let year = match[3] ? Number(match[3]) : now.getFullYear();
    const month = months[match[1]];
    const day = Number(match[2]);
    let result = makeDateString(year, month, day);
    if (!match[3] && result && result < manilaToday()) result = makeDateString(year + 1, month, day);
    return result;
  }
  return null;
}

function makeDateString(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return String(year).padStart(4, "0") + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
}

function manilaToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

async function ensureBookingInquiriesTable(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS booking_inquiries (id INTEGER PRIMARY KEY AUTOINCREMENT, sender_id TEXT NOT NULL, requested_date TEXT NOT NULL, client_name TEXT, guests INTEGER, status TEXT NOT NULL DEFAULT 'awaiting_details', created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
}

async function getActiveBookingInquiry(env, senderId) {
  try {
    return await env.DB.prepare("SELECT * FROM booking_inquiries WHERE sender_id = ? AND status IN ('awaiting_details','awaiting_owner_payment') ORDER BY id DESC LIMIT 1").bind(senderId).first();
  } catch (error) {
    console.error("Active booking inquiry lookup failed:", error && error.message);
    return null;
  }
}

function parseBookingDetails(message) {
  const text = String(message || '').trim();
  let name = null;
  let guests = null;
  let match = text.match(/(?:pangalan|name)\s*[:=-]\s*([^;\n,]+)/i);
  if (match) name = match[1].trim().slice(0, 100);

  if (!name) {
    match = text.match(/(?:ako po si|ako si|this is|i am|i'm)\s+([a-z][a-z .'-]{1,80})/i);
    if (match) name = match[1].trim().replace(/[.!?]+$/, '').slice(0, 100);
  }

  const guestMatch = text.match(/(?:guests?|pax|katao|persons?|people|kami)\s*[:=-]?\s*\d{1,2}|\d{1,2}\s*(?:guests?|pax|katao|persons?|people|kami|adults?)/i);
  if (guestMatch) {
    const countMatch = guestMatch[0].match(/\d{1,2}/);
    const count = countMatch ? Number(countMatch[0]) : 0;
    if (count >= 1 && count <= 50) guests = count;

    if (!name) {
      const candidate = text.slice(0, guestMatch.index).replace(/[;,\s:-]+$/, '').trim();
      if (/[a-z]/i.test(candidate)) name = candidate.replace(/[.!?]+$/, '').slice(0, 100);
    }
  }

  return { name, guests };
}

async function saveBookingInquiryDetails(env, inquiry, details) {
  const name = details.name || inquiry.client_name || null;
  const guests = details.guests || inquiry.guests || null;
  const status = name && guests ? 'awaiting_owner_payment' : 'awaiting_details';
  await env.DB.prepare('UPDATE booking_inquiries SET client_name = ?, guests = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(name, guests, status, inquiry.id).run();
  if (status === 'awaiting_owner_payment') {
    await env.DB.prepare('INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)').bind('Booking & Scheduling', 'Booking inquiry ready for owner', 'Inquiry #' + inquiry.id + ' — ' + name + ', ' + guests + ' guest(s), ' + inquiry.requested_date).run();
  }
  return { name, guests, status };
}

function requestedCalendarMonth(message) {
  const text = String(message || '').toLowerCase();
  const months = { january:1, jan:1, february:2, feb:2, march:3, mar:3, april:4, apr:4, may:5, june:6, jun:6, july:7, jul:7, august:8, aug:8, september:9, sept:9, sep:9, october:10, oct:10, november:11, nov:11, december:12, dec:12 };
  const match = text.match(/\b(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\s+(20\d{2})\b/i);
  if (match) return { year: Number(match[2]), month: months[match[1]] };
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-US', { timeZone:'Asia/Manila', year:'numeric', month:'numeric' }).formatToParts(now);
  return { year:Number(parts.find(p => p.type === 'year').value), month:Number(parts.find(p => p.type === 'month').value) };
}

function requestedAvailabilityMonth(message) {
  const text = String(message || "").toLowerCase();
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-US", { timeZone:"Asia/Manila", year:"numeric", month:"numeric" }).formatToParts(now);
  let year = Number(parts.find(p => p.type === "year").value);
  let month = Number(parts.find(p => p.type === "month").value);
  const monthNames = { january:1, jan:1, february:2, feb:2, march:3, mar:3, april:4, apr:4, may:5, june:6, jun:6, july:7, jul:7, august:8, aug:8, september:9, sept:9, sep:9, october:10, oct:10, november:11, nov:11, december:12, dec:12 };
  const named = text.match(/\b(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)(?:\s+(20\d{2}))?\b/i);
  if (named) {
    month = monthNames[named[1]];
    if (named[2]) year = Number(named[2]);
    else if (month < Number(parts.find(p => p.type === "month").value)) year += 1;
  } else if (/\b(next month|next month|susunod na buwan|sa susunod na buwan|next na buwan)\b/i.test(text)) {
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  } else if (!/\b(this month|ngayong buwan|ngayong month|buwan na ito|month na ito|this month's)\b/i.test(text)) {
    // General availability questions default to the current Manila month.
  }
  return { year, month };
}

function asksMonthlyAvailability(message) {
  const text = String(message || "").toLowerCase();
  const asksAvailability = /\b(available|availability|bakante|bakanteng|may slot|open|vacant|free)\b/.test(text);
  const asksMonth = /\b(this month|ngayong buwan|ngayong month|buwan na ito|month na ito|next month|susunod na buwan|sa susunod na buwan|next na buwan|january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\b/.test(text);
  const asksDates = /\b(date|dates|araw|schedule|slots|slot)\b/.test(text) || /may available/.test(text);
  const generalDateQuestion = /\b(ano|anong|which|what)\b/.test(text) && asksAvailability && asksDates;
  return asksAvailability && asksDates && (asksMonth || generalDateQuestion) && !/\b(calendar|picture|photo|image|screenshot)\b/.test(text);
}

async function checkMonthAvailability(env, monthInfo) {
  const { year, month } = monthInfo;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const today = manilaToday();
  const available = [];
  const unavailable = [];
  const errors = [];
  for (let day = 1; day <= daysInMonth; day++) {
    const date = makeDateString(year, month, day);
    if (date < today) continue;
    try {
      const result = await callGoogleCalendar(env, { action:"availability", date });
      if (!result || result.success !== true || typeof result.available !== "boolean") {
        errors.push(date);
        console.error("Monthly availability response invalid:", date, JSON.stringify(result || {}).slice(0, 900));
      } else if (result.available) {
        available.push(day);
      } else {
        unavailable.push(day);
      }
    } catch (error) {
      errors.push(date);
      console.error("Monthly availability check failed:", date, error && error.message);
    }
  }
  if (errors.length) throw new Error("Could not verify all requested month dates: " + errors.join(", "));
  return { available, unavailable, checkedFrom: today };
}

async function buildCalendarImageUrl(env, monthInfo) {
  const year = monthInfo.year;
  const month = monthInfo.month;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const available = [];
  const unavailable = [];
  const errors = [];
  const today = manilaToday();

  const datesToCheck = [];
  for (let day = 1; day <= daysInMonth; day++) {
    const date = makeDateString(year, month, day);
    if (date >= today) datesToCheck.push({ day, date });
  }
  for (let offset = 0; offset < datesToCheck.length; offset += 5) {
    const batch = datesToCheck.slice(offset, offset + 5);
    const results = await Promise.all(batch.map(async item => {
      try {
        const result = await callGoogleCalendar(env, { action:'availability', date:item.date });
        return { item, result };
      } catch (error) {
        console.error('Calendar image date check failed:', item.date, error && error.message);
        return { item, error:true };
      }
    }));
    for (const entry of results) {
      const { day, date } = entry.item;
      const x = (firstWeekday + day - 1) % 7;
      const y = Math.floor((firstWeekday + day - 1) / 7);
      if (entry.error || !entry.result || entry.result.success !== true || typeof entry.result.available !== 'boolean') {
        errors.push(date);
        console.error('Calendar image availability response invalid:', date, JSON.stringify(entry.result || { requestError:true }).slice(0, 1200));
        continue;
      }
      const point = { x, y, day, v:day };
      (entry.result.available ? available : unavailable).push(point);
    }
  }

  if (errors.length) throw new Error('Could not verify dates: ' + errors.join(', '));
  const monthName = new Intl.DateTimeFormat('en-US', { month:'long', timeZone:'UTC' }).format(new Date(Date.UTC(year, month - 1, 1)));
  const config = {
    type:'matrix',
    data:{
      datasets:[
        { label:'Available', data:available, backgroundColor:'#28a745', borderColor:'#ffffff', borderWidth:3, width:42, height:42 },
        { label:'Booked', data:unavailable, backgroundColor:'#dc3545', borderColor:'#ffffff', borderWidth:3, width:42, height:42 }
      ]
    },
    options:{
      responsive:false,
      plugins:{
        title:{ display:true, text:'PAHINGAHAN STAY CATION — '+monthName.toUpperCase()+' '+year, font:{size:24,weight:'bold'}, color:'#20252b', padding:18 },
        legend:{ display:true, position:'bottom', labels:{font:{size:16}, usePointStyle:true, padding:20} },
        datalabels:{ display:true, color:'#ffffff', font:{size:16,weight:'bold'} }
      },
      scales:{
        x:{ type:'linear', min:-0.5, max:6.5, ticks:{ stepSize:1, callback:(v)=>['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][v], font:{size:14,weight:'bold'} }, grid:{display:false}, offset:true },
        y:{ type:'linear', min:-0.5, max:5.5, reverse:true, ticks:{display:false,stepSize:1}, grid:{display:false}, offset:true }
      }
    }
  };
  return 'https://quickchart.io/chart?width=900&height=720&format=png&backgroundColor=white&c=' + encodeURIComponent(JSON.stringify(config));
}

async function sendMessengerImage(recipientId, imageUrl, env) {
  if (!env.PAGE_ACCESS_TOKEN) throw new Error('Missing PAGE_ACCESS_TOKEN secret');
  const response = await fetch(
    'https://graph.facebook.com/' + GRAPH_API_VERSION + '/me/messages?access_token=' + encodeURIComponent(env.PAGE_ACCESS_TOKEN),
    {
      method:'POST',
      headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify({
        recipient:{ id:recipientId },
        messaging_type:'RESPONSE',
        message:{ attachment:{ type:'image', payload:{ url:imageUrl, is_reusable:true } } }
      })
    }
  );
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error('Messenger image API error:', response.status, JSON.stringify(result));
    throw new Error('Messenger image send failed: ' + response.status);
  }
}

async function getMessengerLanguage(env, senderId) {
  if (!env.DB) return "filipino";
  try {
    const row = await env.DB.prepare("SELECT language FROM messenger_preferences WHERE sender_id = ?").bind(senderId).first();
    return row && row.language === "english" ? "english" : "filipino";
  } catch (error) {
    console.error("Messenger language lookup failed:", error && error.message);
    return "filipino";
  }
}

function requestsEnglish(message) {
  const text = String(message || "").toLowerCase();
  return /\b(i (?:do not|don't|cannot|can't) understand (?:tagalog|filipino)|i (?:do not|don't) speak (?:tagalog|filipino)|english please|please (?:speak|reply|answer) in english|can you (?:speak|reply) english|speak english|reply in english|answer in english)\b/.test(text)
    || /(?:hindi ko maintindihan|di ko maintindihan|hindi ako makaintindi|di ako makaintindi).*(?:tagalog|filipino)/.test(text)
    || /(?:english|ingles).*(?:na lang|please|po|paki)/.test(text);
}

async function translateMessengerReplyToEnglish(message, env) {
  if (!env.AI || typeof env.AI.run !== "function") {
    return "Thank you for your message. Please let us know which Pahingahan property you are interested in and your question. We will share the verified rate, amenities, and booking details for that property.";
  }
  try {
    const result = await env.AI.run("@cf/meta/llama-3.1-8b-instruct-fast", {
      messages: [
        { role:"system", content:"Translate the supplied Pahingahan Staycation customer-service reply into natural, polite English. Preserve every property name, date, price, condition, and meaning exactly. Do not add facts, examples, offers, or details. Output only the translated reply." },
        { role:"user", content:String(message || "").slice(0, 1800) }
      ],
      max_tokens:500,
      temperature:0.1
    });
    const translated = typeof result === "string" ? result : (result && (result.response || result.generated_text || result.text || result.output));
    if (typeof translated === "string" && translated.trim()) return translated.trim().slice(0, 2000);
  } catch (error) {
    console.error("Messenger English translation failed:", error && error.message);
  }
  return "Thank you for your message. We can assist you in English. Please tell us your preferred date or question, and we will be happy to help. 😊";
}

async function buildMessengerReply(message, env, senderId) {
  let language = "filipino";
  try {
    if (requestsEnglish(message)) {
      if (env.DB) {
        await env.DB.prepare("INSERT INTO messenger_preferences (sender_id, language, updated_at) VALUES (?, 'english', CURRENT_TIMESTAMP) ON CONFLICT(sender_id) DO UPDATE SET language = 'english', updated_at = CURRENT_TIMESTAMP").bind(senderId).run();
      }
      language = "english";
    } else {
      language = await getMessengerLanguage(env, senderId);
    }
  } catch (error) {
    console.error("Messenger language preference error:", error && error.message);
  }
  const reply = await buildMessengerReplyCore(message, env, senderId);
  return language === "english" ? await translateMessengerReplyToEnglish(reply, env) : reply;
}

function detectStaycationProperty(message) {
  const s = String(message || "").toLowerCase();
  if (/^\s*1\s*$/.test(s) || /\b(cabin\s*1|cabin one|exclusive cabin)\b/.test(s)) return "cabin1";
  if (/^\s*2\s*$/.test(s) || /\b(cabin\s*2|cabin two|cabin gold)\b/.test(s)) return "cabin2";
  if (/^\s*3\s*$/.test(s) || /\b(property\s*1|blue lagoon|bohol views?)\b/.test(s)) return "property1";
  return null;
}

async function getSelectedStaycationProperty(env, senderId, message) {
  const detected = detectStaycationProperty(message);
  if (!env.DB || !senderId) return detected;
  try {
    if (detected) {
      await env.DB.prepare("INSERT INTO messenger_property_preferences (sender_id, property_key, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(sender_id) DO UPDATE SET property_key = excluded.property_key, updated_at = CURRENT_TIMESTAMP").bind(senderId, detected).run();
      return detected;
    }
    const saved = await env.DB.prepare("SELECT property_key FROM messenger_property_preferences WHERE sender_id = ?").bind(senderId).first();
    return saved && PAHINGAHAN_PROPERTIES[saved.property_key] ? saved.property_key : null;
  } catch (error) {
    console.error("Messenger property preference error:", error && error.message);
    return detected;
  }
}

function propertyChoiceReply() {
  return "Hello po! Welcome to Pahingahan Staycation! 😊 Alin po ang gusto ninyong i-inquire?\n\n1️⃣ Cabin 1 — Exclusive Cabin, ₱2,500 for 2 guests\n2️⃣ Cabin 2 — Cabin Gold, ₱3,899 for 2 guests\n3️⃣ Property 1 — Blue Lagoon + Bohol Views, ₱9,599 for up to 15 guests or ₱10,599 for up to 20 guests\n\nSabihin lang po kung alin ang preferred ninyo para maibigay ko ang tamang details.";
}

function buildPropertyFaqReply(propertyKey, message) {
  const p = PAHINGAHAN_PROPERTIES[propertyKey];
  if (!p) return propertyChoiceReply();
  const s = String(message || "").toLowerCase();
  const asksPrice = hasAny(s, ["magkano", "presyo", "price", "rate", "rates", "hm", "how much", "cost", "budget"]);
  const asksAmenities = hasAny(s, ["amenities", "facilities", "included", "inclusions", "ano ang kasama", "ano po kasama", "anong kasama", "wifi", "wi-fi", "pool", "swimming", "kitchen", "netflix", "aircon", "air-conditioned", "view", "cloud", "sea of clouds", "breakfast", "pet", "furbaby"]);
  const asksLocation = hasAny(s, ["location", "address", "saan", "where", "directions", "parking"]);
  const asksSchedule = hasAny(s, ["check in", "check-in", "checkin", "check out", "check-out", "checkout", "oras pasok", "oras alis", "overnight", "ilang gabi"]);
  const asksExtra = hasAny(s, ["additional", "extra person", "extra guest", "dagdag na tao", "per head", "per person", "excess guest"]);
  const asksBooking = hasAny(s, ["available", "availability", "bakante", "may slot", "open pa", "vacant", "free pa", "booking", "book", "reservation", "mag-reserve", "mag reserve", "pabook", "pa-book"]);
  const asksPayment = hasAny(s, ["payment", "downpayment", "down payment", "deposit", "magbabayad", "bayad", "gcash", "bank", "receipt", "resibo", "full payment"]);
  if (asksPayment) return "For " + p.name + ", 50% downpayment po ang required para mag-request ng reservation. Tumatanggap din po tayo ng full payment. Owner/admin po mismo ang magbibigay ng payment details at magve-verify ng payment. " + HANDOFF;
  if (asksBooking) return "Sure po! 😊 " + p.name + " po ba ang preferred ninyo? Pakibigay ang target check-in date at bilang ng guests. Ipapasuri po muna namin sa owner ang availability ng mismong property. Hindi po ako magbibigay ng availability o booking confirmation hangga't hindi verified.";
  if (asksLocation) return p.location
    ? "Ang " + p.name + " ay located sa " + p.location + ". 😊 Note lang po: humigit-kumulang 10-minute walk ang parking area papunta sa cabin."
    : "Sa Tanay, Rizal po ang " + p.name + ". Para sa exact address, pin location at directions, owner/admin po ang magbibigay ng verified details bago ang booking. 😊";
  if (asksSchedule) {
    if (propertyKey === "cabin2") return "For Cabin 2 — Cabin Gold, check-in po ay 3:00 PM at check-out ay 1:00 PM. 😊";
    if (propertyKey === "cabin1") return "Wala pa pong confirmed check-in at check-out time sa details na available sa akin. Ipa-confirm ko po muna ito sa owner para tama ang maibigay kong schedule. 😊";
    return "Ipa-confirm po muna natin sa owner ang check-in at check-out schedule ng Property 1 para maibigay ang tamang details. 😊";
  }
  if (asksExtra) {
    if (propertyKey === "property1") return "May package po ang Property 1 na ₱9,599 for up to 15 guests o ₱10,599 for up to 20 guests. Wala pa pong confirmed separate rate para sa lampas 20 guests.";
    return "₱" + p.extraGuestRate + " po bawat additional guest para sa " + p.name + ". Maximum capacity po ay " + p.maxGuests + " guests.";
  }
  if (asksPrice) {
    if (propertyKey === "property1") return "Ang Property 1 — Blue Lagoon + Bohol Views ay ₱9,599 for up to 15 guests, o ₱10,599 for up to 20 guests. 😊";
    return "Ang " + p.name + " ay " + p.priceLabel + ". ₱" + p.extraGuestRate + " po bawat additional guest, hanggang " + p.maxGuests + " guests. " + (propertyKey === "cabin1" ? "Free po ang children aged 3 years old and below." : "") + " 😊";
  }
  if (asksAmenities) return "Ito po ang listed amenities ng " + p.name + ":\n• " + p.amenities.join("\n• ") + "\n\n" + p.notes.join("\n") + " 😊";
  if (hasAny(s, ["hi", "hello", "good morning", "good afternoon", "good evening", "magandang umaga", "magandang hapon", "magandang gabi"]) || s.length < 18) {
    return "Hello po! Welcome sa " + p.name + " ng Pahingahan Staycation. 😊 Maaari po kayong magtanong tungkol sa rates, amenities, location, o reservation.";
  }
  return "Thank you po sa interest ninyo sa " + p.name + "! 😊 " + p.priceLabel + ". May 50% downpayment policy po tayo at puwede rin ang full payment. Ano pong details ang gusto ninyong malaman—rates, amenities, location, o booking?";
}

function isLegitimacyConcern(message) {
  const s = String(message || "").toLowerCase();
  return hasAny(s, [
    "scam ba", "scammer", "scam kayo", "is this a scam", "is this legit",
    "legit ba", "legitimate ba", "totoo ba kayo", "totoo ba ito",
    "fake ba", "peke ba", "manloloko", "modus ba", "modus",
    "safe ba magbook", "safe ba mag book", "how can i trust",
    "can i trust", "trustworthy ba", "legit kayo", "proof na legit",
    "proof of legitimacy", "are you real", "real ba kayo"
  ]);
}

function buildLegitimacyReply(selectedProperty) {
  const propertyName = PAHINGAHAN_PROPERTIES[selectedProperty]?.name || "Pahingahan Staycation";
  return "Naiintindihan po namin ang concern ninyo. 😊 Tama lang po na mag-verify muna bago mag-book. Ang inquiry ninyo ay tungkol sa " + propertyName + ". Maaari po kayong humingi ng actual photos/videos at complete booking details. Ipa-confirm muna sa owner/admin ang availability at official payment instructions bago magpadala ng bayad. Owner lamang po ang nagbibigay ng payment details at nagve-verify ng payment. Walang pressure na mag-book agad—welcome po kayong magtanong muna. ❤️";
}

async function buildMessengerReplyCore(message, env, senderId) {
  const selectedProperty = await getSelectedStaycationProperty(env, senderId, message);
  if (isLegitimacyConcern(message)) return buildLegitimacyReply(selectedProperty);
  if (!selectedProperty) return propertyChoiceReply();

  const lowerMessage = String(message || "").toLowerCase();
  const asksCalendarImage = hasAny(lowerMessage, [
    "picture of calendar", "photo of calendar", "calendar picture", "calendar photo",
    "send calendar", "show calendar", "calendar image", "picture ng calendar",
    "photo ng calendar", "screenshot ng calendar", "calendar po", "calendar",
    "available dates", "open dates", "available slots", "bakanteng dates"
  ]);

  // Keep the old month/calendar-image utilities in the Worker, but do not use
  // one legacy shared calendar for a different property and risk false availability.
  if (asksMonthlyAvailability(message) || asksCalendarImage) {
    return "Salamat po! 😊 Naka-note ang inquiry ninyo para sa " +
      PAHINGAHAN_PROPERTIES[selectedProperty].name +
      ". Hindi pa naka-connect ang magkakahiwalay na live calendar para sa bawat Tanay property, kaya owner/admin po muna ang magve-verify ng dates. Ayokong magpakita ng calendar o magsabi ng available dates na maaaring para sa ibang property.";
  }

  if (!env.DB) return "Pasensya na po, may temporary issue sa booking system. Owner/admin po muna ang mag-a-assist sa inyo. 😊";

  const activeInquiry = await getActiveBookingInquiry(env, senderId);
  if (activeInquiry && activeInquiry.status === "awaiting_details") {
    const inquiryProperty = PAHINGAHAN_PROPERTIES[activeInquiry.property_key]
      ? activeInquiry.property_key
      : selectedProperty;
    const saved = await saveBookingInquiryDetails(env, activeInquiry, parseBookingDetails(message));
    if (saved.status === "awaiting_owner_payment") {
      const amount = propertyPriceForGuests(inquiryProperty, saved.guests);
      let rateText = " Ipa-confirm po muna natin sa owner ang tamang package rate para sa guest count ninyo.";
      if (amount) {
        rateText = " Ang package rate para sa " + saved.guests + " guests ay ₱" +
          amount.toLocaleString("en-PH") + "; 50% downpayment ay ₱" +
          (amount / 2).toLocaleString("en-PH") + ". Puwede rin ang full payment.";
      }
      return "Salamat po, " + saved.name + "! 😊 Na-note na ang booking request ninyo para sa " +
        activeInquiry.requested_date + " sa " + PAHINGAHAN_PROPERTIES[inquiryProperty].name +
        " para sa " + saved.guests + " guest(s)." + rateText +
        " Iche-check muna ng owner ang availability. Hindi pa reserved ang slot hangga't hindi verified ang payment at naibigay ang final confirmation. " +
        HANDOFF;
    }
    const missing = [];
    if (!saved.name) missing.push("pangalan");
    if (!saved.guests) missing.push("bilang ng guests");
    return "Salamat po! Pakibigay na lang po ang " + missing.join(" at ") +
      " para maipasa ko ang booking request ninyo. 😊";
  }

  if (activeInquiry && activeInquiry.status === "awaiting_owner_payment") {
    if (hasAny(lowerMessage, ["payment", "downpayment", "down payment", "bayad", "gcash", "bank", "deposit", "full", "ready", "sige", "go"])) return HANDOFF;
    return "Naka-note na po ang booking request ninyo para sa " + activeInquiry.requested_date +
      ". Owner/admin po ang magve-verify ng availability at magbibigay ng payment details kapag ready na. 😊";
  }

  const asksBooking = hasAny(lowerMessage, [
    "available", "availability", "bakante", "may slot", "open pa", "vacant", "free pa",
    "gusto mag book", "want to book", "mag book", "mag-book", "pa-book", "pabook",
    "booking", "reservation", "reserve"
  ]);
  if (asksBooking) {
    const date = extractRequestedDate(message);
    if (!date) {
      return "Sure po! 😊 Anong preferred check-in date ninyo at ilan po kayong guests? Ipa-verify muna natin sa owner ang availability ng " +
        PAHINGAHAN_PROPERTIES[selectedProperty].name + ".";
    }
    await env.DB.prepare(
      "INSERT INTO booking_inquiries (sender_id, requested_date, property_key, status) VALUES (?, ?, ?, 'awaiting_details')"
    ).bind(senderId, date, selectedProperty).run();
    return "Salamat po! 😊 Na-note ko ang preferred date na " + date + " para sa " +
      PAHINGAHAN_PROPERTIES[selectedProperty].name +
      ". Pakibigay po ang inyong pangalan at bilang ng guests. Iche-check muna ng owner ang availability; hindi pa confirmed o reserved ang booking.";
  }

  return buildPropertyFaqReply(selectedProperty, message);
}

function buildFaqReply(message) {
  return propertyChoiceReply();
}

function hasAny(value, words) {
  return words.some((word) => value.includes(word));
}

async function sendMessengerReply(recipientId, message, env) {
  if (!env.PAGE_ACCESS_TOKEN) throw new Error("Missing PAGE_ACCESS_TOKEN secret");

  const response = await fetch(
    "https://graph.facebook.com/" + GRAPH_API_VERSION +
    "/me/messages?access_token=" + encodeURIComponent(env.PAGE_ACCESS_TOKEN),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recipient: { id: recipientId },
        messaging_type: "RESPONSE",
        message: { text: String(message).slice(0, 2000) }
      })
    }
  );

  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error("Messenger API error:", response.status, JSON.stringify(result));
    throw new Error("Messenger Send API failed: " + response.status);
  }
  console.log("Messenger Send API accepted reply:", response.status);
}

async function callGoogleCalendar(env, payload) {
  if (!env.GOOGLE_CALENDAR_URL || !env.GOOGLE_CALENDAR_API_KEY) {
    throw new Error("Google Calendar URL or API key secret is not configured.");
  }
  const response = await fetch(env.GOOGLE_CALENDAR_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...payload,
      api_key: env.GOOGLE_CALENDAR_API_KEY
    })
  });
  const raw = await response.text();
  let result;
  try {
    result = JSON.parse(raw);
  } catch {
    throw new Error("Google Calendar returned a non-JSON response. Check Apps Script deployment and permissions.");
  }
  if (!response.ok) {
    throw new Error("Google Calendar request failed with HTTP " + response.status + ".");
  }
  return result;
}

async function createDailyPropertyPromoDraft(env, day) {
  if (!env.DB || !env.AI || typeof env.AI.run !== "function") return { created: false, reason: "AI binding unavailable" };
  await ensureMarketingPostsTable(env);
  const propertyKeys = ["cabin1", "cabin2", "property1"];
  const dayNumber = Math.floor(new Date(day + "T00:00:00+08:00").getTime() / 86400000);
  const property = PAHINGAHAN_PROPERTIES[propertyKeys[dayNumber % propertyKeys.length]];
  if (!property) return { created: false, reason: "property not found" };
  const brief = "DAILY PROPERTY PROMO | " + day + " | " + property.key;
  const existing = await env.DB.prepare("SELECT id FROM marketing_posts WHERE brief = ? LIMIT 1").bind(brief).first();
  if (existing) return { created: false, post_id: existing.id, reason: "already generated today" };

  const facts = {
    property_name: property.name,
    published_price: property.priceLabel,
    capacity: property.maxGuests ? "Up to " + property.maxGuests + " guests" : null,
    location: property.location || "Tanay, Rizal",
    confirmed_amenities: property.key === "property1"
      ? property.amenities.filter(item => !["free breakfast", "special setup and complimentary freebies"].includes(item))
      : property.amenities,
    notes: property.key === "property1"
      ? property.notes.filter(item => !/pet-friendly/i.test(item))
      : property.notes,
    booking_policy: "50% downpayment to reserve or full payment accepted. Owner personally provides payment details, verifies payment, and gives final confirmation.",
    availability_rule: "Never claim a date is available. Ask guests to message the Page with their preferred date and number of guests so the owner can verify."
  };

  const result = await env.AI.run("@cf/meta/llama-3.1-8b-instruct-fast", {
    messages: [
      {
        role: "system",
        content: "You are Mia, an experienced Filipino social-media marketing manager. Write a natural, polished Taglish Facebook caption that sounds human and conversational, not AI-generated, translated, stiff, poetic, or overly formal. Use clean grammar and everyday Filipino mixed naturally with familiar English. Avoid awkward phrases and repetitive sales lines. Use a truthful hook, short readable paragraphs, exact price and capacity, tasteful emojis, and 3–5 relevant hashtags. CTA: ask guests to SEND A PRIVATE MESSAGE TO THE PAGE with their preferred date and number of guests. Never ask for booking details in public comments. Use only supplied facts for this property; never combine properties or invent amenities, activities, freebies, discounts, availability, schedules, or location. Mention 50% downpayment or full payment accepted and that the owner sends payment details, verifies payment, and gives final confirmation. Never claim availability or confirmed booking. Return only the caption."
      },
      {
        role: "user",
        content: "Create today's property-specific promotional post using only this verified property data:\n" + JSON.stringify(facts)
      }
    ],
    max_tokens: 420,
    temperature: 0.65
  });

  function readGeneratedText(value, depth = 0) {
    if (depth > 6 || value == null) return "";
    if (typeof value === "string") return value.trim();
    if (typeof value === "object") {
      for (const key of ["response", "generated_text", "text", "output", "content", "result"]) {
        if (value[key] !== undefined) {
          const found = readGeneratedText(value[key], depth + 1);
          if (found) return found;
        }
      }
      for (const nested of Object.values(value)) {
        const found = readGeneratedText(nested, depth + 1);
        if (found) return found;
      }
    }
    return "";
  }

  const caption = readGeneratedText(result);
  if (!caption) throw new Error("Mia could not generate the daily property promotional caption.");
  const saved = await env.DB.prepare("INSERT INTO marketing_posts (brief, caption, status) VALUES (?, ?, 'pending_approval')").bind(brief, caption).run();
  const postId = saved.meta && saved.meta.last_row_id || null;
  await env.DB.prepare("INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)").bind(
    "Marketing Department",
    "Daily property promo draft generated",
    "Mia generated a property-specific Page caption for " + property.name + " and saved it to the owner approval queue as post #" + (postId || "pending") + ". No availability or automatic publishing was claimed."
  ).run();
  return { created: true, post_id: postId, property_key: property.key };
}

async function createFollowToFollowPostDraft(env, day) {
  if (!env.DB || !env.AI || typeof env.AI.run !== "function") return { created: false, reason: "AI binding unavailable" };
  await ensureMarketingPostsTable(env);
  const brief = "FOLLOW-TO-FOLLOW COMMUNITY POST | " + day;
  const existing = await env.DB.prepare("SELECT id FROM marketing_posts WHERE brief = ? LIMIT 1").bind(brief).first();
  if (existing) return { created: false, post_id: existing.id, reason: "already generated today" };

  const result = await env.AI.run("@cf/meta/llama-3.1-8b-instruct-fast", {
    messages: [
      {
        role: "system",
        content: "You are Mia, Marketing Manager of Pahingahan Staycation. Write one friendly, natural Taglish Facebook community/networking post inviting travel, staycation, camping, family-outing and lifestyle Pages/creators anywhere in the Philippines or abroad to discover and support each other's content genuinely. It should sound warm and human, not spammy. Mention Pahingahan Staycation naturally, invite people to share their public Page name or connect, and encourage genuine mutual support. Do not demand likes, shares, comments, or guaranteed follow-backs. Do not promise that Pahingahan will follow every account. Do not invent rates, availability, amenities, follower counts, promotions, or property facts. Use 3-5 relevant hashtags. Return only the ready-to-post caption."
      },
      {
        role: "user",
        content: "Create a fresh daily follow-to-follow / page-growth community post for Pahingahan Staycation. Keep it concise, engaging, natural Taglish, and suitable for a public Facebook Page."
      }
    ],
    max_tokens: 350,
    temperature: 0.7
  });

  function readGeneratedText(value, depth = 0) {
    if (depth > 6 || value == null) return "";
    if (typeof value === "string") return value.trim();
    if (typeof value === "object") {
      for (const key of ["response", "generated_text", "text", "output", "content", "result"]) {
        if (value[key] !== undefined) {
          const found = readGeneratedText(value[key], depth + 1);
          if (found) return found;
        }
      }
      for (const nested of Object.values(value)) {
        const found = readGeneratedText(nested, depth + 1);
        if (found) return found;
      }
    }
    return "";
  }

  const caption = readGeneratedText(result);
  if (!caption) throw new Error("Mia could not generate the follow-to-follow caption.");
  const saved = await env.DB.prepare("INSERT INTO marketing_posts (brief, caption, status) VALUES (?, ?, 'pending_approval')").bind(brief, caption).run();
  const postId = saved.meta && saved.meta.last_row_id || null;
  await env.DB.prepare("INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)").bind(
    "Marketing Department",
    "Follow-to-follow post draft generated",
    "Mia generated a nationwide organic page-growth/community networking caption and saved it to the owner approval queue as post #" + (postId || "pending") + ". No automatic publishing, following, or paid advertising was performed."
  ).run();
  return { created: true, post_id: postId };
}

async function ensureMarketingPostsTable(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS marketing_posts (id INTEGER PRIMARY KEY AUTOINCREMENT, brief TEXT NOT NULL, caption TEXT NOT NULL, image_url TEXT, status TEXT NOT NULL DEFAULT 'pending_approval', facebook_post_id TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, published_at TEXT, image_data TEXT, image_mime TEXT)").run();
  const columns = await env.DB.prepare("PRAGMA table_info(marketing_posts)").all();
  const names = new Set((columns.results || []).map(column => column.name));
  if (!names.has("image_data")) await env.DB.prepare("ALTER TABLE marketing_posts ADD COLUMN image_data TEXT").run();
  if (!names.has("image_mime")) await env.DB.prepare("ALTER TABLE marketing_posts ADD COLUMN image_mime TEXT").run();
}

async function handleOfficeApi(request, env) {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Office-Key"
  };

  function json(data, status) {
    return new Response(JSON.stringify(data), {
      status: status || 200,
      headers: { ...cors, "Content-Type": "application/json; charset=utf-8" }
    });
  }

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }

  if (!env.DB) return json({ error: "D1 binding DB is not configured." }, 503);
  if (!env.OFFICE_ADMIN_TOKEN) return json({ error: "OFFICE_ADMIN_TOKEN secret is not configured." }, 503);

  const encodedKey = request.headers.get("X-Office-Key") || "";
  let decodedKey = "";
  try {
    const binary = atob(encodedKey);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    decodedKey = new TextDecoder().decode(bytes);
  } catch {
    decodedKey = "";
  }

  if (decodedKey !== env.OFFICE_ADMIN_TOKEN) {
    return json({ error: "Unauthorized. Check your Office access key." }, 401);
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");

  try {
    if (request.method === "GET" && path === "/api/office/properties") {
      return json({ ok: true, properties: Object.values(PAHINGAHAN_PROPERTIES).map(p => getPropertyPublicInfo(p.key)), booking_policy: "50% downpayment or full payment; owner provides payment details, verifies payment, and confirms bookings." });
    }
    if (request.method === "POST" && path === "/api/office/calendar/availability") {
      const body = await request.json();
      const date = String(body.date || "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(new Date(date + "T00:00:00+08:00").getTime())) {
        return json({ error: "A valid date in YYYY-MM-DD format is required." }, 400);
      }
      const result = await callGoogleCalendar(env, {
        action: "availability",
        date
      });
      if (!result.success) return json({ error: result.error || "Calendar availability check failed." }, 502);
      return json(result);
    }

    if (request.method === "POST" && path === "/api/office/calendar/book") {
      const body = await request.json();
      const date = String(body.date || "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(new Date(date + "T00:00:00+08:00").getTime())) {
        return json({ error: "A valid date in YYYY-MM-DD format is required." }, 400);
      }
      if (body.owner_confirmed_payment !== true) {
        return json({ error: "Owner payment confirmation is required before booking." }, 403);
      }
      const result = await callGoogleCalendar(env, {
        action: "create_booking",
        date,
        client_name: String(body.client_name || "Guest").slice(0, 100),
        guests: String(body.guests || "Not specified").slice(0, 50),
        owner_confirmed_payment: true
      });
      if (!result.success) return json({ error: result.error || "Calendar booking failed." }, 409);
      await env.DB.prepare(
        "INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)"
      ).bind("Booking & Scheduling", "Google Calendar booking created", "Calendar event created for " + date + " — " + String(body.client_name || "Guest").slice(0, 100)).run();
      return json(result, 201);
    }

    if (request.method === "POST" && /^\/api\/office\/bookings\/\d+\/confirm-payment$/.test(path)) {
      const inquiryId = Number(path.split("/")[4]);
      await ensureBookingInquiriesTable(env);
      const inquiry = await env.DB.prepare("SELECT * FROM booking_inquiries WHERE id = ?").bind(inquiryId).first();
      if (!inquiry) return json({ error: "Booking inquiry not found." }, 404);
      if (inquiry.status !== "awaiting_owner_payment") return json({ error: "This inquiry is not ready for owner payment confirmation." }, 409);
      const result = await callGoogleCalendar(env, { action: "create_booking", date: inquiry.requested_date, client_name: inquiry.client_name, guests: String(inquiry.guests), owner_confirmed_payment: true });
      if (!result.success) return json({ error: result.error || "Calendar booking failed." }, 409);
      await env.DB.prepare("UPDATE booking_inquiries SET status = 'booked', updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(inquiryId).run();
      await env.DB.prepare("INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)").bind("Booking & Scheduling", "Owner confirmed payment and booking", "Inquiry #" + inquiryId + " — " + inquiry.client_name + ", " + inquiry.guests + " guest(s), " + inquiry.requested_date).run();
      return json({ ok: true, inquiry_id: inquiryId, status: "booked", calendar: result }, 201);
    }
    if (request.method === "GET" && path === "/api/office/marketing/prospects") {
      await ensureMarketingProspectsTables(env);
      const [prospects, usage] = await Promise.all([
        env.DB.prepare("SELECT * FROM marketing_prospects ORDER BY discovered_at DESC, id DESC LIMIT 100").all(),
        env.DB.prepare("SELECT search_date, query_count, credits_used, status FROM marketing_search_runs ORDER BY search_date DESC LIMIT 1").first()
      ]);
      return json({ ok: true, prospects: prospects.results || [], daily_usage: usage || null, daily_limit: 2 });
    }

    if (request.method === "PATCH" && /^\/api\/office\/marketing\/prospects\/\d+$/.test(path)) {
      await ensureMarketingProspectsTables(env);
      const prospectId = Number(path.split("/").pop());
      const body = await request.json();
      const status = String(body.status || "");
      if (!Number.isInteger(prospectId) || prospectId < 1 || !["needs_review", "relevant", "not_relevant"].includes(status)) {
        return json({ error: "Invalid prospect ID or review status." }, 400);
      }
      const prospect = await env.DB.prepare("SELECT id FROM marketing_prospects WHERE id = ?").bind(prospectId).first();
      if (!prospect) return json({ error: "Prospect not found." }, 404);
      await env.DB.prepare("UPDATE marketing_prospects SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(status, prospectId).run();

      // Owner-approved relevant prospects use the same deduplicated Messaging Team handoff.
      let handoff = null;
      if (status === "relevant") {
        handoff = await createMessagingProspectTask(env, prospectId, false);
      }

      await env.DB.prepare("INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)").bind("Marketing Department", "Prospect reviewed", "Public prospect #" + prospectId + " marked " + status + ".").run();
      return json({ ok: true, prospect_id: prospectId, status, handoff });
    }

    const postImageMatch = path.match(/^\/api\/office\/marketing\/posts\/(\d+)\/image$/);
    if (postImageMatch && request.method === "POST") {
      await ensureMarketingPostsTable(env);
      const postId = Number(postImageMatch[1]);
      const post = await env.DB.prepare("SELECT id, status FROM marketing_posts WHERE id = ?").bind(postId).first();
      if (!post) return json({ error: "Post draft not found." }, 404);
      if (post.status !== "pending_approval") return json({ error: "Only pending drafts can receive a generated graphic." }, 409);
      const body = await request.json();
      const dataUrl = String(body.image_data || "");
      const match = dataUrl.match(/^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/);
      if (!match || match[2].length > 800000) return json({ error: "Generated graphic must be a JPEG or PNG under the allowed size." }, 400);
      try { atob(match[2]); } catch { return json({ error: "Generated graphic data is invalid." }, 400); }
      const mime = match[1] === "png" ? "image/png" : "image/jpeg";
      await env.DB.prepare("UPDATE marketing_posts SET image_data = ?, image_mime = ?, image_url = NULL WHERE id = ?").bind(match[2], mime, postId).run();
      return json({ ok: true, post_id: postId, has_generated_image: true });
    }
    if (postImageMatch && request.method === "GET") {
      await ensureMarketingPostsTable(env);
      const postId = Number(postImageMatch[1]);
      const post = await env.DB.prepare("SELECT image_data, image_mime FROM marketing_posts WHERE id = ?").bind(postId).first();
      if (!post || !post.image_data) return json({ error: "Generated graphic not found." }, 404);
      const binary = atob(post.image_data);
      const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
      return new Response(bytes, { status: 200, headers: { ...cors, "Content-Type": post.image_mime || "image/jpeg", "Cache-Control": "private, max-age=300" } });
    }

    if (request.method === "GET" && path === "/api/office/marketing/posts") {
      await ensureMarketingPostsTable(env);
      const posts = await env.DB.prepare("SELECT id, brief, caption, image_url, status, facebook_post_id, created_at, published_at, CASE WHEN image_data IS NOT NULL THEN 1 ELSE 0 END AS has_generated_image FROM marketing_posts ORDER BY id DESC LIMIT 12").all();
      const enrichedPosts = (posts.results || []).map(post => {
        const propertyKey = resolveMarketingPostProperty(post.brief);
        const facts = propertyKey ? getMarketingPostFacts(propertyKey) : null;
        return {
          ...post,
          graphic_data: facts ? {
            property_name: facts.property_name,
            price: facts.price,
            maximum_capacity: facts.maximum_capacity,
            additional_guest_rate: facts.additional_guest_rate,
            location: facts.location,
            amenities: facts.confirmed_amenities,
            children_policy: facts.children_policy,
            booking_policy: facts.booking_policy
          } : null
        };
      });
      return json({ ok: true, posts: enrichedPosts });
    }


function resolveMarketingPostProperty(brief) {
  const value = String(brief || "").toLowerCase();
  const matches = [];
  if (value.includes("cabin 1") || value.includes("cabin1")) matches.push("cabin1");
  if (value.includes("cabin 2") || value.includes("cabin2") || value.includes("cabin gold")) matches.push("cabin2");
  if (value.includes("property 1") || value.includes("property1") || value.includes("blue lagoon") || value.includes("bohol views")) matches.push("property1");
  return matches.length === 1 ? matches[0] : null;
}
function getMarketingPostFacts(propertyKey) {
  const property = PAHINGAHAN_PROPERTIES[propertyKey];
  if (!property) return null;
  return {
    property_name: property.name,
    price: property.priceLabel,
    maximum_capacity: property.maxGuests,
    base_guest_count: property.baseGuests || null,
    additional_guest_rate: property.extraGuestRate ? "₱" + property.extraGuestRate + " per additional guest" : null,
    location: property.location || "Tanay, Rizal only; exact address not provided",
    confirmed_amenities: property.key === "property1"
      ? property.amenities.filter(item => !["free breakfast", "special setup and complimentary freebies"].includes(item))
      : property.amenities,
    owner_notes: property.key === "property1"
      ? property.notes.filter(item => !/pet-friendly/i.test(item))
      : property.notes,
    children_policy: property.key === "cabin1" ? "Children aged 3 and below are free." : null,
    booking_policy: "50% downpayment to reserve or full payment accepted. Owner personally provides payment details, verifies payment, and gives final booking confirmation."
  };
}
    if (request.method === "POST" && path === "/api/office/marketing/posts/generate") {
      const body = await request.json();
      const brief = String(body.brief || "").trim().slice(0, 1200);
      const imageUrl = String(body.image_url || "").trim().slice(0, 1500);
      if (!brief) return json({ error: "Ilagay muna kung tungkol saan ang post." }, 400);
      const propertyKey = resolveMarketingPostProperty(brief);
      if (!propertyKey) return json({ error: "Pumili ng ISANG property: Cabin 1, Cabin 2, o Property 1 (Blue Lagoon). Gumagawa si Mia ng magkakahiwalay na post; huwag pagsamahin ang cabins." }, 400);
      const propertyFacts = getMarketingPostFacts(propertyKey);
      if (!propertyFacts) return json({ error: "Hindi ma-load ang verified details ng napiling property." }, 500);
      if (imageUrl) {
        try { const parsed = new URL(imageUrl); if (parsed.protocol !== "https:") throw new Error("HTTPS required"); }
        catch { return json({ error: "Image link must be a valid public HTTPS URL." }, 400); }
      }
      if (!env.AI || typeof env.AI.run !== "function") return json({ error: "Workers AI binding AI is not configured." }, 503);
      await ensureMarketingPostsTable(env);
      const aiResult = await env.AI.run("@cf/meta/llama-3.1-8b-instruct-fast", {
        messages: [
          { role: "system", content: "You are Mia, an experienced Filipino social-media marketing manager. Write a ready-to-post Facebook caption in natural, polished Taglish that sounds like a real person wrote it—not AI-generated, translated, stiff, or overly formal. Use clean grammar and everyday Filipino mixed naturally with familiar English. Avoid awkward phrases and repetitive sales lines. Use a truthful hook, short readable paragraphs, exact supplied price and capacity, tasteful emojis, and 3–5 relevant hashtags. For Cabin 1 and Cabin 2, state exactly ₱350 per additional guest; never use ₱500 or any other additional-guest rate. CTA MUST invite guests to SEND A PRIVATE MESSAGE TO THE PAGE with their preferred date and number of guests. Never ask for booking details in public comments. Promote only the selected property and use only its supplied facts. Never invent amenities, views, activities, freebies, discounts, availability, schedules, or location. Mention 50% downpayment or full payment accepted and that the owner sends payment details, verifies payment, and gives final confirmation. Never claim availability or confirmed booking. Return only the caption." },
          { role: "user", content: "Create one promotional post for ONLY the selected property. Owner brief: " + brief + "\n\nVERIFIED FACTS FOR THIS PROPERTY ONLY: " + JSON.stringify(propertyFacts) }
        ],
        max_tokens: 450,
        temperature: 0.55
      });
      function readText(value, depth = 0) {
        if (depth > 6 || value == null) return "";
        if (typeof value === "string") return value.trim();
        if (typeof value === "object") {
          for (const key of ["response", "generated_text", "text", "output", "content", "result"]) {
            if (value[key] !== undefined) { const found = readText(value[key], depth + 1); if (found) return found; }
          }
          for (const nested of Object.values(value)) { const found = readText(nested, depth + 1); if (found) return found; }
        }
        return "";
      }
      let caption = readText(aiResult);
      if (!caption) return json({ error: "Mia did not return a readable caption." }, 502);
      if (propertyKey === "cabin1" || propertyKey === "cabin2") {
        caption = caption.replace(/₱\s*500\b/g, "₱350");
        if (/(?:additional|extra)\s+(?:guests?|persons?)/i.test(caption) && !/₱\s*350\b/i.test(caption)) {
          return json({ error: "Hindi pumasa sa additional-guest price check. Dapat ₱350 lamang bawat additional guest." }, 502);
        }
        if (!/₱\s*350\b/i.test(caption)) caption += "\nAdditional guests: ₱350 each, within the property maximum capacity.";
      }
      const otherNames = Object.entries(PAHINGAHAN_PROPERTIES)
        .filter(([key]) => key !== propertyKey)
        .flatMap(([key, item]) => [item.name, key === "cabin2" ? "Cabin Gold" : key === "property1" ? "Blue Lagoon" : "Cabin 1"])
        .filter(name => name && caption.toLowerCase().includes(name.toLowerCase()));
      const hasPlaceholder = /\[(location|town\/province|address|insert[^\]]*)\]/i.test(caption);
      const wrongCabinOneCapacity = propertyKey === "cabin1" && /\b4\s*[-–to]+\s*6\s*(people|guests|pax)\b/i.test(caption);
      if (otherNames.length || hasPlaceholder || wrongCabinOneCapacity) {
        return json({ error: "Hindi pumasa sa property fact-check ang caption. Walang draft na na-save. Subukan ulit o gawing mas malinaw ang instruction." }, 502);
      }
      const saved = await env.DB.prepare("INSERT INTO marketing_posts (brief, caption, image_url, status) VALUES (?, ?, ?, 'pending_approval')").bind(brief + " | PROPERTY: " + propertyKey, caption.slice(0, 5000), imageUrl || null).run();
      const id = saved.meta && saved.meta.last_row_id;
      await env.DB.prepare("INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)").bind("Marketing Department", "Facebook post draft created", "Draft #" + id + " is waiting for owner approval.").run();
      return json({
        ok: true,
        post: await env.DB.prepare("SELECT id, brief, caption, image_url, status, facebook_post_id, created_at, published_at FROM marketing_posts WHERE id = ?").bind(id).first(),
        graphic_data: {
          property_name: propertyFacts.property_name,
          price: propertyFacts.price,
          maximum_capacity: propertyFacts.maximum_capacity,
          additional_guest_rate: propertyFacts.additional_guest_rate,
          location: propertyFacts.location,
          amenities: propertyFacts.confirmed_amenities,
          children_policy: propertyFacts.children_policy,
          booking_policy: propertyFacts.booking_policy
        }
      }, 201);
    }

    if (request.method === "POST" && /^\/api\/office\/marketing\/posts\/\d+\/reject$/.test(path)) {
      const postId = Number(path.split("/")[5]);
      await ensureMarketingPostsTable(env);
      const post = await env.DB.prepare("SELECT * FROM marketing_posts WHERE id = ?").bind(postId).first();
      if (!post) return json({ error: "Post draft not found." }, 404);
      if (post.status !== "pending_approval") return json({ error: "Only pending drafts can be marked not approved." }, 409);
      await env.DB.prepare("UPDATE marketing_posts SET status = 'not_approved' WHERE id = ?").bind(postId).run();
      await env.DB.prepare("INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)").bind("Marketing Department", "Facebook post not approved", "Owner marked draft #" + postId + " as not approved.").run();
      return json({ ok: true, status: "not_approved", post_id: postId }, 200);
    }

    if (request.method === "POST" && /^\/api\/office\/marketing\/posts\/\d+\/publish$/.test(path)) {
      const postId = Number(path.split("/")[5]);
      await ensureMarketingPostsTable(env);
      const post = await env.DB.prepare("SELECT * FROM marketing_posts WHERE id = ?").bind(postId).first();
      if (!post) return json({ error: "Post draft not found." }, 404);
      if (post.status !== "pending_approval") return json({ error: "Only pending drafts can be approved and published." }, 409);
      if (!env.PAGE_ACCESS_TOKEN) return json({ error: "PAGE_ACCESS_TOKEN secret is missing." }, 503);
      const hasGraphic = Boolean(post.image_data);
      if (!hasGraphic && !post.image_url) {
        return json({
          error: "Hindi muna puwedeng i-publish ang draft dahil walang saved amenities graphic. I-refresh ang Approval Desk at hintaying makumpirma na saved ang graphic bago mag-approve."
        }, 409);
      }
      const graphUrl = "https://graph.facebook.com/" + GRAPH_API_VERSION + "/me/" + (post.image_url || hasGraphic ? "photos" : "feed");
      let response;
      if (hasGraphic && !post.image_url) {
        const binary = atob(post.image_data);
        const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
        const form = new FormData();
        form.set("caption", post.caption);
        form.set("source", new Blob([bytes], { type: post.image_mime || "image/jpeg" }), "pahingahan-amenities.jpg");
        form.set("access_token", env.PAGE_ACCESS_TOKEN);
        response = await fetch(graphUrl, { method: "POST", body: form });
      } else {
        const params = new URLSearchParams();
        params.set(post.image_url ? "caption" : "message", post.caption);
        if (post.image_url) params.set("url", post.image_url);
        params.set("access_token", env.PAGE_ACCESS_TOKEN);
        response = await fetch(graphUrl, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: params.toString() });
      }
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.error) {
        const metaCode = Number(result.error && result.error.code);
        const metaSubcode = Number(result.error && result.error.error_subcode);
        let detail = result.error && result.error.message ? result.error.message : "Meta Graph API publishing failed. Check Page publishing permissions and token.";
        if (metaCode === 190 || metaSubcode === 463 || /session has expired|access token.*expired/i.test(detail)) {
          detail = "The Facebook Page access token has expired. Publishing is blocked until the owner replaces PAGE_ACCESS_TOKEN in Cloudflare Worker Settings > Variables and Secrets with a fresh, non-expired Page access token from Meta. No post was published.";
        }
        await env.DB.prepare("INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)").bind("Marketing Department", "Facebook publish failed", "Draft #" + postId + ": " + detail.slice(0, 300)).run();
        return json({ error: detail, meta_error: result.error || null, token_expired: metaCode === 190 || metaSubcode === 463 }, 502);
      }
      const facebookPostId = String(result.post_id || result.id || "");
      await env.DB.prepare("UPDATE marketing_posts SET status = 'published', facebook_post_id = ?, published_at = CURRENT_TIMESTAMP WHERE id = ?").bind(facebookPostId, postId).run();
      await env.DB.prepare("INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)").bind("Marketing Department", "Facebook post published", "Owner approved draft #" + postId + ". Facebook post ID: " + facebookPostId).run();
      return json({ ok: true, status: "published", post_id: postId, facebook_post_id: facebookPostId }, 200);
    }

    if (request.method === "GET" && path === "/api/office") {
      await ensureBookingInquiriesTable(env);
      await ensureMarketingPostsTable(env);
      const results = await Promise.all([
        env.DB.prepare("SELECT * FROM tasks ORDER BY id DESC LIMIT 100").all(),
        env.DB.prepare("SELECT * FROM leads ORDER BY id DESC LIMIT 100").all(),
        env.DB.prepare("SELECT * FROM activity_logs ORDER BY id DESC LIMIT 100").all(),
        env.DB.prepare("SELECT * FROM agent_memory ORDER BY id DESC LIMIT 100").all(),
        env.DB.prepare("SELECT * FROM booking_inquiries ORDER BY id DESC LIMIT 100").all()
      ]);
      return json({
        ok: true,
        tasks: results[0].results || [],
        leads: results[1].results || [],
        logs: results[2].results || [],
        memories: results[3].results || [],
        booking_inquiries: results[4].results || []
      });
    }

    if (request.method === "POST" && path === "/api/office/manager/delegate") {
      const body = await request.json();
      const instruction = String(body.instruction || "").trim().slice(0, 2000);
      if (!instruction) return json({ error: "Instruction is required." }, 400);
      if (!env.AI || typeof env.AI.run !== "function") {
        return json({ error: "Workers AI binding AI is not configured on this Worker." }, 503);
      }

      const allowedAgents = [
        "Customer Relations",
        "Client Hunting",
        "Marketing Department",
        "Creative & Editing",
        "Booking & Scheduling",
        "General Manager"
      ];
      let agent = "General Manager";
      let reason = "AI could not confidently classify the task; manager review is required.";
      let title = ("Manager delegation: " + instruction).slice(0, 200);

      function normalizeAgent(value) {
        const candidate = String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
        if (/customer|client relations|customer service|guest relations|support|crm/.test(candidate)) return "Customer Relations";
        if (/marketing department|marketing manager|follow to follow|follow for follow|page growth|audience growth/.test(candidate)) return "Marketing Department";
        if (/client hunting|lead generation|prospect|sales/.test(candidate)) return "Client Hunting";
        if (/creative|editing|design|content|social media/.test(candidate)) return "Creative & Editing";
        if (/booking|schedul|reservation|calendar/.test(candidate)) return "Booking & Scheduling";
        if (/general manager|manager|operations/.test(candidate)) return "General Manager";
        return null;
      }

      try {
        const aiResult = await env.AI.run("@cf/meta/llama-3.1-8b-instruct-fast", {
          messages: [
            {
              role: "system",
              content: "You are Michael, the General Manager of Pahingahan AI Office. Analyze the owner's instruction and delegate it to exactly one department. Allowed departments: Customer Relations, Client Hunting, Marketing Department, Creative & Editing, Booking & Scheduling, General Manager. Assign page-growth strategy, content planning, ethical follow-to-follow research and audience development to Marketing Department. Assign direct staycation prospect inquiries to Client Hunting. Never claim work is completed. Do not invent business facts, availability, amenities, prices, or customer details. Return ONLY valid JSON with keys: assigned_agent, task_title, reason. Keep task_title under 160 characters and reason under 300 characters."
            },
            {
              role: "user",
              content: "Owner instruction: " + instruction
            }
          ],
          max_tokens: 300,
          temperature: 0.2
        });

        function extractDelegation(value, depth = 0) {
          if (depth > 5 || value == null) return null;
          if (typeof value === "string") {
            const cleaned = value.trim().replace(/^\`\`\`(?:json)?\s*/i, "").replace(/\s*\`\`\`$/, "");
            const first = cleaned.indexOf("{");
            const last = cleaned.lastIndexOf("}");
            if (first < 0 || last <= first) return null;
            try { return extractDelegation(JSON.parse(cleaned.slice(first, last + 1)), depth + 1); }
            catch { return null; }
          }
          if (typeof value === "object") {
            if (value.assigned_agent) return value;
            for (const key of ["response", "result", "output", "content", "text", "generated_text"]) {
              if (value[key] !== undefined) {
                const found = extractDelegation(value[key], depth + 1);
                if (found) return found;
              }
            }
            for (const nested of Object.values(value)) {
              const found = extractDelegation(nested, depth + 1);
              if (found) return found;
            }
          }
          return null;
        }
        const parsed = extractDelegation(aiResult);
        if (!parsed) {
          throw new Error("Workers AI response did not contain a valid JSON delegation object. Response shape: " + JSON.stringify(aiResult).slice(0, 350));
        }
        const normalizedAgent = normalizeAgent(parsed.assigned_agent);
        if (!normalizedAgent || !allowedAgents.includes(normalizedAgent)) {
          throw new Error("AI returned an unrecognized department label: " + String(parsed.assigned_agent).slice(0, 120));
        }
        agent = normalizedAgent;
        reason = String(parsed.reason || reason).slice(0, 300);
        title = String(parsed.task_title || title).slice(0, 200);
      } catch (error) {
        const detail = String(error && (error.stack || error.message) || error || "Unknown Workers AI error").slice(0, 700);
        console.error("Manager AI delegation failed:", detail);
        return json({
          error: "Michael could not analyze this instruction. Workers AI detail: " + detail,
          details: detail
        }, 502);
      }

      const result = await env.DB.prepare(
        "INSERT INTO tasks (title, description, assigned_agent, status, priority) VALUES (?, ?, ?, 'pending', 'normal')"
      ).bind(title, instruction, agent).run();

      const id = result.meta && result.meta.last_row_id;
      await env.DB.prepare(
        "INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)"
      ).bind("General Manager", "AI task delegated", "Task #" + id + " -> " + agent + ": " + reason).run();

      return json({ ok: true, id, assigned_agent: agent, reason, status: "pending", model: "@cf/meta/llama-3.1-8b-instruct-fast" }, 201);
    }

    if (request.method === "POST" && path === "/api/office/agents/marketing/execute") {
      const body = await request.json();
      const taskId = Number(body.task_id);
      if (!Number.isInteger(taskId) || taskId < 1) return json({ error: "A valid task_id is required." }, 400);
      if (!env.AI || typeof env.AI.run !== "function") return json({ error: "Workers AI binding AI is not configured." }, 503);

      const taskResult = await env.DB.prepare("SELECT * FROM tasks WHERE id = ?").bind(taskId).first();
      if (!taskResult) return json({ error: "Task not found." }, 404);
      if (taskResult.assigned_agent !== "Marketing Department") return json({ error: "This task is not assigned to Marketing Department." }, 409);
      if (taskResult.status === "completed") return json({ error: "This task is already completed. Check Agent Work Output below." }, 409);

      await env.DB.prepare("UPDATE tasks SET status = 'in_progress', updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(taskId).run();

      try {
        const aiResult = await env.AI.run("@cf/meta/llama-3.1-8b-instruct-fast", {
          messages: [
            {
              role: "system",
              content: [
                "You are Mia, Marketing Manager of Pahingahan AI Office in the Philippines.",
                "Create practical, ethical organic social-media marketing work for a staycation business. Write clear, actionable Filipino/Taglish unless the task asks for English.",
                "The business has five different staycation properties. Treat every property as separate; do not invent property names, locations, rates, amenities, photos, availability, or booking terms. If property-specific facts are not supplied in the task, use neutral wording and mark what the owner must provide.",
                "For growth plans, include daily actions, suggested content, engagement steps, measurable KPIs, and a simple tracking method. Make captions ready to review and edit.",
                "For follow-to-follow research, provide search phrases, criteria for relevant public Pages, and a manual review checklist. Do not claim that you searched Facebook live, found specific pages, verified page owners, or checked current follower counts. No scraping, fake followers, bots, automated follows, unsolicited mass messages, or engagement manipulation.",
                "Do not publish, follow, message, or contact anyone. All public-page discovery and outreach must be reviewed and performed manually by the owner.",
                "Prioritize genuine audience fit: travel, staycation, local tourism, nearby businesses, and communities that explicitly welcome mutual page support. Explain that meaningful engagement and inquiries matter more than follower count alone.",
                "Return a useful finished deliverable, not a promise to do work later. Use headings and concise bullet points. Plain text only."
              ].join(" ")
            },
            {
              role: "user",
              content: "Complete this assigned marketing task. Task title: " + taskResult.title + "\nTask instructions: " + String(taskResult.description || "Create a practical organic growth plan.").slice(0, 3000)
            }
          ],
          max_tokens: 1600,
          temperature: 0.35
        });

        function extractMarketingText(value, depth = 0) {
          if (depth > 6 || value == null) return "";
          if (typeof value === "string") return value.trim();
          if (typeof value === "object") {
            for (const key of ["response", "generated_text", "text", "output", "content", "result"]) {
              if (value[key] !== undefined) {
                const found = extractMarketingText(value[key], depth + 1);
                if (found) return found;
              }
            }
            for (const nested of Object.values(value)) {
              const found = extractMarketingText(nested, depth + 1);
              if (found) return found;
            }
          }
          return "";
        }

        const output = extractMarketingText(aiResult);
        if (!output) throw new Error("Workers AI returned no readable marketing output. Response shape: " + JSON.stringify(aiResult).slice(0, 300));

        await env.DB.prepare("INSERT INTO agent_memory (agent_name, memory) VALUES (?, ?)").bind(
          "Marketing Department",
          "Output for task #" + taskId + " — " + taskResult.title + "\n" + output.slice(0, 3900)
        ).run();
        await env.DB.prepare("INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)").bind(
          "Marketing Department",
          "Task executed",
          "Mia completed task #" + taskId + " and saved the marketing deliverable to Agent Work Output."
        ).run();
        await env.DB.prepare("UPDATE tasks SET status = 'completed', updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(taskId).run();

        return json({ ok: true, task_id: taskId, status: "completed", output }, 200);
      } catch (error) {
        await env.DB.prepare("UPDATE tasks SET status = 'blocked', updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(taskId).run();
        await env.DB.prepare("INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)").bind(
          "Marketing Department", "Task execution failed", "Task #" + taskId + ": " + String(error && error.message || error).slice(0, 300)
        ).run();
        return json({ error: "Marketing Department could not complete the task: " + String(error && error.message || error).slice(0, 400) }, 502);
      }
    }

    if (request.method === "POST" && path === "/api/office/agents/customer-relations/execute") {
      const body = await request.json();
      const taskId = Number(body.task_id);
      if (!Number.isInteger(taskId) || taskId < 1) return json({ error: "A valid task_id is required." }, 400);
      if (!env.AI || typeof env.AI.run !== "function") return json({ error: "Workers AI binding AI is not configured." }, 503);

      const taskResult = await env.DB.prepare("SELECT * FROM tasks WHERE id = ?").bind(taskId).first();
      if (!taskResult) return json({ error: "Task not found." }, 404);
      if (taskResult.assigned_agent !== "Customer Relations") return json({ error: "This task is not assigned to Customer Relations." }, 409);
      if (taskResult.status === "completed") return json({ error: "This task is already completed. Check Agent Work Output below." }, 409);

      await env.DB.prepare("UPDATE tasks SET status = 'in_progress', updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(taskId).run();

      try {
        const aiResult = await env.AI.run("@cf/meta/llama-3.1-8b-instruct-fast", {
          messages: [
            {
              role: "system",
              content: [
                "You are Emma, the Customer Relations agent for Pahingahan Staycation in Tanay, Rizal.",
                "Use only the three active property records in the current Pahingahan property knowledge base: Cabin 1 — Exclusive Cabin; Cabin 2 — Cabin Gold; Property 1 — Blue Lagoon + Bohol Views. Never mention the retired Trees Residences or Tagaytay properties.",
                "Keep each property's prices, capacity, amenities, location and schedule separate. Cabin 1 is ₱2,500 for 2 guests for 1 night, ₱350 per additional guest, maximum 4 guests, children aged 3 and below are free. Cabin 2 is ₱3,899 for 2 guests, ₱350 per additional guest, maximum 10 guests; check-in 3 PM and checkout 1 PM. Property 1 is ₱9,599 for up to 15 guests or ₱10,599 for up to 20 guests.",
                "All properties require 50% downpayment or may accept full payment. Owner personally provides payment details, verifies payment and gives final booking confirmation. Never invent payment methods, account details or payment instructions.",
                "Do not claim availability. Ask for the preferred date and guest count, then say the owner will verify the correct property's calendar. Do not promise a hold, reservation or booking until the owner confirms it.",
                "Use concise, natural, courteous Filipino/Taglish with po/opo. For unknown address, check-in/out time, amenity or policy, say the owner will confirm. Do not blend property information or invent details. Output plain text, not JSON."
              ].join(" "),
            },
            {
              role: "user",
              content: "Complete this assigned task and produce the customer response playbook. Task title: " + taskResult.title + "\nTask instructions: " + String(taskResult.description || "Create improved customer response templates.").slice(0, 3000)
            }
          ],
          max_tokens: 1000,
          temperature: 0.3
        });

        function extractText(value, depth = 0) {
          if (depth > 6 || value == null) return "";
          if (typeof value === "string") return value.trim();
          if (typeof value === "object") {
            for (const key of ["response", "generated_text", "text", "output", "content", "result"]) {
              if (value[key] !== undefined) {
                const found = extractText(value[key], depth + 1);
                if (found) return found;
              }
            }
            for (const nested of Object.values(value)) {
              const found = extractText(nested, depth + 1);
              if (found) return found;
            }
          }
          return "";
        }

        const output = extractText(aiResult);
        if (!output) throw new Error("Workers AI returned no readable text. Response shape: " + JSON.stringify(aiResult).slice(0, 300));

        await env.DB.prepare("INSERT INTO agent_memory (agent_name, memory) VALUES (?, ?)").bind(
          "Customer Relations",
          "Output for task #" + taskId + " — " + taskResult.title + "\n" + output.slice(0, 3900)
        ).run();
        await env.DB.prepare("INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)").bind(
          "Customer Relations",
          "Task executed",
          "Completed task #" + taskId + " and saved customer response playbook to Agent Work Output."
        ).run();
        await env.DB.prepare("UPDATE tasks SET status = 'completed', updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(taskId).run();

        return json({ ok: true, task_id: taskId, status: "completed", output }, 200);
      } catch (error) {
        await env.DB.prepare("UPDATE tasks SET status = 'blocked', updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(taskId).run();
        await env.DB.prepare("INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)").bind(
          "Customer Relations", "Task execution failed", "Task #" + taskId + ": " + String(error && error.message || error).slice(0, 300)
        ).run();
        return json({ error: "Customer Relations could not complete the task: " + String(error && error.message || error).slice(0, 400) }, 502);
      }
    }

    if (request.method === "POST" && path === "/api/office/tasks") {
      const body = await request.json();
      if (!body.title || !String(body.title).trim()) {
        return json({ error: "Task title is required." }, 400);
      }

      const title = String(body.title).trim().slice(0, 200);
      const description = String(body.description || "").slice(0, 3000);
      const agent = String(body.assigned_agent || "General Manager").slice(0, 80);
      const priority = ["low", "normal", "high"].includes(body.priority) ? body.priority : "normal";

      const result = await env.DB.prepare(
        "INSERT INTO tasks (title, description, assigned_agent, status, priority) VALUES (?, ?, ?, 'pending', ?)"
      ).bind(title, description, agent, priority).run();

      await env.DB.prepare(
        "INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)"
      ).bind("General Manager", "Task created", title + " -> " + agent).run();

      return json({ ok: true, id: result.meta && result.meta.last_row_id, status: "pending" }, 201);
    }

    if (request.method === "PATCH" && path.startsWith("/api/office/tasks/")) {
      const id = Number(path.split("/").pop());
      const body = await request.json();
      const status = String(body.status || "");

      if (!Number.isInteger(id) || id < 1 || !["pending", "in_progress", "completed", "blocked"].includes(status)) {
        return json({ error: "Invalid task id or status." }, 400);
      }

      await env.DB.prepare(
        "UPDATE tasks SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
      ).bind(status, id).run();

      await env.DB.prepare(
        "INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)"
      ).bind(String(body.agent_name || "General Manager"), "Task status changed", "Task #" + id + " -> " + status).run();

      return json({ ok: true, id: id, status: status });
    }

    if (request.method === "POST" && path === "/api/office/leads") {
      const body = await request.json();
      const result = await env.DB.prepare(
        "INSERT INTO leads (client_name, source, post_url, inquiry, suggested_reply, status) VALUES (?, ?, ?, ?, ?, 'new')"
      ).bind(
        String(body.client_name || "").slice(0, 160),
        String(body.source || "").slice(0, 300),
        String(body.post_url || "").slice(0, 1000),
        String(body.inquiry || "").slice(0, 3000),
        String(body.suggested_reply || "").slice(0, 2000)
      ).run();

      await env.DB.prepare(
        "INSERT INTO activity_logs (agent_name, action, details) VALUES (?, ?, ?)"
      ).bind("Client Hunting", "Lead saved", String(body.client_name || "Unnamed lead").slice(0, 160)).run();

      return json({ ok: true, id: result.meta && result.meta.last_row_id }, 201);
    }

    if (request.method === "POST" && path === "/api/office/memory") {
      const body = await request.json();
      if (!body.agent_name || !body.memory) {
        return json({ error: "agent_name and memory are required." }, 400);
      }

      await env.DB.prepare(
        "INSERT INTO agent_memory (agent_name, memory) VALUES (?, ?)"
      ).bind(String(body.agent_name).slice(0, 80), String(body.memory).slice(0, 4000)).run();

      return json({ ok: true });
    }

    return json({ error: "Office API route not found." }, 404);
  } catch (error) {
    console.error("Office API error:", error && error.message);
    return json({ error: "Office API request failed." }, 500);
  }
}
