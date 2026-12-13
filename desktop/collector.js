const BOARD_TIMEOUT_MS = 1800000,
  DEBUG = false,
  LOOSE = false;
const FEED_RE = /\/resource\/(BoardFeedResource|BoardSectionPinsResource)\//;
const SECTIONS_RE = /\/resource\/BoardSectionsResource\//;
function pickBestImage(images) {
  if (!images) return null;
  const preference = ["orig", "736x", "474x", "236x", "60x60"];
  for (const key of preference) {
    if (images[key] && images[key].url) return images[key].url;
  }
  for (const key of Object.keys(images)) {
    if (images[key] && images[key].url) return images[key].url;
  }
  return null;
}

// ---------------- EXTRACT PINS (+ pagination bookmark) FROM A RESPONSE ----------------
function extractPinsFromJson(json) {
  const pins = [];
  const rr = json && json.resource_response;
  const bookmark = rr && rr.bookmark ? rr.bookmark : null;
  const data = rr && rr.data;

  if (Array.isArray(data)) {
    for (const item of data) {
      const pin = (item && item.pin) || item;
      if (!pin || !pin.id || !pin.images || pin.is_promoted) continue;
      const img = pickBestImage(pin.images);
      if (img) pins.push({ id: String(pin.id), url: img });
    }
  }
  return { pins, bookmark };
}

