const ODDS_BASE = "https://api.the-odds-api.com/v4";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      const cors = corsHeaders(request);
      if (request.method === "OPTIONS") return new Response(null, { headers: cors });
      try {
        let response;
        if (url.pathname === "/api/health") response = json({ ok: true, service: "BetIQ AI", mode: "read-only + paper tracking" });
        else if (url.pathname === "/api/events") response = await getEvents(env);
        else if (url.pathname === "/api/summary") response = await getSummary(env);
        else if (url.pathname === "/api/paper-bets" && request.method === "GET") response = await getPaperBets(env);
        else if (url.pathname === "/api/paper-bets" && request.method === "POST") response = await createPaperBet(request, env);
        else if (url.pathname.startsWith("/api/paper-bets/") && request.method === "PATCH") response = await settlePaperBet(request, env, url.pathname.split("/").pop());
        else if (url.pathname === "/api/refresh" && request.method === "POST") response = await pollOdds(env, true);
        else response = json({ error: "Not found" }, 404);
        const headers = new Headers(response.headers);
        Object.entries(cors).forEach(([k,v]) => headers.set(k,v));
        return new Response(response.body, { status: response.status, headers });
      } catch (e) {
        return json({ error: e.message || "Server error" }, 500, cors);
      }
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(pollOdds(env, false));
  }
};

function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET,POST,PATCH,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Vary": "Origin"
  };
}
function json(data, status=200, extra={}) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...extra } });
}
function nowIso() { return new Date().toISOString(); }
function requireAdmin(request, env) {
  const token = request.headers.get("Authorization") || "";
  if (!env.ADMIN_TOKEN || token !== `Bearer ${env.ADMIN_TOKEN}`) throw new Error("Unauthorized: configure ADMIN_TOKEN and send it as a bearer token.");
}
async function oddsFetch(env, sport) {
  if (!env.ODDS_API_KEY) return { events: [], source: "not_configured" };
  const endpoint = `${ODDS_BASE}/sports/${encodeURIComponent(sport)}/odds/?apiKey=${encodeURIComponent(env.ODDS_API_KEY)}&regions=${encodeURIComponent(env.ODDS_REGIONS || "us,uk,eu")}&markets=h2h&oddsFormat=decimal`;
  const res = await fetch(endpoint, { headers: { "Accept": "application/json" } });
  if (!res.ok) throw new Error(`Odds provider returned HTTP ${res.status} for ${sport}`);
  return { events: await res.json(), source: "the-odds-api" };
}
async function pollOdds(env, manual=false) {
  const last = await env.DB.prepare("SELECT value FROM settings WHERE key='last_poll_at'").first();
  const lastMs = Date.parse(last?.value || "1970-01-01");
  const now = Date.now();

  // Always allow manual refresh. Scheduled checks are throttled to 30 min
  // when there are no events around the current time; otherwise 5 min cron.
  const liveCount = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM events WHERE datetime(commence_time) <= datetime(?) AND datetime(commence_time) >= datetime(?, '-4 hours')"
  ).bind(nowIso(), nowIso()).first();
  const hasLiveWindow = Number(liveCount?.n || 0) > 0;
  if (!manual && !hasLiveWindow && now - lastMs < 30 * 60 * 1000) {
    return json({ ok: true, skipped: true, reason: "No current event window; 30-minute idle throttle." });
  }

  if (!env.ODDS_API_KEY) {
    return json({ ok: false, configured: false, message: "Add ODDS_API_KEY to enable odds ingestion. No fabricated odds are shown." }, 503);
  }

  // Provider sport keys can be extended using SPORTS_KEYS.
  const sports = (env.SPORTS_KEYS || "cricket_test,cricket_odi,cricket_t20_international,soccer_epl,soccer_uefa_champs_league,tennis_atp_french_open,basketball_nba").split(",").map(s=>s.trim()).filter(Boolean);
  let saved = 0, errors = [];
  for (const sport of sports) {
    try {
      const result = await oddsFetch(env, sport);
      for (const ev of result.events) {
        const eventId = String(ev.id);
        await env.DB.prepare(`INSERT INTO events(id,sport_key,sport_title,commence_time,home_team,away_team,last_seen_at)
          VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
          sport_key=excluded.sport_key,sport_title=excluded.sport_title,commence_time=excluded.commence_time,
          home_team=excluded.home_team,away_team=excluded.away_team,last_seen_at=excluded.last_seen_at`)
          .bind(eventId, sport, sport.replaceAll("_"," "), ev.commence_time || null, ev.home_team || "", ev.away_team || "", nowIso()).run();

        for (const book of (ev.bookmakers || [])) {
          for (const market of (book.markets || [])) {
            for (const outcome of (market.outcomes || [])) {
              if (!Number.isFinite(Number(outcome.price))) continue;
              const bookmaker = book.title || book.key || "Unknown";
              const marketKey = market.key || "h2h";
              const outcomeName = outcome.name || "";
              const price = Number(outcome.price);
              const previous = await env.DB.prepare(`SELECT price FROM odds_snapshots
                WHERE event_id=? AND bookmaker=? AND market=? AND outcome=?
                ORDER BY captured_at DESC LIMIT 1`).bind(eventId, bookmaker, marketKey, outcomeName).first();
              await env.DB.prepare(`INSERT INTO odds_snapshots(event_id,bookmaker,market,outcome,price,captured_at)
                VALUES(?,?,?,?,?,?)`).bind(eventId, bookmaker, marketKey, outcomeName, price, nowIso()).run();
              saved++;
              // Notify only on notable price movement. This is a market-movement alert,
              // not a claim that the selection has positive expected value.
              if (previous && Number(previous.price) > 1) {
                const move = (price - Number(previous.price)) / Number(previous.price);
                const threshold = Number(env.ODDS_MOVE_ALERT_PCT || 5) / 100;
                if (Math.abs(move) >= threshold) {
                  const fingerprint = `${eventId}|${bookmaker}|${marketKey}|${outcomeName}|${price}`;
                  const message = `BetIQ market movement\\n${ev.home_team} vs ${ev.away_team}\\n${outcomeName} (${bookmaker})\\nOdds: ${previous.price} → ${price} (${move > 0 ? "+" : ""}${(move*100).toFixed(1)}%)\\nThis is a price-movement alert, not a value-bet recommendation.`;
                  const inserted = await env.DB.prepare("INSERT OR IGNORE INTO alerts(fingerprint,event_id,message,created_at) VALUES(?,?,?,?)")
                    .bind(fingerprint,eventId,message,nowIso()).run();
                  if (inserted.meta?.changes && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
                    await sendTelegram(env, message);
                  }
                }
              }
            }
          }
        }
      }
    } catch (e) { errors.push(`${sport}: ${e.message}`); }
  }
  await env.DB.prepare("UPDATE settings SET value=? WHERE key='last_poll_at'").bind(nowIso()).run();
  return json({ ok: errors.length === 0, saved_prices: saved, errors, checked_at: nowIso() });
}

