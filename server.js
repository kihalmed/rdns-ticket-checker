const express = require("express");
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright");

const app = express();
app.use(express.json({ limit: "4mb" }));
app.use(express.static(path.join(__dirname, "public")));

const profileDir = path.join(__dirname, ".chrome-profile");
const baseUrl = "https://itryio.com";
let context = null;
let ticketPage = null;
let extractionBusy = false;
let extractionStopRequested = false;

function ticketUrl(subject = "rdns", status = "all") {
  const params = new URLSearchParams({
    sort_by_Updated_on: "desc",
    pagesize: "all",
    pagenum: "1"
  });
  params.set("filter_on_Subject", subject);
  if (status === "resolved") params.set("filter_on_Status", "resolved");
  if (status === "unresolved") params.set("filter_on_Status", "!resolved");
  return `${baseUrl}/ticket/list?${params.toString()}`;
}

async function getBrowser() {
  if (context && ticketPage && !ticketPage.isClosed()) return { context, ticketPage };
  fs.mkdirSync(profileDir, { recursive: true });
  const isWindowsDesktop = process.platform === "win32" && !process.env.CI;
  try {
    if (isWindowsDesktop) {
      context = await chromium.connectOverCDP("http://127.0.0.1:9222");
    }
    if (!context) throw new Error("Start a new browser context.");
    ticketPage = context.pages().find(page => page.url().includes("itryio.com")) ||
      context.pages()[0] ||
      await context.newPage();
    return { context, ticketPage };
  } catch {
    context = null;
  }
  context = await chromium.launchPersistentContext(profileDir, {
    headless: process.env.CI ? true : !isWindowsDesktop,
    ...(isWindowsDesktop
      ? { executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" }
      : {}),
    ignoreDefaultArgs: ["--no-sandbox"],
    args: isWindowsDesktop
      ? ["--start-maximized", "--remote-debugging-port=9222"]
      : ["--no-sandbox"]
  });
  ticketPage = context.pages()[0] || await context.newPage();
  return { context, ticketPage };
}

app.post("/api/open", async (req, res) => {
  try {
    const status = ["all", "resolved", "unresolved"].includes(req.body.status) ? req.body.status : "all";
    const subject = String(req.body.subject || "rdns").trim() || "rdns";
    const { ticketPage: page } = await getBrowser();
    const url = ticketUrl(subject, status);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
    res.json({ ok: true, url });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

function serverAndDomains(text) {
  const serverMatch = text.match(/(\d{1,3}(?:\.\d{1,3}){3})\s*\/\s*([a-z]{1,5}\d{3,})\b/i);
  const server = serverMatch ? `${serverMatch[1]} / ${serverMatch[2]}` : "Unknown";
  const domainRe = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})\.?$/i;
  const ipRe = /^(?:\d{1,3}\.){3}\d{1,3}$/;
  const latestByIp = new Map();
  for (const line of text.split(/\r?\n/)) {
    const matches = [...line.matchAll(/(?:\d{1,3}\.){3}\d{1,3}/g)];
    if (!matches.length) continue;
    const ipMatch = matches[matches.length - 1];
    const ip = ipMatch[0];
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4 || parts.some(n => n < 0 || n > 255)) continue;
    const beforeIp = line.slice(0, ipMatch.index);
    const domains = beforeIp
      .split(/[,;|\s]+/)
      .map(v => v.trim().replace(/^["'<]+|[">']+$/g, ""))
      .filter(v => domainRe.test(v));
    if (domains.length) latestByIp.set(ip, `${domains[domains.length - 1].replace(/\.$/, "")},${ip}`);
  }
  return { server, domains: [...latestByIp.values()] };
}

app.post("/api/extract", async (req, res) => {
  if (extractionBusy) return res.status(409).json({ ok: false, error: "Extraction is already running." });
  extractionBusy = true;
  extractionStopRequested = false;
  try {
    const { ticketPage: page } = await getBrowser();
    await page.evaluate(() => { window.__rdnsStopRequested = false; });
    await page.waitForLoadState("domcontentloaded");
    const extraction = await page.evaluate(async () => {
      const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
      const results = [];
      const errors = [];
      const processed = new Set();

      function getModal() {
        return [...document.querySelectorAll('.modal.show, [role="dialog"]')]
          .find(el => el.offsetWidth > 0 && el.offsetHeight > 0);
      }

      function getServer(text) {
        const match = text.match(/(\d{1,3}(?:\.\d{1,3}){3})\s*\/\s*([a-z]{1,5}\d{3,})\b/i);
        return match ? `${match[1]} / ${match[2]}` : "Unknown";
      }

      function extractDomains(text) {
        const latestByIP = new Map();
        const ipRegex = /(?:\d{1,3}\.){3}\d{1,3}/g;
        const domainRegex = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/i;
        for (const line of text.split(/\r?\n/)) {
          const matches = [...line.matchAll(ipRegex)];
          if (!matches.length) continue;
          const ipMatch = matches[matches.length - 1];
          const ip = ipMatch[0];
          const parts = ip.split(".").map(Number);
          if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) continue;
          const beforeIP = line.slice(0, ipMatch.index);
          const domains = beforeIP
            .split(/[,;|\s]+/)
            .map(value => value.trim().replace(/^["'<]+|[">']+$/g, ""))
            .filter(value => domainRegex.test(value));
          if (!domains.length) continue;
          latestByIP.set(ip, `${domains[domains.length - 1]},${ip}`);
        }
        return [...latestByIP.values()];
      }

      function getCommentButton(row) {
        const selectors = [
          '[title*="comment" i]',
          '[aria-label*="comment" i]',
          '.fa-comment',
          '.fa-comments',
          '.fa-comment-o',
          'svg[data-icon="comment"]',
          'svg[data-icon="comments"]'
        ].join(",");
        return [...row.querySelectorAll("a,button,i,svg,span")]
          .find(el => el.matches(selectors) || el.querySelector?.(selectors));
      }

      async function closeModal(modal) {
        const close = [...modal.querySelectorAll("button,a")]
          .find(element =>
            /^close$/i.test((element.innerText || "").trim()) ||
            element.getAttribute("aria-label")?.toLowerCase() === "close"
          );
        if (!close) return false;
        close.click();
        await sleep(500);
        return true;
      }

      const rows = [...document.querySelectorAll("tr")]
        .filter(row => getCommentButton(row));

      for (let i = 0; i < rows.length; i++) {
        if (window.__rdnsStopRequested) break;
        const row = rows[i];
        if (processed.has(row)) continue;
        processed.add(row);
        let modal = null;
        let server = getServer(row.innerText);
        try {
          const button = getCommentButton(row);
          if (!button) throw new Error("Conversation button not found");
          button.click();
          for (let attempt = 0; attempt < 30; attempt++) {
            await sleep(300);
            modal = getModal();
            if (modal) break;
          }
          if (!modal) throw new Error("Conversation did not open");
          await sleep(500);
          const conversation = modal.innerText || "";
          if (server === "Unknown") server = getServer(conversation);
          const domains = extractDomains(conversation);
          if (domains.length) results.push({ server, domains });
        } catch (error) {
          errors.push({ server, error: String(error) });
        } finally {
          if (modal && document.body.contains(modal)) {
            const closed = await closeModal(modal);
            if (!closed) break;
          }
        }
        await sleep(400);
      }

      const text = results.map(item =>
        `${item.server}\n${item.domains.join("\n")}`
      ).join("\n\n");

      return {
        text,
        rows: rows.length,
        processed: processed.size,
        extracted: results.length,
        errors,
        stopped: !!window.__rdnsStopRequested
      };
    });

    res.json({ ok: true, ...extraction, stopped: extractionStopRequested || extraction.stopped });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  } finally {
    extractionBusy = false;
  }
});

app.post("/api/extract/stop", async (req, res) => {
  if (!extractionBusy) {
    return res.status(409).json({ ok: false, error: "No extraction is running." });
  }
  extractionStopRequested = true;
  try {
    if (ticketPage && !ticketPage.isClosed()) {
      await ticketPage.evaluate(() => { window.__rdnsStopRequested = true; });
    }
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.listen(3000, () => {
  console.log("rDNS Checker running at http://localhost:3000");
});