// ---------------- LOAD A BOARD/SECTION PAGE AND SCROLL IT TO THE END ----------------
async function loadAndScroll(context, url, { wantSections, tick }) {
  const pins = new Map(); // id → image url
  const sections = new Set(); // section slugs (boards only)
  const otherPinSources = new Set(); // endpoints that carried pins but were ignored
  const seenNames = new Set();
  let feedResponses = 0;
  let sectionsResponses = 0;
  let feedEnded = false; // Pinterest sends bookmark "-end-" on the last page

  const page = await context.newPage();
  try {
    await page.bringToFront();

    page.on("response", async (response) => {
      const rurl = response.url();
      const m = rurl.match(/\/resource\/([A-Za-z0-9_]+)\//);
      if (!m || !rurl.includes("pinterest.")) return;
      if (!(response.headers()["content-type"] || "").includes("json")) return;

      const name = m[1];
      if (DEBUG && !seenNames.has(name)) {
        seenNames.add(name);
        console.log(`\n    [debug] resource: ${name}`);
      }

      let json;
      try {
        json = await response.json();
      } catch {
        return;
      }

      const isFeed = FEED_RE.test(rurl);
      const isSections = SECTIONS_RE.test(rurl);
      const { pins: found, bookmark } = extractPinsFromJson(json);

      if (isFeed || LOOSE) {
        for (const p of found) if (!pins.has(p.id)) pins.set(p.id, p.url);
      } else if (found.length) {
        otherPinSources.add(name);
      }

      if (isFeed) {
        feedResponses++;
        if (bookmark === "-end-") feedEnded = true;
      }

      if (wantSections) {
        if (isSections) sectionsResponses++;
        const data =
          json && json.resource_response && json.resource_response.data;
        if (Array.isArray(data)) {
          for (const item of data) {
            const sec = (item && item.section) || item;
            if (
              sec &&
              sec.slug &&
              (isSections || sec.type === "boardsection")
            ) {
              sections.add(sec.slug);
            }
          }
        }
      }
    });

    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
    if (/\/login/.test(page.url())) {
      throw new Error(
        "Pinterest redirected to login — log in in the browser window first",
      );
    }

    // Wait for the SPA to fire its first feed request before judging anything.
    const t0 = Date.now();
    while (Date.now() - t0 < 25000) {
      const elapsed = Date.now() - t0;
      const haveFeed = feedResponses > 0 || pins.size > 0;
      const haveSections =
        !wantSections || sectionsResponses > 0 || elapsed > 8000;
      if (haveFeed && haveSections) break;
      await page.waitForTimeout(250);
    }

    await page.mouse.move(640, 450);

    const deadline = Date.now() + BOARD_TIMEOUT_MS;
    let lastCount = pins.size;
    let idleSince = Date.now();
    let wiggles = 0;

    while (!feedEnded && Date.now() < deadline) {
      await tick(pins.size);
      await page.mouse.wheel(0, 1200);
      await page.waitForTimeout(700);

      if (pins.size > lastCount) {
        lastCount = pins.size;
        idleSince = Date.now();
        wiggles = 0;
        continue;
      }

      // Nothing new for a few seconds → do what you'd do by hand:
      // scroll up a bit, then jump to the bottom to re-trigger lazy loading.
      if (Date.now() - idleSince > 4000) {
        wiggles++;
        if (wiggles > (pins.size === 0 ? 3 : 5)) break;
        await page.mouse.wheel(0, -1500);
        await page.waitForTimeout(600);
        await page.evaluate(() =>
          window.scrollTo(0, document.documentElement.scrollHeight),
        );
        await page.waitForTimeout(2500);
        idleSince = Date.now();
      }
    }

    await page.waitForTimeout(1500); // let in-flight responses finish parsing

    // Best-effort: the "N Pins" number in the header, used only for a sanity check.
    const expected = await page
      .evaluate(() => {
        const m = (document.body.innerText || "").match(
          /(\d[\d.,]*)\s+pins?\b/i,
        );
        return m ? parseInt(m[1].replace(/[.,]/g, ""), 10) : null;
      })
      .catch(() => null);

    if (DEBUG) {
      console.log(
        `    [debug] feedResponses=${feedResponses} feedEnded=${feedEnded} pins=${pins.size} expected=${expected}`,
      );
    }

    return {
      pins,
      feedEnded,
      sections: [...sections],
      // when a board has sections the header count includes them, so skip the check
      expected: sections.size === 0 ? expected : null,
      otherPinSources: [...otherPinSources],
    };
  } finally {
    await page.close().catch(() => {});
  }
}
async function getAllBoards(context, profileUrl, tick) {
  const urlObj = new URL(profileUrl);
  const username = urlObj.pathname.split("/").filter(Boolean)[0];

  if (!username) throw Error("Missing profile");
  console.log(`\nUsername: ${username}`);
  console.log("Collecting boards...");

  const page = await context.newPage();
  try {
    await page.bringToFront();
    await page.goto(`https://www.pinterest.com/${username}/boards/`, {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });
    await page.waitForTimeout(3000);
    await page.mouse.move(640, 450);

    const boards = new Set();
    let lastSize = 0;
    let stagnant = 0;

    for (let i = 0; i < 120; i++) {
      await tick(boards.size);
      if (i) await page.mouse.wheel(0, 800);
      await page.waitForTimeout(1500);

      const found = await page.evaluate(() =>
        Array.from(document.querySelectorAll("a"))
          .map((a) => a.href)
          .filter(Boolean),
      );

      for (const url of found) {
        const clean = url.split("?")[0].replace(/\/$/, "");
        let parsed;
        try {
          parsed = new URL(clean);
        } catch {
          continue;
        }

        const segs = parsed.pathname.split("/").filter(Boolean);

        if (
          segs.length === 2 &&
          segs[0] === username &&
          !segs[1].startsWith("_") &&
          ![
            "boards",
            "pins",
            "following",
            "followers",
            "created",
            "saved",
          ].includes(segs[1]) &&
          !clean.includes("/pin/") &&
          !clean.includes("/section/") &&
          !clean.includes("/search/") &&
          !clean.includes("/explore/")
        ) {
          boards.add(clean);
        }
      }

      if (boards.size === lastSize) stagnant++;
      else stagnant = 0;
      lastSize = boards.size;

      // the boards page is finite — only stop after a long quiet stretch
      if (stagnant >= 6 && i >= 6) break;
    }

    return [...boards];
  } finally {
    await page.close().catch(() => {});
  }
}
module.exports = { loadAndScroll, getAllBoards, extractPinsFromJson };
