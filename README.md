# Adukkaḷai — Kitchen Calorie Ledger

A local-only PWA for the way you actually cook: dump everything that goes in the pot
(by weight, raw/dry), set the share of the dish you ate for a meal, and get the
calories + macros for *your* portion. Built for South Indian staples (toor, urad,
moong, chana, tamarind, rava, couscous…) and assorted cuisines where the packet
rarely tells you anything useful.

- **Local-only.** All data lives in your browser via **PouchDB (IndexedDB)**. Nothing
  is sent anywhere. No accounts, no server.
- **Offline-first PWA.** Installable to your home screen; works with no connection.
- **Maintainable.** Plain HTML/CSS/JS + a JSON ingredient file. No build step.

## How the portion math works

Calories are conserved when you add water during cooking (water = 0 kcal), so the
**share of the dish by weight equals the share of its calories**. That means you can
specify your portion three ways and the result is the same idea:

- **By share** — a slider / quick fractions (¼, ⅓, ½ …).
- **By servings** — "dish makes 4, I ate 1".
- **By weight** — weigh your plate and the cooked total; the app uses the ratio.

`calories eaten = (total pot calories) × (your share)`

## Run locally

It's static, but a service worker + `fetch()` need `http://`, not `file://`. From the
project folder:

```bash
python3 -m http.server 8080
# open http://localhost:8080
```

(Any static server works: `npx serve`, etc.)

## Deploy to GitHub Pages

1. Create a repo and push these files:
   ```bash
   git init && git add -A && git commit -m "Adukkalai v1"
   git branch -M main
   git remote add origin git@github.com:<you>/adukkalai.git
   git push -u origin main
   ```
2. Repo **Settings → Pages → Build and deployment → Source: Deploy from a branch**,
   branch `main`, folder `/ (root)`.
3. Your app is at `https://<you>.github.io/adukkalai/`. HTTPS is automatic, so the
   service worker and "Add to Home Screen" work out of the box.

All asset paths are **relative** (`./app.js`, `./data/…`) so it serves correctly from
that `/adukkalai/` subpath. `.nojekyll` tells Pages to serve files as-is.

### Install on your phone
Open the Pages URL in Chrome/Safari → menu → **Add to Home Screen**. It launches
standalone, full-screen, offline.

## Extend the ingredient database

Edit `data/ingredients.json` and commit. Each entry is **per 100 g of the raw/dry
ingredient as you add it to the pot**:

```json
{ "name": "Toor dal (pigeon pea, split)", "cat": "Dals & legumes",
  "kcal": 343, "p": 22, "c": 63, "f": 1.5 }
```

`p`/`c`/`f` are protein/carb/fat in grams. You can also add one-off ingredients from
inside the app ("＋ Add … as a custom ingredient"); choosing *save to library* stores
it in PouchDB so it shows up in search next time.

Values are approximate, drawn from USDA FoodData Central and IFCT 2017. Spice blends
(sambar/rasam powder, garam masala) vary by brand — tune them to yours.

## Data, backup, reset

Everything is in a single local PouchDB named `adukkalai` (recipes, custom
ingredients, daily meal logs). To wipe it, clear site data for the page, or in the
console:

```js
new PouchDB('adukkalai').destroy()
```

Because logs are keyed by date (`meal_YYYY-MM-DD_…`), extending this to a weekly /
monthly view is just another `allDocs` range query.

## Later: multi-device sync (optional, not enabled)

This is deliberately local-only. Because it's already PouchDB, turning on sync to a
CouchDB on your own box over Tailscale is a few lines in `app.js`:

```js
const remote = new PouchDB('http://<tailscale-host>:5984/adukkalai');
db.sync(remote, { live: true, retry: true });
```

Keep it off and your calorie data never leaves the device.

## Files

```
index.html              markup + PWA wiring
styles.css              warm spice / parchment theme
app.js                  dish builder, portion math, log, recipes, storage
data/ingredients.json   the editable food database (per 100 g)
vendor/pouchdb.min.js   vendored so it works offline (no CDN dependency)
manifest.webmanifest    PWA manifest
sw.js                   service worker (offline app shell + font caching)
icons/                  app icons (192, 512, maskable, apple-touch, favicon)
.nojekyll               serve files raw on GitHub Pages
```
