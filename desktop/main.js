const { app, BrowserWindow, ipcMain, dialog, shell } = require("electron");
const path = require("node:path"),
  fs = require("node:fs"),
  { setTimeout: wait } = require("node:timers/promises");
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(
  app.isPackaged ? process.resourcesPath : __dirname,
  "browsers",
);
const { chromium } = require("playwright");
const { Library, parse } = require("./library");
const { loadAndScroll, getAllBoards } = require("./collector");
const smoke = process.argv.includes("--self-test");
if (smoke)
  app.setPath(
    "userData",
    fs.mkdtempSync(path.join(app.getPath("temp"), "harbor-")),
  );
const config = path.join(app.getPath("userData"), "session.json");
let win,
  ctx,
  job,
  closing = false;
let settings = {};
try {
  settings = JSON.parse(fs.readFileSync(config));
} catch {}
const counters = {
  saved: 0,
  skipped: 0,
  failed: 0,
  reused: 0,
  total: 0,
  bytes: 0,
  issues: 0,
};
const s = {
  root: smoke
    ? app.getPath("userData")
    : settings.root || app.getPath("downloads"),
  boards: settings.boards || [],
  busy: false,
  paused: false,
  phase: "Ready",
  logs: [],
  ...counters,
};
function emit(patch = {}) {
  Object.assign(s, patch);
  if (win && !win.isDestroyed()) win.webContents.send("state", s);
}
function log(message) {
  s.logs = [message, ...s.logs].slice(0, 80);
  emit();
}
function issue(message) {
  s.issues++;
  log(message);
}
function persist() {
  fs.writeFileSync(config, JSON.stringify({ root: s.root, boards: s.boards }));
}
async function browser() {
  if (ctx) return ctx;
  const c = await chromium.launchPersistentContext(
    path.join(app.getPath("userData"), "browser"),
    { headless: false, viewport: { width: 1280, height: 900 } },
  );
  c.on("close", () => {
    if (ctx === c) ctx = null;
  });
  ctx = c;
  if (smoke) {
    await c.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.includes("BoardFeedResource"))
        return route.fulfill({
          json: {
            resource_response: {
              bookmark: "-end-",
              data: [
                {
                  id: "42",
                  images: { orig: { url: "https://i.pinimg.com/test.jpg" } },
                },
              ],
            },
          },
        });
      if (url.pathname.includes("BoardSectionsResource"))
        return route.fulfill({ json: { resource_response: { data: [] } } });
      return route.fulfill({
        contentType: "text/html",
        body: '<a href="/demo/landscapes/">Landscapes</a><script>fetch("/resource/BoardFeedResource/");fetch("/resource/BoardSectionsResource/")</script>',
      });
    });
  }
  return c;
}
async function gate() {
  while (s.paused) await wait(150);
  job.signal.throwIfAborted();
}
async function board(lib, url, label) {
  const { parts } = parse(url),
    name = parts
      .slice(1)
      .filter((_, i) => i !== 1)
      .join(" / ");
  const dir = path.join(
    s.root,
    parts[0],
    parts[1],
    ...(parts.length === 4 ? [parts[3]] : []),
  );
  const phase = label + " · " + name;
  emit({ phase: phase + " · Scanning" });
  const pins = new Map(),
    sections = new Set();
  let complete = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    await gate();
    try {
      const r = await loadAndScroll(await browser(), url, {
        wantSections: parts.length === 2,
        tick: async (n) => {
          await gate();
          emit({ phase: phase + " · " + n + " pins found" });
        },
      });
      for (const [id, image] of r.pins) pins.set(id, image);
      for (const slug of r.sections) sections.add(slug);
      complete =
        (r.feedEnded || (!!r.expected && pins.size >= r.expected)) &&
        (!r.expected || pins.size >= r.expected * 0.9);
      if (complete || sections.size) break;
    } catch (e) {
      await gate();
      log(name + " · " + e.message);
      if (/login/i.test(e.message)) throw e;
    }
  }
  await gate();
  if (!pins.size && !sections.size)
    throw Error("No pins found. Check sign-in and board access.");
  if (!complete && !sections.size)
    issue(
      name + " · Could not confirm the end of the board. Run again to check.",
    );
  emit({ phase: phase + " · Checking files" });
  const local = await lib.index(dir, log, gate);
  const queue = [...pins].filter(([id]) => !local.has(id));
  s.total += pins.size;
  s.skipped += pins.size - queue.length;
  emit({ phase: phase + " · Downloading" });
  let cursor = 0;
  async function worker() {
    while (cursor < queue.length) {
      await gate();
      if (cursor >= queue.length) return;
      const [id, image] = queue[cursor++];
      for (let i = 0; i < 3; i++) {
        await gate();
        try {
          const result = await lib.save(
            dir,
            id,
            image,
            job.signal,
            smoke
              ? async () =>
                  require("sharp")({
                    create: {
                      width: 4,
                      height: 4,
                      channels: 3,
                      background: "red",
                    },
                  })
                    .jpeg()
                    .toBuffer()
              : undefined,
          );
          s.bytes += result.bytes;
          s.saved++;
          if (result.reused) s.reused++;
          emit();
          break;
        } catch (e) {
          await gate();
          if (i === 2) {
            s.failed++;
            log(name + " · " + id + " · " + e.message);
          } else await wait(600 * 2 ** i);
        }
      }
    }
  }
  const results = await Promise.allSettled(Array.from({ length: 5 }, worker));
  for (const r of results) if (r.status === "rejected") throw r.reason;
  log(name + " · " + pins.size + " pins checked");
  for (const slug of sections) {
    await gate();
    try {
      await board(
        lib,
        parse(url + "section/" + encodeURIComponent(slug) + "/").url,
        label,
      );
    } catch (e) {
      await gate();
      issue(slug + " · " + e.message);
    }
  }
}
async function run(action, arg) {
  if (action === "state") return s;
  if (action === "open") return shell.openPath(s.root);
  if (action === "stop" && job) {
    job.abort();
    emit({ paused: false, phase: "Stopping…" });
    await ctx?.close().catch(() => {});
    return;
  }
  if (action === "pause" && s.busy && s.canPause) {
    if (s.paused) s.start += Date.now() - s.pauseAt;
    else s.pauseAt = Date.now();
    emit({ paused: !s.paused });
    return;
  }
  if (s.busy) return;
  if (action === "folder") {
    const r = await dialog.showOpenDialog(win, {
      properties: ["openDirectory", "createDirectory"],
    });
    if (!r.canceled) {
      emit({ root: r.filePaths[0] });
      persist();
    }
    return;
  }
  if (!["login", "scan", "download"].includes(action)) return;
  job = new AbortController();
  emit({
    busy: true,
    canPause: action === "download",
    phase: "Preparing…",
    ...counters,
    start: Date.now(),
    logs: [],
  });
  let lib;
  try {
    if (action === "login") {
      const c = await browser();
      const page = c.pages()[0] || (await c.newPage());
      await page.bringToFront();
      await page.goto("https://www.pinterest.com/", {
        waitUntil: "domcontentloaded",
      });
      emit({ phase: "Sign in in Chromium, then return here" });
    } else if (action === "scan") {
      const found = new Set();
      for (const input of arg.split(/[,\s]+/).filter(Boolean)) {
        const { url, parts } = parse(input);
        if (parts.length > 1) found.add(url);
        else {
          emit({ phase: "Finding boards…" });
          for (const link of await getAllBoards(
            await browser(),
            url,
            async (n) => {
              await gate();
              emit({ phase: n + " boards found" });
            },
          )) {
            try {
              found.add(parse(link).url);
            } catch (e) {
              log(e.message);
            }
          }
        }
      }
      await gate();
      if (!found.size)
        throw Error("No boards found. Check your URL and sign-in.");
      emit({ boards: [...found], phase: found.size + " boards ready" });
      persist();
    } else {
      lib = new Library(s.root);
      for (const [i, url] of arg.entries()) {
        await gate();
        if (!s.boards.includes(url)) throw Error("Scan this board first");
        try {
          await board(lib, url, i + 1 + " of " + arg.length);
        } catch (e) {
          await gate();
          issue(url + " · " + e.message);
        }
      }
      emit({
        phase: s.failed || s.issues ? "Finished with warnings" : "Finished",
      });
    }
  } catch (e) {
    if (job.signal.aborted) emit({ phase: "Stopped · Run again to resume" });
    else {
      issue(e.message);
      emit({ phase: "Needs attention" });
    }
  } finally {
    lib?.close();
    job = null;
    emit({ busy: false, paused: false, canPause: false, end: Date.now() });
  }
  return s;
}
ipcMain.handle("run", (_, action, arg) => run(action, arg));
if (!app.requestSingleInstanceLock()) app.quit();
else
  app
    .whenReady()
    .then(async () => {
      win = new BrowserWindow({
        width: 1100,
        height: 770,
        minWidth: 850,
        minHeight: 650,
        backgroundColor: "#13151a",
        autoHideMenuBar: true,
        webPreferences: {
          preload: path.join(__dirname, "preload.js"),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.on("will-navigate", (e) => e.preventDefault());
      win.on("close", (e) => {
        if (closing) return;
        e.preventDefault();
        if (
          s.busy &&
          dialog.showMessageBoxSync(win, {
            message: "Stop this run and close?",
            buttons: ["Keep running", "Stop and close"],
            cancelId: 0,
          }) !== 1
        )
          return;
        closing = true;
        job?.abort();
        s.paused = false;
        Promise.resolve(ctx?.close())
          .catch(() => {})
          .finally(() => app.quit());
      });
      await win.loadFile("index.html");
      if (smoke) {
        try {
          if (
            !(await win.webContents.executeJavaScript(
              'document.querySelector("main")?.innerText',
            ))
          )
            throw Error("UI failed");
          await run("scan", "pinterest.com/demo/");
          if (s.boards.length !== 1) throw Error("Profile scan failed");
          await run("download", s.boards);
          if (s.saved !== 1) throw Error("Save failed");
          await run("download", s.boards);
          if (s.skipped !== 1) throw Error("Resume failed");
          await ctx.close();
          console.log("SELF TEST PASSED");
          app.exit(0);
        } catch (e) {
          console.error(e, s.logs);
          app.exit(1);
        }
      }
    })
    .catch((e) => {
      console.error(e);
      app.exit(1);
    });
