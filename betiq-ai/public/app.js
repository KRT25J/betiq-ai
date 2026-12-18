const $ = id => document.getElementById(id);
async function api(path, options={}) {
  const r = await fetch(path, options);
  const data = await r.json().catch(()=>({}));
  if (!r.ok) throw new Error(data.error || data.message || `HTTP ${r.status}`);
  return data;
}
function fmtDate(v){ if(!v)return "Time unavailable"; return new Date(v).toLocaleString(); }
async function load(){
  try{
    const [summary, events, bets] = await Promise.all([api("/api/summary"),api("/api/events"),api("/api/paper-bets")]);
    $("events").textContent=summary.events_monitored;
    $("bets").textContent=summary.paper_bets.total||0;
    $("record").textContent=`${summary.paper_bets.won||0} / ${summary.paper_bets.lost||0}`;
    $("net").textContent=Number(summary.paper_bets.net_units||0).toFixed(2);
    $("feed").textContent=events.source==="not configured"?"Odds API not configured":"Provider connected";
    $("event-list").innerHTML=events.events.length?events.events.map(e=>`<div class="event"><div><b>${esc(e.home_team)} vs ${esc(e.away_team)}</b><small>${esc(e.sport_title||e.sport_key)} · ${fmtDate(e.commence_time)}</small></div><div class="prices">${(e.prices||[]).slice(0,8).map(p=>`<span class="price">${esc(p.bookmaker)} · ${esc(p.outcome)} <b>${Number(p.price).toFixed(2)}</b></span>`).join("")||'<small>No prices returned</small>'}</div></div>`).join(""):"No events available. Configure an odds provider API key to populate this view.";
    $("bet-list").innerHTML=bets.bets.length?bets.bets.map(b=>`<div class="event"><div><b>${esc(b.event_label)} · ${esc(b.selection)}</b><small>${esc(b.market)} · odds ${b.odds} · ${b.stake_units} units</small></div><div><span class="tag">${esc(b.status)}</span> <b>${b.result_units==null?"—":Number(b.result_units).toFixed(2)+" units"}</b></div></div>`).join(""):"No paper bets recorded yet.";
  }catch(e){$("feed").textContent="Connection error";$("event-list").textContent=e.message;}
}
function esc(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
$("refresh").addEventListener("click",async()=>{ $("refresh").disabled=true; try{await api("/api/refresh",{method:"POST"});}catch(e){$("feed").textContent=e.message;} await load(); $("refresh").disabled=false;});
load(); setInterval(load,60000);
