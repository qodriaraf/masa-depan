/* Lapisan penyimpanan untuk versi publik.
   Aplikasi aslinya ditulis untuk API db artifact Claude (doc/collection/onSnapshot).
   File ini menyediakan API yang sama di atas Supabase, lewat window.claude.use(),
   sehingga kode aplikasi hampir tidak perlu diubah. */
(function () {
  "use strict";
  const cfg = window.MDQ_CONFIG || {};
  const configured = !!(cfg.supabaseUrl && cfg.supabaseAnonKey && window.supabase);
  const sb = configured ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true } }) : null;
  window.MDQ_SB = sb;

  let session = null;
  const ready = (async () => {
    if (!sb) return null;
    const { data } = await sb.auth.getSession();
    session = data.session;
    if (!session && !/\/masuk/.test(location.pathname)) {
      location.replace("masuk?next=app");
      return new Promise(() => {}); // tahan aplikasi sampai pindah halaman
    }
    sb.auth.onAuthStateChange((ev, s) => {
      session = s;
      if (ev === "SIGNED_OUT" && !/\/masuk/.test(location.pathname)) location.replace("masuk");
    });
    return session;
  })();
  const uid = () => (session && session.user ? session.user.id : null);

  /* ---------- jalur ---------- */
  const segs = (p) => String(p).split("/").filter(Boolean);
  function scopeOf(path) {
    const s = segs(path);
    if (s[0] === "data" && s[1] === "users" && s[2]) return "u:" + s[2];
    if (s[0] === "books" && s[1]) return "b:" + s[1];
    throw Object.assign(new Error("jalur tidak dikenal: " + path), { code: "invalid_argument" });
  }
  const collOf = (path) => segs(path).slice(0, -1).join("/");
  const idOf = (path) => segs(path).slice(-1)[0];
  const newId = () => (crypto.randomUUID ? crypto.randomUUID() : "x" + Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/-/g, "");
  const toErr = (e) => {
    if (e && e.code && /^(invalid_argument|unavailable|quota_exceeded|resource_exhausted)$/.test(e.code)) return e;
    const msg = (e && (e.message || e.error_description)) || "error";
    const code = /row-level security|permission|violates|not allowed|JWT/i.test(msg) ? "invalid_argument" : /fetch|network|timeout/i.test(msg) ? "unavailable" : "unavailable";
    return { code, message: msg };
  };

  /* ---------- cache lokal + pendengar ---------- */
  const cache = new Map(); // path -> data
  const docListeners = new Map(); // path -> Set(fn)
  const collListeners = new Map(); // coll -> Set(fn)
  const loadedColls = new Set();
  const loadedDocs = new Set();

  const snapDoc = (path, pending) => {
    const has = cache.has(path);
    const d = has ? Object.freeze({ ...cache.get(path) }) : undefined;
    return { id: idOf(path), exists: has, data: () => d, metadata: { fromCache: false, hasPendingWrites: !!pending } };
  };
  const snapColl = (coll, pending) => {
    const docs = [];
    for (const [p] of cache) if (collOf(p) === coll) docs.push(snapDoc(p, pending));
    docs.sort((a, b) => (a.id < b.id ? -1 : 1));
    return { docs, size: docs.length, empty: !docs.length, docChanges: () => docs.map((d, i) => ({ type: "added", doc: d, oldIndex: -1, newIndex: i })), metadata: { fromCache: false, hasPendingWrites: !!pending } };
  };
  function notify(path, pending) {
    (docListeners.get(path) || []).forEach((fn) => { try { fn(snapDoc(path, pending)); } catch (e) { console.error(e); } });
    const c = collOf(path);
    if (loadedColls.has(c)) (collListeners.get(c) || []).forEach((fn) => { try { fn(snapColl(c, pending)); } catch (e) { console.error(e); } });
  }

  /* ---------- realtime ---------- */
  let channel = null;
  function ensureRealtime() {
    if (channel || !sb) return;
    channel = sb.channel("docs-" + uid())
      .on("postgres_changes", { event: "*", schema: "public", table: "docs" }, (pl) => {
        if (pl.eventType === "DELETE") {
          const p = pl.old && pl.old.path; if (!p) return;
          if (cache.has(p)) { cache.delete(p); notify(p); }
        } else {
          const r = pl.new; if (!r || !r.path) return;
          if (!loadedColls.has(r.coll) && !loadedDocs.has(r.path)) return;
          cache.set(r.path, r.data || {}); notify(r.path);
        }
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "books" }, () => refreshBooks())
      .on("postgres_changes", { event: "*", schema: "public", table: "book_members" }, () => refreshBooks())
      .subscribe();
  }

  /* ---------- buku bersama (koleksi khusus "books") ---------- */
  const booksListeners = new Set();
  let booksCache = [];
  async function refreshBooks() {
    const { data, error } = await sb.from("books").select("id,name,owner,created_at").order("created_at");
    if (error) return;
    booksCache = data || [];
    const docs = booksCache.map((b) => { const d = Object.freeze({ name: b.name, createdBy: b.owner }); return { id: b.id, exists: true, data: () => d, metadata: { fromCache: false, hasPendingWrites: false } }; });
    const snap = { docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: { fromCache: false, hasPendingWrites: false } };
    booksListeners.forEach((fn) => { try { fn(snap); } catch (e) { console.error(e); } });
  }

  /* ---------- operasi dokumen ---------- */
  async function getDoc(path) {
    await ready;
    const { data, error } = await sb.from("docs").select("data").eq("path", path).maybeSingle();
    if (error) throw toErr(error);
    if (data) cache.set(path, data.data || {}); else cache.delete(path);
    loadedDocs.add(path);
    return snapDoc(path);
  }
  async function ensureBookRow(path, body) {
    const s = segs(path);
    if (s[0] !== "books" || s.length !== 2) return;
    const id = s[1];
    const { data } = await sb.from("books").select("id,owner").eq("id", id).maybeSingle();
    if (!data) {
      const { error } = await sb.from("books").insert({ id, name: String(body.name || "Buku bersama").slice(0, 60) });
      if (error) throw toErr(error);
      refreshBooks();
    } else if (data.owner === uid() && body.name) {
      await sb.from("books").update({ name: String(body.name).slice(0, 60) }).eq("id", id);
    }
  }
  async function setDoc(path, body) {
    await ready;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw { code: "invalid_argument", message: "body must be an object" };
    const prev = cache.has(path) ? cache.get(path) : undefined;
    cache.set(path, JSON.parse(JSON.stringify(body))); notify(path, true);
    try {
      await ensureBookRow(path, body);
      const { error } = await sb.from("docs").upsert({ path, coll: collOf(path), scope: scopeOf(path), data: body, updated_by: uid(), updated_at: new Date().toISOString() });
      if (error) throw toErr(error);
      notify(path, false);
    } catch (e) {
      if (prev === undefined) cache.delete(path); else cache.set(path, prev);
      notify(path, false);
      throw toErr(e);
    }
  }
  async function deleteDoc(path) {
    await ready;
    const prev = cache.get(path);
    cache.delete(path); notify(path, true);
    const { error } = await sb.from("docs").delete().eq("path", path);
    if (error) { if (prev !== undefined) { cache.set(path, prev); notify(path); } throw toErr(error); }
  }

  function docRef(path) {
    return {
      id: idOf(path), path,
      get: () => getDoc(path),
      set: (d) => setDoc(path, d),
      update: async (d) => { const s = await getDoc(path); if (!s.exists) throw { code: "invalid_argument", message: "no document" }; return setDoc(path, Object.assign({}, s.data(), d)); },
      delete: () => deleteDoc(path),
      collection: (name) => collRef(path + "/" + name),
      onSnapshot(next, err) {
        let live = true;
        if (!docListeners.has(path)) docListeners.set(path, new Set());
        docListeners.get(path).add(next);
        (async () => { try { await getDoc(path); ensureRealtime(); if (live) next(snapDoc(path)); } catch (e) { if (live && err) err(toErr(e)); } })();
        return () => { live = false; const s = docListeners.get(path); if (s) s.delete(next); };
      },
    };
  }
  function collRef(coll) {
    const q = {
      path: coll,
      doc: (id) => docRef(coll + "/" + (id || newId())),
      add: async (d) => { const r = docRef(coll + "/" + newId()); await r.set(d); return r; },
      where: () => q, orderBy: () => q, limit: () => q,
      async get() {
        await ready;
        if (coll === "books") { await refreshBooks(); return { docs: booksCache.map((b) => ({ id: b.id, exists: true, data: () => ({ name: b.name, createdBy: b.owner }) })), size: booksCache.length, empty: !booksCache.length }; }
        const { data, error } = await sb.from("docs").select("path,data").eq("coll", coll).limit(5000);
        if (error) throw toErr(error);
        for (const p of [...cache.keys()]) if (collOf(p) === coll) cache.delete(p);
        for (const r of data || []) cache.set(r.path, r.data || {});
        loadedColls.add(coll);
        return snapColl(coll);
      },
      onSnapshot(next, err) {
        let live = true;
        if (coll === "books") {
          booksListeners.add(next);
          (async () => { await ready; ensureRealtime(); await refreshBooks(); })();
          return () => { booksListeners.delete(next); };
        }
        if (!collListeners.has(coll)) collListeners.set(coll, new Set());
        collListeners.get(coll).add(next);
        (async () => { try { await q.get(); ensureRealtime(); if (live) next(snapColl(coll)); } catch (e) { if (live && err) err(toErr(e)); } })();
        return () => { live = false; const s = collListeners.get(coll); if (s) s.delete(next); };
      },
    };
    return q;
  }
  const db = { doc: (p) => docRef(p), collection: (p) => collRef(p) };

  /* ---------- pengguna ---------- */
  const user = {
    id: async () => { await ready; return uid(); },
    me: async () => { await ready; return { id: uid(), name: (session.user.user_metadata || {}).name || "", email: session.user.email }; },
    isOwner: async () => true,
    canEdit: async () => true,
    can: async () => true,
    async profiles(ids) {
      await ready;
      const out = {};
      const list = [...new Set(ids)].filter(Boolean);
      if (!list.length) return out;
      const { data } = await sb.from("profiles").select("id,name").in("id", list);
      for (const r of data || []) out[r.id] = { id: r.id, name: r.name || "" };
      return out;
    },
  };

  /* ---------- unduhan ---------- */
  const downloads = {
    async save({ filename, data }) {
      const blob = data instanceof Blob ? data : new Blob([data], { type: /\.csv$/i.test(filename) ? "text/csv;charset=utf-8" : "application/octet-stream" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    },
  };

  /* ---------- anggota & undangan (dipakai UI buku bersama) ---------- */
  window.mdq = {
    configured,
    ready,
    email: () => (session && session.user ? session.user.email : ""),
    name: () => (session && session.user && session.user.user_metadata ? session.user.user_metadata.name || "" : ""),
    async signOut() { if (sb) await sb.auth.signOut(); location.replace("masuk"); },
    async members(bookId) {
      await ready;
      const { data: m, error } = await sb.from("book_members").select("user_id,role").eq("book_id", bookId);
      if (error) throw toErr(error);
      const prof = await user.profiles((m || []).map((x) => x.user_id));
      const { data: inv } = await sb.from("book_invites").select("email,created_at").eq("book_id", bookId);
      const { data: b } = await sb.from("books").select("owner").eq("id", bookId).maybeSingle();
      return { owner: b ? b.owner : null, members: (m || []).map((x) => ({ id: x.user_id, role: x.role, name: (prof[x.user_id] || {}).name || "" })), invites: inv || [] };
    },
    async invite(bookId, email) {
      await ready;
      const e = String(email || "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw { code: "invalid_argument", message: "Email tidak valid." };
      const { error } = await sb.from("book_invites").insert({ book_id: bookId, email: e });
      if (error && !/duplicate/i.test(error.message)) throw toErr(error);
    },
    async cancelInvite(bookId, email) { await ready; await sb.from("book_invites").delete().eq("book_id", bookId).eq("email", email); },
    async removeMember(bookId, userId) { await ready; const { error } = await sb.from("book_members").delete().eq("book_id", bookId).eq("user_id", userId); if (error) throw toErr(error); refreshBooks(); },
    async myInvites() {
      await ready;
      const e = (session.user.email || "").toLowerCase();
      const { data } = await sb.from("book_invites").select("book_id,email").eq("email", e);
      if (!data || !data.length) return [];
      const { data: names } = await sb.rpc("invite_book_names", { ids: data.map((d) => d.book_id) });
      const map = {}; for (const r of names || []) map[r.id] = r.name;
      return data.map((d) => ({ bookId: d.book_id, name: map[d.book_id] || "Buku bersama" }));
    },
    async accept(bookId) { await ready; const { error } = await sb.rpc("accept_invite", { b: bookId }); if (error) throw toErr(error); await refreshBooks(); },
    async decline(bookId) { await ready; await sb.from("book_invites").delete().eq("book_id", bookId).eq("email", (session.user.email || "").toLowerCase()); },
    async deleteBook(bookId) { await ready; const { error } = await sb.from("books").delete().eq("id", bookId); if (error) throw toErr(error); await refreshBooks(); },
  };

  /* ---------- pintu masuk yang dipakai aplikasi ---------- */
  window.claude = {
    async use(name) {
      if (!sb) return null;
      await ready;
      if (name === "db") return db;
      if (name === "user") return user;
      if (name === "downloads") return downloads;
      return null;
    },
  };
})();
