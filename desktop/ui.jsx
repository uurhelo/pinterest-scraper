import React, { useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
const { run, watch } = window.harbor;
function App() {
  const [s, set] = useState(),
    [input, type] = useState(""),
    [selected, choose] = useState([]),
    [q, filter] = useState(""),
    [now, time] = useState(Date.now());
  useEffect(() => {
    watch(set);
    run("state").then(set);
    let id = setInterval(() => time(Date.now()), 500);
    return () => clearInterval(id);
  }, []);
  const key = s?.boards.join(",");
  useEffect(() => {
    if (s) {
      choose(s.boards);
      filter("");
    }
  }, [key]);
  if (!s) return null;
  const list = s.boards.filter((u) =>
    decodeURIComponent(u).toLowerCase().includes(q.toLowerCase()),
  );
  const all = list.length > 0 && list.every((u) => selected.includes(u));
  const done = s.saved + s.failed + s.skipped;
  const seconds =
    Math.max(
      1,
      ((s.paused ? s.pauseAt : s.busy ? now : s.end) - s.start) / 1000,
    ) || 1;
  const eta = s.saved ? Math.ceil(((s.total - done) * seconds) / s.saved) : 0;
  const pct = s.total ? Math.round((done / s.total) * 100) : 0;
  return (
    <main className="flex flex-col h-screen gap-5 p-7">
      <header className="flex items-center gap-3">
        <span className="mark">P</span>
        <h1>Pin Harbor</h1>
        <div className="grow" />
        <button disabled={s.busy} onClick={() => run("login")}>
          Sign in to Pinterest ↗
        </button>
      </header>
      <form
        className="flex gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!s.busy && input.trim()) run("scan", input);
        }}
      >
        <input
          className="grow"
          value={input}
          onChange={(e) => type(e.target.value)}
          placeholder="Paste a Pinterest profile or board URL, or several separated by commas"
        />
        <button className="primary" disabled={s.busy || !input.trim()}>
          Scan boards
        </button>
      </form>
      <div className="grid grid-cols-[1.3fr_1fr] gap-5 min-h-0 grow">
        <section className="flex flex-col min-h-0">
          <div className="flex items-center gap-3 mb-4">
            <h2 className="grow">Boards</h2>
            <small>{selected.length} selected</small>
          </div>
          {s.boards.length ? (
            <>
              <input
                placeholder="Filter boards"
                value={q}
                onChange={(e) => filter(e.target.value)}
              />
              <label>
                <input
                  type="checkbox"
                  disabled={s.busy}
                  checked={all}
                  onChange={() =>
                    choose(
                      all
                        ? selected.filter((u) => !list.includes(u))
                        : [...new Set([...selected, ...list])],
                    )
                  }
                />
                Select visible boards ({list.length})
              </label>
              <div className="overflow-auto">
                {list.map((u) => (
                  <label key={u}>
                    <input
                      type="checkbox"
                      disabled={s.busy}
                      checked={selected.includes(u)}
                      onChange={() =>
                        choose(
                          selected.includes(u)
                            ? selected.filter((x) => x !== u)
                            : [...selected, u],
                        )
                      }
                    />
                    <span className="truncate" title={u}>
                      {decodeURIComponent(
                        new URL(u).pathname.slice(1, -1),
                      ).replaceAll("/", " / ")}
                    </span>
                  </label>
                ))}
              </div>
            </>
          ) : (
            <div className="m-auto text-center max-w-72">
              <div className="tiles">
                <i />
                <i />
                <i />
              </div>
              <h2>Choose what to save</h2>
              <p>
                Sign in using the browser window, then scan a profile to see its
                boards here.
              </p>
            </div>
          )}
        </section>
        <section className="flex flex-col min-h-0 gap-3">
          <div className="flex items-center justify-between">
            <h2>Transfer</h2>
            <strong>{pct}%</strong>
          </div>
          <div className="truncate" title={s.phase}>
            {s.paused ? "Paused" : s.phase}
          </div>
          <progress value={pct} max="100" />
          <small>
            {done} / {s.total} pins · {(s.bytes / 1048576 / seconds).toFixed(2)}{" "}
            MB/s {eta && s.busy ? " · ~" + eta + "s left" : ""}
          </small>
          <div className="grid grid-cols-3 gap-2">
            {[
              ["Saved", s.saved],
              ["Skipped", s.skipped],
              ["Failed", s.failed],
            ].map(([k, v]) => (
              <article key={k}>
                <small>{k}</small>
                <h2>{v}</h2>
              </article>
            ))}
          </div>
          <small>
            Activity · {s.reused} reused · {s.issues} warnings
          </small>
          <div
            className="grow overflow-auto text-xs break-words"
            aria-live="polite"
          >
            {s.logs.map((l, i) => (
              <p key={i}>{l}</p>
            ))}
          </div>
          {s.busy ? (
            <div className="flex gap-2">
              {s.canPause && (
                <button className="grow" onClick={() => run("pause")}>
                  {s.paused ? "Resume" : "Pause"}
                </button>
              )}
              <button className="grow" onClick={() => run("stop")}>
                Stop
              </button>
            </div>
          ) : (
            <button
              className="primary"
              disabled={!selected.length}
              onClick={() => run("download", selected)}
            >
              Download selected ({selected.length})
            </button>
          )}
        </section>
      </div>
      <footer className="flex items-center gap-3">
        <div className="grow min-w-0">
          <small>Save location</small>
          <div className="truncate" title={s.root}>
            {s.root}
          </div>
        </div>
        <button disabled={s.busy} onClick={() => run("folder")}>
          Change
        </button>
        <button onClick={() => run("open")}>Open folder ↗</button>
      </footer>
    </main>
  );
}
createRoot(document.getElementById("root")).render(<App />);
