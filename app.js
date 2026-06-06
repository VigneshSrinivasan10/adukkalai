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
    } catch (e) { console.error("put failed", e); toast("Couldn't save — storage error"); }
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

  // ---------- USDA FoodData Central API ----------
  const USDA_KEY = "DEMO_KEY";
  const USDA_URL = "https://api.nal.usda.gov/fdc/v1/foods/search";
  let usdaTimer = null;
  let usdaCache = [];        // last API results as [{name, cat, kcal, p, c, f}]
  let usdaStatus = "idle";   // "idle" | "loading" | "done" | "error"
  let lastUsdaQuery = "";

  function parseUsdaFood(food) {
    const get = (id) => {
      const n = (food.foodNutrients || []).find((n) => n.nutrientId === id);
      return n ? Math.round(n.value * 10) / 10 : 0;
    };
    const raw = food.description || "";
    const name = raw.length > 3 && raw === raw.toUpperCase()
      ? raw.charAt(0) + raw.slice(1).toLowerCase()
      : raw;
    return {
      name,
      cat: food.foodCategory || food.brandName || "USDA",
      kcal: get(1008),
      p: get(1003),
      c: get(1005),
      f: get(1004),
    };
  }

  async function searchUsda(q) {
    try {
      const url = `${USDA_URL}?query=${encodeURIComponent(q)}&pageSize=15&dataType=Foundation,SR%20Legacy&api_key=${USDA_KEY}`;
      const res = await fetch(url);
      if (!res.ok) return null; // null = error (distinct from [] = no results)
      const data = await res.json();
      return (data.foods || []).map(parseUsdaFood).filter((f) => f.kcal > 0 || f.p > 0 || f.c > 0);
    } catch (e) {
      return null;
    }
  }

  // ---------- search / library ----------
  function library() {
    const custom = CUSTOM.map((d) => ({ name: d.name, cat: "Custom", kcal: d.kcal, p: d.p, c: d.c, f: d.f }));
    return [...custom, ...BUILTIN];
  }

  function renderResults(q) {
    const box = $("results");
    q = (q || "").trim().toLowerCase();
    if (!q) { box.classList.remove("open"); box.innerHTML = ""; return; }
    const localHits = library()
      .filter((i) => i.name.toLowerCase().includes(q) || i.cat.toLowerCase().includes(q))
      .slice(0, 20);

    // de-dupe API results against local hits
    const localNames = new Set(localHits.map((i) => i.name.toLowerCase()));
    const apiHits = usdaCache
      .filter((i) => !localNames.has(i.name.toLowerCase()))
      .slice(0, 15);

    let html = localHits
      .map(
        (i) => `<div class="res-item" data-name="${encodeURIComponent(i.name)}">
          <div><div class="res-name">${i.name}</div><div class="res-cat">${i.cat}</div></div>
          <div class="res-kcal">${i.kcal} kcal/100g</div></div>`
      )
      .join("");

    if (apiHits.length) {
      html += `<div class="res-divider">from USDA database</div>`;
      html += apiHits
        .map(
          (i, idx) => `<div class="res-item res-usda" data-usda="${idx}">
            <div><div class="res-name">${i.name}</div><div class="res-cat">${i.cat}</div></div>
            <div class="res-kcal">${i.kcal} kcal/100g</div></div>`
        )
        .join("");
    } else if (usdaStatus === "loading") {
      html += `<div class="res-divider res-searching">Searching USDA…</div>`;
    } else if (usdaStatus === "error") {
      html += `<div class="res-divider res-searching">USDA unavailable — use + below to add manually</div>`;
    }

    html += `<div class="res-item res-add" data-add="1">
        <div class="res-name res-add-custom">+ Add "${q}" as a custom ingredient</div>
        <div class="res-cat">set your own values</div></div>`;
    box.innerHTML = html;
    box.classList.add("open");
  }

  function handleSearch(q) {
    q = (q || "").trim();
    const currentQ = q.toLowerCase();
    renderResults(q);
    // debounce USDA API call
    clearTimeout(usdaTimer);
    if (q.length < 2) { usdaCache = []; usdaStatus = "idle"; lastUsdaQuery = ""; return; }
    usdaStatus = "loading";
    renderResults(q);
    usdaTimer = setTimeout(async () => {
      if (currentQ === lastUsdaQuery) return;
      lastUsdaQuery = currentQ;
      const results = await searchUsda(q);
      if (results === null) {
        usdaStatus = "error";
        usdaCache = [];
      } else {
        usdaStatus = "done";
        usdaCache = results;
      }
      // re-render with whatever is currently in the search box
      const now = $("search").value.trim().toLowerCase();
      if (now === currentQ) {
        renderResults($("search").value);
      }
    }, 400);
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

  function addUsdaToDish(idx) {
    const item = usdaCache[idx];
    if (!item) return;
    dish.push({ name: item.name, custom: false, kcal: item.kcal, p: item.p, c: item.c, f: item.f, g: 100 });
    $("search").value = "";
    $("results").classList.remove("open");
    renderDish();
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
        (r) => {
          const t = r.items.reduce((a, it) => { const k = (it.g || 0) / 100; a.kcal += it.kcal * k; return a; }, { kcal: 0 });
          return `<div class="recipe-card">
            <div class="recipe-info">
              <div class="recipe-name">${r.name}</div>
              <div class="recipe-kcal">${fmt(t.kcal)} kcal total</div>
            </div>
            <div class="recipe-actions">
              <button class="btn small" data-eat="${r._id}">Eat</button>
              <button class="btn ghost small" data-load="${r._id}">Edit</button>
              <button class="del" data-rmrec="${r._id}" title="delete">&times;</button>
            </div>
          </div>`;
        }
      )
      .join("");
    box._recs = recs;
  }

  function renderRecSearch(q) {
    const box = $("recResults");
    q = (q || "").trim().toLowerCase();
    const recs = $("recipes") ? ($("recipes")._recs || []) : [];
    if (!q || !recs.length) { box.classList.remove("open"); box.innerHTML = ""; return; }
    const hits = recs.filter((r) => r.name.toLowerCase().includes(q)).slice(0, 8);
    if (!hits.length) { box.classList.remove("open"); box.innerHTML = ""; return; }
    box.innerHTML = hits
      .map((r) => {
        const t = recTotals(r);
        return `<div class="res-item" data-eatrec="${r._id}">
          <div><div class="res-name">${r.name}</div><div class="res-cat">${fmt(t.kcal)} kcal total</div></div>
          <div class="res-kcal">Eat</div></div>`;
      })
      .join("");
    box.classList.add("open");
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
    toast(`Loaded "${r.name}"`);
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

  // ---------- quick-eat from recipe ----------
  let eatRecipe = null; // the recipe being eaten from

  function recTotals(rec) {
    return rec.items.reduce(
      (a, it) => { const k = (it.g || 0) / 100; a.kcal += it.kcal * k; a.p += it.p * k; a.c += it.c * k; a.f += it.f * k; return a; },
      { kcal: 0, p: 0, c: 0, f: 0 }
    );
  }

  function openEat(id) {
    const recs = $("recipes")._recs || [];
    const r = recs.find((x) => x._id === id);
    if (!r) return;
    eatRecipe = r;
    const t = recTotals(r);
    $("eatName").textContent = r.name;
    $("eatTotal").innerHTML = `${fmt(t.kcal)} kcal &middot; ${fmt(t.p, 1)}g P &middot; ${fmt(t.c, 1)}g C &middot; ${fmt(t.f, 1)}g F`;
    $("eatSlider").value = 25;
    $("eatSlider").style.setProperty("--fill", "25%");
    document.querySelectorAll("#eatChips .chip").forEach((c) => c.classList.remove("active"));
    updateEatPreview();
    $("eatModalBg").classList.add("open");
  }

  function updateEatPreview() {
    if (!eatRecipe) return;
    const t = recTotals(eatRecipe);
    const f = (+$("eatSlider").value || 0) / 100;
    $("eatSlider").style.setProperty("--fill", $("eatSlider").value + "%");
    $("eatShareOut").textContent = $("eatSlider").value + "%";
    $("eatPreview").innerHTML = `<b>${fmt(t.kcal * f)}</b> kcal &middot; ${fmt(t.p * f, 1)}g P &middot; ${fmt(t.c * f, 1)}g C &middot; ${fmt(t.f * f, 1)}g F`;
    $("eatLog").disabled = !(f > 0 && t.kcal * f > 0);
  }

  function closeEat() { $("eatModalBg").classList.remove("open"); eatRecipe = null; }

  async function confirmEat() {
    if (!eatRecipe) return;
    const t = recTotals(eatRecipe);
    const f = (+$("eatSlider").value || 0) / 100;
    const e = { kcal: t.kcal * f, p: t.p * f, c: t.c * f, ff: t.f * f };
    if (!(e.kcal > 0)) return;
    const ts = Date.now();
    await dbPut({
      _id: "meal_" + todayStr() + "_" + ts,
      type: "meal",
      date: todayStr(),
      name: eatRecipe.name,
      kcal: e.kcal, p: e.p, c: e.c, f: e.ff, frac: f, ts,
    });
    closeEat();
    await loadLog();
    toast(`Logged ${fmt(e.kcal)} kcal`);
  }

  // ---------- barcode scanner (Open Food Facts) ----------
  let scanner = null;
  let scannedProduct = null;

  async function lookupBarcode(code) {
    $("scanStatus").textContent = `Looking up ${code}…`;
    try {
      const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json`);
      if (!res.ok) throw new Error("Network error");
      const data = await res.json();
      if (data.status !== 1 || !data.product) {
        $("scanStatus").textContent = `Barcode ${code} not found in Open Food Facts. Try scanning again or add manually.`;
        return;
      }
      const p = data.product;
      const n = p.nutriments || {};
      scannedProduct = {
        name: p.product_name || p.product_name_de || p.product_name_en || "Unknown product",
        brand: p.brands || "",
        kcal: Math.round(n["energy-kcal_100g"] || n["energy-kcal"] || 0),
        p: Math.round((n.proteins_100g || 0) * 10) / 10,
        c: Math.round((n.carbohydrates_100g || 0) * 10) / 10,
        f: Math.round((n.fat_100g || 0) * 10) / 10,
      };
      $("scanStatus").textContent = "";
      $("scanProductName").textContent = scannedProduct.name;
      $("scanProductBrand").textContent = scannedProduct.brand;
      $("scanMacros").innerHTML =
        `<div><b>${scannedProduct.kcal}</b> kcal</div>` +
        `<div><b>${scannedProduct.p} g</b> protein</div>` +
        `<div><b>${scannedProduct.c} g</b> carbs</div>` +
        `<div><b>${scannedProduct.f} g</b> fat</div>` +
        `<div style="font-size:11px;color:var(--ink-soft);width:100%">per 100 g</div>`;
      $("scanResult").style.display = "block";
    } catch (e) {
      $("scanStatus").textContent = "Couldn't look up barcode — check your connection.";
    }
  }

  async function openScanner() {
    scannedProduct = null;
    $("scanResult").style.display = "none";
    $("scanStatus").textContent = "";
    $("scanModalBg").classList.add("open");
    try {
      scanner = new Html5Qrcode("scanReader");
      await scanner.start(
        { facingMode: "environment" },
        { fps: 10, qrbox: { width: 280, height: 160 }, formatsToSupport: [
          Html5QrcodeSupportedFormats.EAN_13,
          Html5QrcodeSupportedFormats.EAN_8,
          Html5QrcodeSupportedFormats.UPC_A,
          Html5QrcodeSupportedFormats.UPC_E,
          Html5QrcodeSupportedFormats.CODE_128,
        ]},
        (code) => {
          // success — stop scanning, look up the product
          scanner.stop().catch(() => {});
          lookupBarcode(code);
        },
        () => {} // ignore scan failures (no barcode in frame yet)
      );
    } catch (e) {
      $("scanStatus").textContent = "Couldn't access camera. Check permissions or try a different browser.";
      console.warn("Scanner start failed:", e);
    }
  }

  async function closeScanner() {
    if (scanner) {
      try { await scanner.stop(); } catch (e) {}
      try { scanner.clear(); } catch (e) {}
      scanner = null;
    }
    $("scanReader").innerHTML = "";
    $("scanModalBg").classList.remove("open");
  }

  function addScannedToDish() {
    if (!scannedProduct) return;
    dish.push({
      name: scannedProduct.name + (scannedProduct.brand ? ` (${scannedProduct.brand})` : ""),
      custom: false, kcal: scannedProduct.kcal, p: scannedProduct.p, c: scannedProduct.c, f: scannedProduct.f, g: 100
    });
    closeScanner();
    renderDish();
    const inputs = document.querySelectorAll(".g-input");
    if (inputs.length) inputs[inputs.length - 1].focus();
    toast("Added to dish");
  }

  async function scanAgain() {
    scannedProduct = null;
    $("scanResult").style.display = "none";
    $("scanStatus").textContent = "";
    try {
      await scanner.start(
        { facingMode: "environment" },
        { fps: 10, qrbox: { width: 280, height: 160 }, formatsToSupport: [
          Html5QrcodeSupportedFormats.EAN_13, Html5QrcodeSupportedFormats.EAN_8,
          Html5QrcodeSupportedFormats.UPC_A, Html5QrcodeSupportedFormats.UPC_E,
          Html5QrcodeSupportedFormats.CODE_128,
        ]},
        (code) => { scanner.stop().catch(() => {}); lookupBarcode(code); },
        () => {}
      );
    } catch (e) {
      // scanner may already be stopped; re-create
      scanner = new Html5Qrcode("scanReader");
      await scanner.start(
        { facingMode: "environment" },
        { fps: 10, qrbox: { width: 280, height: 160 }, formatsToSupport: [
          Html5QrcodeSupportedFormats.EAN_13, Html5QrcodeSupportedFormats.EAN_8,
          Html5QrcodeSupportedFormats.UPC_A, Html5QrcodeSupportedFormats.UPC_E,
          Html5QrcodeSupportedFormats.CODE_128,
        ]},
        (code) => { scanner.stop().catch(() => {}); lookupBarcode(code); },
        () => {}
      );
    }
  }

  // ---------- events ----------
  function wire() {
    // search
    $("search").addEventListener("input", (e) => handleSearch(e.target.value));
    $("search").addEventListener("focus", (e) => handleSearch(e.target.value));
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".search-row")) $("results").classList.remove("open");
    });
    $("results").addEventListener("click", (e) => {
      const item = e.target.closest(".res-item");
      if (!item) return;
      if (item.dataset.add) return openCustom($("search").value.trim());
      if (item.dataset.usda !== undefined) return addUsdaToDish(+item.dataset.usda);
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

    // recipe search in meal name input
    $("mealName").addEventListener("input", (e) => renderRecSearch(e.target.value));
    $("mealName").addEventListener("focus", (e) => renderRecSearch(e.target.value));
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".meal-name-wrap")) $("recResults").classList.remove("open");
    });
    $("recResults").addEventListener("click", (e) => {
      const item = e.target.closest(".res-item");
      if (!item || !item.dataset.eatrec) return;
      $("recResults").classList.remove("open");
      openEat(item.dataset.eatrec);
    });

    // log + recipes (delegated)
    $("log").addEventListener("click", async (e) => {
      const id = e.target.dataset.delmeal;
      if (!id) return;
      const m = ($("log")._meals || []).find((x) => x._id === id);
      if (m) { await dbRemove(m); await loadLog(); }
    });
    $("recipes").addEventListener("click", async (e) => {
      if (e.target.dataset.eat) return openEat(e.target.dataset.eat);
      if (e.target.dataset.load) return loadRecipe(e.target.dataset.load);
      const rid = e.target.dataset.rmrec;
      if (rid) {
        const r = ($("recipes")._recs || []).find((x) => x._id === rid);
        if (r && confirm(`Delete recipe "${r.name}"?`)) { await dbRemove(r); await loadRecipes(); }
      }
    });

    // custom ingredient modal
    $("cCancel").addEventListener("click", closeCustom);
    $("cAdd").addEventListener("click", confirmCustom);
    $("modalBg").addEventListener("click", (e) => { if (e.target === $("modalBg")) closeCustom(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeCustom(); closeScanner(); closeEat(); } });

    // quick-eat modal
    $("eatSlider").addEventListener("input", updateEatPreview);
    $("eatChips").addEventListener("click", (e) => {
      const chip = e.target.closest(".chip");
      if (!chip) return;
      document.querySelectorAll("#eatChips .chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      $("eatSlider").value = Math.round(+chip.dataset.f * 100);
      updateEatPreview();
    });
    $("eatLog").addEventListener("click", confirmEat);
    $("eatCancel").addEventListener("click", closeEat);
    $("eatModalBg").addEventListener("click", (e) => { if (e.target === $("eatModalBg")) closeEat(); });

    // barcode scanner
    $("scanBtn").addEventListener("click", openScanner);
    $("scanClose").addEventListener("click", closeScanner);
    $("scanAddDish").addEventListener("click", addScannedToDish);
    $("scanAgain").addEventListener("click", scanAgain);
    $("scanModalBg").addEventListener("click", (e) => { if (e.target === $("scanModalBg")) closeScanner(); });
  }

  // ---------- boot ----------
  async function init() {
    wire();
    try {
      const res = await fetch("./data/ingredients.json", { cache: "no-cache" });
      BUILTIN = (await res.json()).ingredients || [];
    } catch (e) {
      console.error("ingredients.json failed", e);
      toast("Couldn't load ingredient database");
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
