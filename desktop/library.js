const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const sharp = require("sharp");
function parse(input) {
  const url = new URL(/^https?:\/\//i.test(input) ? input : "https://" + input);
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (
    !/^(www\.|[a-z]{2}\.)?pinterest\.com$/i.test(url.hostname) ||
    url.port ||
    url.username ||
    !parts.length ||
    parts.some((p) =>
      /[<>:"/\\|?*\x00-\x1f]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(
        p,
      ),
    ) ||
    /^(pin|search|ideas|explore|settings|login)$/i.test(parts[0])
  )
    throw Error("Use a pinterest.com profile or board address");
  if (parts.length === 2 && ["boards", "_saved", "saved"].includes(parts[1]))
    parts.pop();
  if (parts.length > 2 && !(parts.length === 4 && parts[2] === "section"))
    throw Error("Unsupported board address");
  return {
    url:
      "https://www.pinterest.com/" +
      parts.map(encodeURIComponent).join("/") +
      "/",
    parts,
  };
}
async function inspect(data) {
  const im = sharp(data, {
    failOn: "warning",
    limitInputPixels: 80000000,
    animated: true,
  });
  const { format, width, height } = await im.metadata();
  if (
    !["jpeg", "png", "gif", "webp", "avif", "heif"].includes(format) ||
    !width ||
    !height
  )
    throw Error("Invalid image");
  await im.resize(1, 1).raw().toBuffer();
  return {
    hash: crypto.createHash("sha256").update(data).digest("hex"),
    ext: format === "jpeg" ? "jpg" : format === "heif" ? "avif" : format,
  };
}
async function fetchImage(url, signal) {
  for (let i = 0; i < 5; i++) {
    const u = new URL(url);
    if (
      u.protocol !== "https:" ||
      !u.hostname.endsWith(".pinimg.com") ||
      u.port
    )
      throw Error("Unexpected image host");
    const res = await fetch(u, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      redirect: "manual",
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      url = new URL(res.headers.get("location"), u).href;
      continue;
    }
    if (res.status !== 200) {
      await res.body?.cancel();
      throw Error("Image HTTP " + res.status);
    }
    const chunks = [];
    let n = 0;
    for await (const chunk of res.body) {
      n += chunk.length;
      if (n > 64000000) throw Error("Image exceeds 64 MB");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  throw Error("Too many redirects");
}
class Library {
  constructor(root) {
    this.root = root;
    this.db = new DatabaseSync(path.join(root, ".pinharbor.sqlite"));
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS files(file TEXT PRIMARY KEY,id TEXT,hash TEXT,size INTEGER,mtime REAL,url TEXT);CREATE INDEX IF NOT EXISTS hashes ON files(hash);CREATE INDEX IF NOT EXISTS pins ON files(id)",
    );
  }
  record(file, id, hash, url) {
    const st = fs.statSync(file);
    this.db
      .prepare("INSERT OR REPLACE INTO files VALUES(?,?,?,?,?,?)")
      .run(file, id, hash, st.size, st.mtimeMs, url || "");
  }
  valid(row) {
    try {
      const st = fs.statSync(row.file);
      return st.size === row.size && st.mtimeMs === row.mtime;
    } catch {
      return false;
    }
  }
  async index(dir, log, tick) {
    fs.mkdirSync(dir, { recursive: true });
    let meta = new Map();
    const source = path.join(dir, "metadata.json");
    if (fs.existsSync(source))
      try {
        meta = new Map(
          JSON.parse(fs.readFileSync(source, "utf8")).map((m) => [
            m.filename,
            m.imgUrl,
          ]),
        );
      } catch (e) {
        log("Metadata: " + e.message);
      }
    const found = new Set();
    for (const name of fs.readdirSync(dir)) {
      const m = /^pin_(\d+)\.(jpe?g|webp|png|gif|avif)$/i.exec(name);
      if (!m) continue;
      await tick();
      const file = path.join(dir, name);
      const row = this.db.prepare("SELECT * FROM files WHERE file=?").get(file);
      if (!row || !this.valid(row)) {
        try {
          const { hash } = await inspect(await fs.promises.readFile(file));
          this.record(file, m[1], hash, meta.get(name));
        } catch (e) {
          log(name + " needs repair: " + e.message);
          continue;
        }
      }
      found.add(m[1]);
    }
    return found;
  }
  async save(dir, id, url, signal, download = fetchImage) {
    if (!/^\d+$/.test(id)) throw Error("Invalid pin ID");
    const match = (key, value) =>
      this.db
        .prepare("SELECT * FROM files WHERE " + key + "=?")
        .all(value)
        .find((row) => this.valid(row));
    let src = match("id", id),
      data,
      hash,
      ext;
    if (src) {
      hash = src.hash;
      ext = path.extname(src.file).slice(1);
    } else {
      data = await download(url, signal);
      ({ hash, ext } = await inspect(data));
      src = match("hash", hash);
    }
    signal.throwIfAborted();
    const file = path.join(dir, "pin_" + id + "." + ext),
      tmp = file + "." + crypto.randomUUID() + ".part";
    try {
      if (src) {
        try {
          fs.linkSync(src.file, tmp);
        } catch {
          fs.copyFileSync(src.file, tmp, fs.constants.COPYFILE_EXCL);
        }
      } else fs.writeFileSync(tmp, data, { flag: "wx" });
      if (fs.existsSync(file))
        fs.renameSync(file, file + "." + crypto.randomUUID() + ".bak");
      fs.renameSync(tmp, file);
      this.record(file, id, hash, url);
      return { bytes: data?.length || 0, reused: !!src };
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  close() {
    this.db.close();
  }
}
module.exports = { Library, parse, inspect };
