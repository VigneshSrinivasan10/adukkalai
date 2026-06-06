/* ===== Adukkalai — app logic (local-only, PouchDB/IndexedDB) ===== */
(function () {
  "use strict";

  // ---------- tiny helpers ----------
  const $ = (id) => document.getElementById(id);
  const el = (sel, root = document) => root.querySelector(sel);
  const fmt = (n, d = 0) => {
    const v = Math.round(n * 10 ** d) / 10 ** d;
    return d === 0 ? v.toLocaleString() : v.toFixed(d);
  };
  const todayStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const niceDate = () =>
    new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

  let toastTimer;
  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 1900);
  }

  // ---------- storage (PouchDB, local IndexedDB) ----------
  let db = null;
  try {
    db = new PouchDB("adukkalai"); // local-only; no remote sync configured
  } catch (e) {
    console.warn("PouchDB unavailable, running in-memory:", e);
  }
  const mem = []; // fallback store if db is null

  async function dbPut(doc) {
    if (!db) { mem.push(doc); return doc; }
    try {
      const res = await db.put(doc);
      doc._rev = res.rev;
      return doc;
    } catch (e) { console.error("put failed", e); toast("Couldn’t save — storage error"); }
  }
  async function dbRemove(doc) {
    if (!db) { const i = mem.indexOf(doc); if (i > -1) mem.splice(i, 1); return; }
    try { await db.remove(doc); } catch (e) { console.error("remove failed", e); }
  }
  async function dbByPrefix(prefix) {
    if (!db) return mem.filter((d) => d._id && d._id.startsWith(prefix));
    const res = await db.allDocs({ include_docs: true, startkey: prefix, endkey: prefix + "\uffff" });
    return res.rows.map((r) => r.doc);
  }

  // ---------- state ----------
  let BUILTIN = [];          // from data/ingredients.json
  let CUSTOM = [];           // saved custom ingredients (docs)
  let dish = [];             // [{name, custom, kcal, p, c, f, g}]  (kcal/p/c/f per 100 g)
  let mode = "share";
  let pendingCustomName = "";

  // ---------- search / library ----------
  function library() {
    const custom = CUSTOM.map((d) => ({ name: d.name, cat: "Custom", kcal: d.kcal, p: d.p, c: d.c, f: d.f }));
    return [...custom, ...BUILTIN];
  }

  function renderResults(q) {
    const box = $("results");
    q = q.trim().toLowerCase();
    if (!q) { box.classList.remove("open"); box.innerHTML = ""; return; }
    const hits = library()
      .filter((i) => i.name.toLowerCase().includes(q) || i.cat.toLowerCase().includes(q))
      .slice(0, 30);

    let html = hits
      .map(
        (i) => `<div class="res-item" data-name="${encodeURIComponent(i.name)}">
          <div><div class="res-name">${i.name}</div><div class="res-cat">${i.cat}</div></div>
          <div class="res-kcal">${i.kcal} kcal/100g</div></div>`
      )
      .join("");
    html += `<div class="res-item res-add" data-add="1">
        <div class="res-name res-add-custom">＋ Add “${q}” as a custom ingredient</div>
        <div class="res-cat">set your own values</div></div>`;
    box.innerHTML = html;
    box.classList.add("open");
  }

  function addToDish(name) {
    const found = library().find((i) => i.name === name);
    if (!found) return;
    dish.push({ name: found.name, custom: found.cat === "Custom", kcal: found.kcal, p: found.p, c: found.c, f: found.f, g: 100 });
    $("search").value = "";
    $("results").classList.remove("open");
    renderDish();
    // focus the gram input of the row just added
    const inputs = document.querySelectorAll(".g-input");
    if (inputs.length) inputs[inputs.length - 1].focus();
  }

  // ---------- dish totals ----------
  function dishTotals() {
    return dish.reduce(
      (a, it) => {
        const k = (it.g || 0) / 100;
        a.kcal += it.kcal * k; a.p += it.p * k; a.c += it.c * k; a.f += it.f * k; a.g += it.g || 0;
        return a;
      },
      { kcal: 0, p: 0, c: 0, f: 0, g: 0 }
    );
  }

  function renderDish() {
    const box = $("items");
    if (!dish.length) {
      box.innerHTML = `<div class="empty">Nothing in the pot yet — search above to add ingredients.</div>`;
    } else {
      box.innerHTML = dish
        .map((it, idx) => {
          const kcal = (it.kcal * (it.g || 0)) / 100;
          return `<div class="item">
            <div class="item-name">${it.name}${it.custom ? " <small>custom</small>" : ""}</div>
            <div><input class="g-input" type="number" min="0" step="1" value="${it.g}" data-i="${idx}" /></div>
            <div class="item-kcal">${fmt(kcal)}</div>
            <button class="del" data-del="${idx}" title="remove">×</button>
          </div>`;
        })
        .join("");
    }
    const t = dishTotals();
    $("dishKcal").innerHTML = `${fmt(t.kcal)} <span>kcal in the pot</span>`;
    $("dishWeight").textContent = `${fmt(t.g)} g total`;
    $("dishMacros").innerHTML =
      `<div><b>${fmt(t.p, 1)} g</b> protein</div><div><b>${fmt(t.c, 1)} g</b> carbs</div><div><b>${fmt(t.f, 1)} g</b> fat</div>`;
    renderEaten();
  }

  // ---------- portion fraction ----------
  function fraction() {
    if (mode === "share") return (+$("shareSlider").value || 0) / 100;
    if (mode === "servings") {
      const tot = +$("servTotal").value || 0;
      const ate = +$("servAte").value || 0;
      return tot > 0 ? ate / tot : 0;
    }
    if (mode === "weight") {
      const tot = +$("wTotal").value || 0;
      const por = +$("wPortion").value || 0;
      return tot > 0 ? por / tot : 0;
    }
    return 0;
  }

  function renderEaten() {
    const t = dishTotals();
    const f = fraction();
    const e = { kcal: t.kcal * f, p: t.p * f, c: t.c * f, f: t.f * f };
    $("eatenKcal").innerHTML = `${fmt(e.kcal)}<span> kcal</span>`;
    $("eatenMacros").innerHTML = `<b>${fmt(e.p, 1)} g</b> P · <b>${fmt(e.c, 1)} g</b> C · <b>${fmt(e.f, 1)} g</b> F`;
    $("logMeal").disabled = !(dish.length && f > 0 && e.kcal > 0);
    // slider fill
    const s = $("shareSlider");
    s.style.setProperty("--fill", s.value + "%");
    $("shareOut").textContent = s.value + "%";
  }

  // ---------- recipes ----------
  async function loadRecipes() {
    const recs = (await dbByPrefix("rec_")).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const wrap = $("recipesWrap");
    const box = $("recipes");
    if (!recs.length) { wrap.style.display = "none"; return; }
    wrap.style.display = "block";
    box.innerHTML = recs
      .map(
        (r) => `<span class="recipe-pill">${r.name}
          <button class="load" data-load="${r._id}">load</button>
          <button class="rm" data-rmrec="${r._id}" title="delete">×</button></span>`
      )
      .join("");
    box._recs = recs;
  }

  async function saveRecipe() {
    if (!dish.length) return toast("Add ingredients first");
    const name = prompt("Save this dish as:", $("mealName").value || "My dish");
    if (!name) return;
    await dbPut({
      _id: "rec_" + Date.now(),
      type: "recipe",
      name: name.trim(),
      items: dish.map((d) => ({ name: d.name, custom: d.custom, kcal: d.kcal, p: d.p, c: d.c, f: d.f, g: d.g })),
      createdAt: Date.now(),
    });
    await loadRecipes();
    toast("Recipe saved");
  }

  async function loadRecipe(id) {
    const recs = $("recipes")._recs || [];
    const r = recs.find((x) => x._id === id);
    if (!r) return;
    dish = r.items.map((it) => ({ ...it }));
    if (!$("mealName").value) $("mealName").value = r.name;
    renderDish();
    window.scrollTo({ top: 0, behavior: "smooth" });
    toast(`Loaded “${r.name}”`);
  }

  // ---------- meal log ----------
  async function loadLog() {
    $("todayDate").textContent = niceDate();
    const meals = (await dbByPrefix("meal_" + todayStr())).sort((a, b) => (a.ts || 0) - (b.ts || 0));
    const box = $("log");
    if (!meals.length) {
      box.innerHTML = `<div class="empty">No meals logged today yet.</div>`;
    } else {
      box.innerHTML = meals
        .map((m) => {
          const tm = new Date(m.ts).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
          return `<div class="log-item">
            <div><div class="ln">${m.name || "Meal"}</div><div class="lt">${tm} · ${Math.round((m.frac || 0) * 100)}% of dish</div></div>
            <div class="lk">${fmt(m.kcal)} kcal</div>
            <button class="del" data-delmeal="${m._id}" title="remove">×</button></div>`;
        })
        .join("");
    }
    const total = meals.reduce((a, m) => a + (m.kcal || 0), 0);
    $("dayTotal").textContent = `${fmt(total)} kcal`;
    box._meals = meals;
  }

  async function logMeal() {
    const t = dishTotals();
    const f = fraction();
    const e = { kcal: t.kcal * f, p: t.p * f, c: t.c * f, ff: t.f * f };
    if (!(e.kcal > 0)) return;
    const ts = Date.now();
    await dbPut({
      _id: "meal_" + todayStr() + "_" + ts,
      type: "meal",
      date: todayStr(),
      name: ($("mealName").value || "").trim() || "Meal",
      kcal: e.kcal, p: e.p, c: e.c, f: e.ff, frac: f, ts,
    });
    await loadLog();
    toast(`Logged ${fmt(e.kcal)} kcal`);
  }

  // ---------- custom ingredient modal ----------
  function openCustom(name) {
    pendingCustomName = name || "";
    $("cName").value = pendingCustomName;
    ["cKcal", "cP", "cC", "cF"].forEach((id) => ($(id).value = ""));
    $("modalBg").classList.add("open");
    $(name ? "cKcal" : "cName").focus();
  }
  function closeCustom() { $("modalBg").classList.remove("open"); }

  async function confirmCustom() {
    const name = $("cName").value.trim();
    const kcal = +$("cKcal").value;
    if (!name || !(kcal >= 0) || $("cKcal").value === "") return toast("Need a name and calories");
    const item = { name, cat: "Custom", kcal, p: +$("cP").value || 0, c: +$("cC").value || 0, f: +$("cF").value || 0 };
    if ($("cSave").value === "yes") {
      const doc = await dbPut({ _id: "ing_" + Date.now(), type: "custom-ingredient", ...item });
      CUSTOM.unshift(doc);
    }
    dish.push({ name: item.name, custom: true, kcal: item.kcal, p: item.p, c: item.c, f: item.f, g: 100 });
    closeCustom();
    renderDish();
    toast("Added to dish");
  }

  // ---------- events ----------
  function wire() {
    // search
    $("search").addEventListener("input", (e) => renderResults(e.target.value));
    $("search").addEventListener("focus", (e) => renderResults(e.target.value));
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".search-row")) $("results").classList.remove("open");
    });
    $("results").addEventListener("click", (e) => {
      const item = e.target.closest(".res-item");
      if (!item) return;
      if (item.dataset.add) return openCustom($("search").value.trim());
      addToDish(decodeURIComponent(item.dataset.name));
    });

    // dish edits (gram inputs + delete) — delegated
    $("items").addEventListener("input", (e) => {
      const i = e.target.dataset.i;
      if (i === undefined) return;
      dish[+i].g = Math.max(0, +e.target.value || 0);
      // update only totals + this row's kcal without re-rendering inputs (keeps focus)
      const t = dishTotals();
      const f = fraction();
      $("dishKcal").innerHTML = `${fmt(t.kcal)} <span>kcal in the pot</span>`;
      $("dishWeight").textContent = `${fmt(t.g)} g total`;
      $("dishMacros").innerHTML =
        `<div><b>${fmt(t.p, 1)} g</b> protein</div><div><b>${fmt(t.c, 1)} g</b> carbs</div><div><b>${fmt(t.f, 1)} g</b> fat</div>`;
      const row = e.target.closest(".item");
      el(".item-kcal", row).textContent = fmt((dish[+i].kcal * dish[+i].g) / 100);
      $("eatenKcal").innerHTML = `${fmt(t.kcal * f)}<span> kcal</span>`;
      $("eatenMacros").innerHTML = `<b>${fmt(t.p * f, 1)} g</b> P · <b>${fmt(t.c * f, 1)} g</b> C · <b>${fmt(t.f * f, 1)} g</b> F`;
      $("logMeal").disabled = !(dish.length && f > 0 && t.kcal * f > 0);
    });
    $("items").addEventListener("click", (e) => {
      const d = e.target.dataset.del;
      if (d === undefined) return;
      dish.splice(+d, 1);
      renderDish();
    });

    $("clearDish").addEventListener("click", () => {
      if (dish.length && !confirm("Clear the whole dish?")) return;
      dish = []; $("mealName").value = ""; renderDish();
    });
    $("saveRecipe").addEventListener("click", saveRecipe);

    // portion mode tabs
    document.querySelectorAll(".tab").forEach((tab) =>
      tab.addEventListener("click", () => {
        document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
        tab.classList.add("active");
        mode = tab.dataset.mode;
        document.querySelectorAll(".mode").forEach((m) => (m.style.display = "none"));
        $("mode-" + mode).style.display = "block";
        renderEaten();
      })
    );

    // share controls
    $("shareSlider").addEventListener("input", () => {
      document.querySelectorAll("#fracChips .chip").forEach((c) => c.classList.remove("active"));
      renderEaten();
    });
    $("fracChips").addEventListener("click", (e) => {
      const chip = e.target.closest(".chip");
      if (!chip) return;
      document.querySelectorAll("#fracChips .chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      $("shareSlider").value = Math.round(+chip.dataset.f * 100);
      renderEaten();
    });
    ["servTotal", "servAte", "wPortion", "wTotal"].forEach((id) =>
      $(id).addEventListener("input", renderEaten)
    );

    $("logMeal").addEventListener("click", logMeal);

    // log + recipes (delegated)
    $("log").addEventListener("click", async (e) => {
      const id = e.target.dataset.delmeal;
      if (!id) return;
      const m = ($("log")._meals || []).find((x) => x._id === id);
      if (m) { await dbRemove(m); await loadLog(); }
    });
    $("recipes").addEventListener("click", async (e) => {
      if (e.target.dataset.load) return loadRecipe(e.target.dataset.load);
      const rid = e.target.dataset.rmrec;
      if (rid) {
        const r = ($("recipes")._recs || []).find((x) => x._id === rid);
        if (r && confirm(`Delete recipe “${r.name}”?`)) { await dbRemove(r); await loadRecipes(); }
      }
    });

    // modal
    $("cCancel").addEventListener("click", closeCustom);
    $("cAdd").addEventListener("click", confirmCustom);
    $("modalBg").addEventListener("click", (e) => { if (e.target === $("modalBg")) closeCustom(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeCustom(); });
  }

  // ---------- boot ----------
  async function init() {
    wire();
    try {
      const res = await fetch("./data/ingredients.json", { cache: "no-cache" });
      BUILTIN = (await res.json()).ingredients || [];
    } catch (e) {
      console.error("ingredients.json failed", e);
      toast("Couldn’t load ingredient database");
    }
    try { CUSTOM = await dbByPrefix("ing_"); } catch (e) { CUSTOM = []; }
    renderDish();
    await loadRecipes();
    await loadLog();
  }

  // service worker
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () =>
      navigator.serviceWorker.register("./sw.js").catch((e) => console.warn("SW reg failed", e))
    );
  }

  init();
})();