async function sendTelegram(env, message) {
  const endpoint = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: message, disable_web_page_preview: true })
  });
  if (!response.ok) throw new Error(`Telegram delivery failed: HTTP ${response.status}`);
}
\nasync function getEvents(env) {
  const { results } = await env.DB.prepare(`
    SELECT e.*, o.bookmaker, o.market, o.outcome, o.price, o.captured_at
    FROM events e LEFT JOIN odds_snapshots o ON o.id = (
      SELECT o2.id FROM odds_snapshots o2
      WHERE o2.event_id=e.id AND o2.outcome=o.outcome AND o2.bookmaker=o.bookmaker
      ORDER BY o2.captured_at DESC LIMIT 1
    )
    WHERE datetime(e.commence_time) > datetime('now','-4 hours')
    ORDER BY e.commence_time ASC LIMIT 250`).all();
  const grouped = new Map();
  for (const row of results) {
    if (!grouped.has(row.id)) grouped.set(row.id, { ...row, prices: [] });
    if (row.price != null) grouped.get(row.id).prices.push({ bookmaker: row.bookmaker, market: row.market, outcome: row.outcome, price: row.price, captured_at: row.captured_at });
  }
  return json({ events: [...grouped.values()], source: env.ODDS_API_KEY ? "configured odds feed" : "not configured" });
}
async function getSummary(env) {
  const bets = await env.DB.prepare(`SELECT COUNT(*) total,
    SUM(CASE WHEN status='won' THEN 1 ELSE 0 END) won,
    SUM(CASE WHEN status='lost' THEN 1 ELSE 0 END) lost,
    SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) pending,
    COALESCE(SUM(CASE WHEN status IN ('won','lost','void') THEN result_units ELSE 0 END),0) net_units
    FROM paper_bets`).first();
  const ev = await env.DB.prepare("SELECT COUNT(*) n FROM events WHERE datetime(commence_time)>datetime('now','-4 hours')").first();
  return json({ paper_bets: bets, events_monitored: ev?.n || 0, mode: "paper only" });
}
async function getPaperBets(env) {
  const { results } = await env.DB.prepare("SELECT * FROM paper_bets ORDER BY created_at DESC LIMIT 200").all();
  return json({ bets: results });
}
async function createPaperBet(request, env) {
  requireAdmin(request, env);
  const b = await request.json();
  if (!b.event_label || !b.market || !b.selection || !(Number(b.odds) > 1) || !(Number(b.stake_units) > 0)) return json({ error: "Provide event_label, market, selection, odds > 1 and stake_units > 0." }, 400);
  const result = await env.DB.prepare(`INSERT INTO paper_bets(event_id,sport,event_label,market,selection,odds,model_probability,stake_units,created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).bind(b.event_id || null,b.sport || "Unknown",b.event_label,b.market,b.selection,Number(b.odds),
    b.model_probability == null ? null : Number(b.model_probability),Number(b.stake_units),nowIso()).run();
  return json({ ok: true, id: result.meta.last_row_id });
}
async function settlePaperBet(request, env, id) {
  requireAdmin(request, env);
  const b = await request.json();
  if (!["won","lost","void"].includes(b.status)) return json({ error: "status must be won, lost or void" }, 400);
  const row = await env.DB.prepare("SELECT * FROM paper_bets WHERE id=?").bind(id).first();
  if (!row) return json({ error: "Bet not found" }, 404);
  const units = b.status === "won" ? (row.odds - 1) * row.stake_units : b.status === "lost" ? -row.stake_units : 0;
  await env.DB.prepare("UPDATE paper_bets SET status=?,result_units=?,settled_at=? WHERE id=?")
    .bind(b.status, units, nowIso(), id).run();
  return json({ ok: true, result_units: units });
}
