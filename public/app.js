const $ = id => document.getElementById(id);

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $("theme").textContent = theme === "dark" ? "🌙" : "☀️";
  localStorage.setItem("rdns-theme", theme);
}
setTheme(localStorage.getItem("rdns-theme") || "dark");
$("theme").onclick = () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");

function setTicketStatus(message, error = false) {
  $("ticket-status").textContent = message;
  $("ticket-status").classList.toggle("error", error);
}

$("open").onclick = async () => {
  setTicketStatus("Opening Edge...");
  $("open").disabled = true;
  try {
    const response = await fetch("/api/open", {
      method:"POST",
      headers:{ "content-type":"application/json" },
      body: JSON.stringify({ status:$("status").value, subject:$("subject").value })
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "Could not open tickets");
    setTicketStatus("Chrome opened. Log in if needed, then extract the tickets.");
  } catch (error) {
    setTicketStatus(error.message, true);
  } finally {
    $("open").disabled = false;
  }
};

$("extract").onclick = async () => {
  setTicketStatus("Extracting conversations...");
  $("extract").disabled = true;
  $("stop-extract").disabled = false;
  try {
    const response = await fetch("/api/extract", { method:"POST" });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "Could not extract tickets");
    if (data.text) $("input").value = data.text;
    if (!data.text && !data.stopped) throw new Error(`No request content extracted from ${data.rows} ticket(s).`);
    setTicketStatus(`${data.stopped ? "Stopped. " : ""}Extracted ${data.extracted} ticket(s) from ${data.rows} row(s).${data.errors?.length ? ` ${data.errors.length} skipped.` : ""}`);
  } catch (error) {
    setTicketStatus(error.message, true);
  } finally {
    $("extract").disabled = false;
    $("stop-extract").disabled = true;
  }
};

$("stop-extract").onclick = async () => {
  $("stop-extract").disabled = true;
  setTicketStatus("Stopping extraction...");
  try {
    const response = await fetch("/api/extract/stop", { method:"POST" });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "Could not stop extraction");
    setTicketStatus("Stop requested. Waiting for the current ticket...");
  } catch (error) {
    setTicketStatus(error.message, true);
  }
};

$("load").onclick = () => $("file").click();
$("file").onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  $("input").value = await file.text();
  event.target.value = "";
};
$("clear").onclick = () => {
  $("input").value = "";
  $("output").innerHTML = '<span class="muted">Paste your input and click Check rDNS.</span>';
  $("copy").disabled = true;
  $("stats").hidden = true;
};

function parse(text) {
  const items = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const group = line.match(/^(\d{1,3}(?:\.\d{1,3}){3})\s*\/\s*(\S+)/);
    if (group) {
      items.push({ type:"group", server:`${group[1]} / ${group[2]}` });
      continue;
    }
    let ip = "", domain = "";
    if (line.includes(",")) {
      const [a,b] = line.split(",",2).map(v => v.trim());
      if (isIp(a) && isDomain(b)) { ip=a; domain=b; }
      else if (isDomain(a) && isIp(b)) { ip=b; domain=a; }
    } else if (line.includes("==>")) {
      const [a,b] = line.split("==>").map(v => v.trim());
      if (isIp(a) && isDomain(b)) { ip=a; domain=b; }
    } else {
      const [a,b] = line.split(/\s+/);
      if (isIp(a) && isDomain(b)) { ip=a; domain=b; }
      else if (isDomain(a) && isIp(b)) { ip=b; domain=a; }
    }
    if (ip && domain) items.push({ type:"entry", ip, domain:domain.replace(/\.$/,"").toLowerCase() });
  }
  return items;
}
const isIp = value => /^(\d{1,3}\.){3}\d{1,3}$/.test(value) &&
  value.split(".").every(part => Number(part) >= 0 && Number(part) <= 255);
const isDomain = value => /^(?=.{4,254}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})\.?$/i.test(value);

async function lookup(ip, resolver) {
  const name = ip.split(".").reverse().join(".") + ".in-addr.arpa";
  const url = resolver === "cloudflare"
    ? `https://cloudflare-dns.com/dns-query?name=${name}&type=PTR`
    : `https://dns.google/resolve?name=${name}&type=PTR`;
  const response = await fetch(url, { headers:{ accept:"application/dns-json" } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  return (data.Answer || []).filter(answer => answer.type === 12).map(answer => answer.data.replace(/\.$/,"").toLowerCase());
}

let reportText = "";
$("check").onclick = async () => {
  const items = parse($("input").value);
  const entries = items.filter(item => item.type === "entry");
  if (!entries.length) {
    $("output").innerHTML = '<span class="badline">No valid IP/domain lines found.</span>';
    return;
  }
  $("check").disabled = true;
  $("check").textContent = "Checking...";
  const resolver = $("resolver").value;
  const ips = [...new Set(entries.map(entry => entry.ip))];
  const cache = new Map();
  let cursor = 0;
  const workers = Array.from({ length:Math.min(6,ips.length) }, async () => {
    while (cursor < ips.length) {
      const ip = ips[cursor++];
      try { cache.set(ip, await lookup(ip,resolver)); }
      catch { cache.set(ip, null); }
    }
  });
  await Promise.all(workers);

  const evaluated = items.map(item => {
    if (item.type === "group") return item;
    const ptr = cache.get(item.ip);
    return { ...item, ok: !!ptr && ptr.includes(item.domain), ptr: ptr === null ? "lookup failed" : ptr.length ? ptr.join(", ") : "no PTR record" };
  });

  let html = "", report = [], badCount = 0, okCount = 0;
  let group = null;
  for (const item of evaluated) {
    if (item.type === "group") {
      if (group) report.push(group);
      group = { server:item.server, lines:[] };
      html += `<div class="head">${escapeHtml(item.server)}</div>`;
    } else {
      if (!group) {
        group = { server:"", lines:[] };
      }
      if (item.ok) {
        okCount++;
        const line = `${item.domain},${item.ip}`;
        html += `<div class="ok">${escapeHtml(line)}</div>`;
        group.lines.push(line);
      } else {
        badCount++;
        const line = `${item.domain},${item.ip}`;
        html += `<div class="badline">${escapeHtml(line)} — ${escapeHtml(item.ptr)}</div>`;
        group.lines.push(line);
      }
    }
  }
  if (group) report.push(group);
  $("output").innerHTML = html || '<span class="muted">No results.</span>';
  reportText = report.map(item => [item.server,item.lines.join("\n")].filter(Boolean).join("\n")).join("\n\n");
  $("okCount").textContent = okCount;
  $("badCount").textContent = badCount;
  $("stats").hidden = false;
  $("copy").disabled = false;
  $("check").disabled = false;
  $("check").textContent = "Check rDNS";
};

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[char]));
}

$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(reportText);
    $("copy").textContent = "Copied";
  } catch {
    const area = document.createElement("textarea");
    area.value = reportText;
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
  setTimeout(() => $("copy").textContent = "Copy results", 1200);
};
