// ============================================================================
// AERONAV HAHO - Custom Map Engine (MOBAC XML Parser, TileLayer & Offline Cache)
// ============================================================================

const AeronavCustomMap = (() => {
  const STORAGE_KEY = "aeronav_haho_custom_map_v1";
  const TILE_CACHE_NAME = "aeronav-tiles-v1";

  function loadConfig() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const cfg = JSON.parse(raw);
      if (cfg && typeof cfg.url === "string" && cfg.url.trim()) return cfg;
    } catch (e) {}
    return null;
  }

  function saveConfig(cfg) {
    try {
      if (!cfg) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch (e) {}
  }

  // Converte coordinate XYZ (Google/OSM) in QuadKey Bing/Virtual Earth
  function tileXYToQuadKey(x, y, z) {
    let quadKey = "";
    for (let i = z; i > 0; i--) {
      let digit = 0;
      const mask = 1 << (i - 1);
      if ((x & mask) !== 0) digit += 1;
      if ((y & mask) !== 0) digit += 2;
      quadKey += digit.toString();
    }
    return quadKey;
  }

  function parseMobacXml(xmlText) {
    if (!xmlText || typeof xmlText !== "string") {
      throw new Error("Contenuto XML vuoto.");
    }
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, "application/xml");
    const parseErr = doc.querySelector("parsererror");
    if (parseErr) {
      throw new Error("XML non valido: " + parseErr.textContent.slice(0, 120));
    }
    const root = doc.querySelector("customMapSource");
    if (!root) {
      throw new Error("Tag radice <customMapSource> non trovato (formato MOBAC richiesto).");
    }

    const getTag = (tag) => {
      const el = root.querySelector(tag);
      return el ? el.textContent.trim() : "";
    };

    const name = getTag("name") || "Custom Map (MOBAC)";
    const url = getTag("url");
    if (!url) {
      throw new Error("Tag <url> mancante nel file XML.");
    }
    if (!/\{\$(x|y|z|q)\}/i.test(url)) {
      throw new Error("URL non valido: deve contenere almeno {$x}/{$y}/{$z} oppure {$q} (quadkey).");
    }

    const minZoom = Math.max(0, Math.min(22, parseInt(getTag("minZoom"), 10) || 0));
    const maxZoom = Math.max(minZoom, Math.min(22, parseInt(getTag("maxZoom"), 10) || 19));
    const tileType = (getTag("tileType") || "PNG").toUpperCase();
    const serverPartsRaw = getTag("serverParts");
    const serverParts = serverPartsRaw ? serverPartsRaw.split(/\s+/).filter(Boolean) : [];
    const invertY = getTag("invertYCoordinate").toLowerCase() === "true";

    return {
      name,
      url,
      minZoom,
      maxZoom,
      tileType,
      serverParts,
      invertY,
      rawXml: xmlText
    };
  }

  function buildTileUrl(cfg, x, y, z) {
    let u = cfg.url;
    const yy = cfg.invertY ? (Math.pow(2, z) - 1 - y) : y;

    if (cfg.serverParts && cfg.serverParts.length > 0) {
      const idx = Math.abs(x + yy) % cfg.serverParts.length;
      u = u.replace(/\{\$serverpart\}/gi, cfg.serverParts[idx]);
    }
    if (/\{\$q\}/i.test(u)) {
      u = u.replace(/\{\$q\}/gi, tileXYToQuadKey(x, yy, z));
    }
    u = u.replace(/\{\$x\}/gi, String(x));
    u = u.replace(/\{\$y\}/gi, String(yy));
    u = u.replace(/\{\$z\}/gi, String(z));
    return u;
  }

  // Crea un L.TileLayer compatibile con MOBAC XML e con salvataggio automatico in Cache Storage
  function createLeafletLayer(cfg, extraOpts = {}) {
    if (!cfg || !cfg.url) return null;

    const MobacLayer = L.TileLayer.extend({
      getTileUrl: function (coords) {
        return buildTileUrl(cfg, coords.x, coords.y, this._getZoomForUrl());
      },
      createTile: function (coords, done) {
        const tile = document.createElement("img");
        tile.alt = "";
        tile.setAttribute("role", "presentation");

        const tileUrl = this.getTileUrl(coords);

        (async () => {
          try {
            if ("caches" in window) {
              const cache = await caches.open(TILE_CACHE_NAME);
              const cached = await cache.match(tileUrl);
              if (cached) {
                const blob = await cached.blob();
                const objUrl = URL.createObjectURL(blob);
                tile.onload = () => { URL.revokeObjectURL(objUrl); done(null, tile); };
                tile.onerror = () => { URL.revokeObjectURL(objUrl); done(new Error("Tile cache error"), tile); };
                tile.src = objUrl;
                return;
              }
            }
          } catch (e) {}

          try {
            const resp = await fetch(tileUrl, { mode: "cors" });
            if (resp.ok) {
              if ("caches" in window) {
                const cache = await caches.open(TILE_CACHE_NAME);
                cache.put(tileUrl, resp.clone()).catch(() => {});
              }
              const blob = await resp.blob();
              const objUrl = URL.createObjectURL(blob);
              tile.onload = () => { URL.revokeObjectURL(objUrl); done(null, tile); };
              tile.onerror = () => { URL.revokeObjectURL(objUrl); done(new Error("Tile decode error"), tile); };
              tile.src = objUrl;
              return;
            }
          } catch (e) {}

          tile.onload = () => done(null, tile);
          tile.onerror = (err) => done(err, tile);
          tile.src = tileUrl;
        })();

        return tile;
      }
    });

    return new MobacLayer("", Object.assign({
      minZoom: cfg.minZoom || 0,
      maxZoom: 20,
      maxNativeZoom: cfg.maxZoom || 18,
      attribution: `Custom Map: ${cfg.name}`
    }, extraOpts));
  }

  function lonToTileX(lon, z) {
    return Math.floor(((lon + 180) / 360) * Math.pow(2, z));
  }
  function latToTileY(lat, z) {
    const rad = (lat * Math.PI) / 180;
    return Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * Math.pow(2, z));
  }

  function computeTileUrlsForBounds(bounds, zMin, zMax, urlBuilderFn, maxTiles = 1200) {
    const urls = [];
    const west = bounds.getWest();
    const east = bounds.getEast();
    const north = bounds.getNorth();
    const south = bounds.getSouth();

    for (let z = zMin; z <= zMax; z++) {
      const n = Math.pow(2, z);
      const xMin = Math.max(0, lonToTileX(west, z));
      const xMax = Math.min(n - 1, lonToTileX(east, z));
      const yMin = Math.max(0, latToTileY(north, z));
      const yMax = Math.min(n - 1, latToTileY(south, z));
      for (let x = xMin; x <= xMax; x++) {
        for (let y = yMin; y <= yMax; y++) {
          urls.push(urlBuilderFn(x, y, z));
          if (urls.length >= maxTiles) return urls;
        }
      }
    }
    return urls;
  }

  async function downloadTilesToCache(urls, onProgress, abortSignal) {
    if (!("caches" in window)) {
      throw new Error("Cache Storage non supportata dal browser.");
    }
    const cache = await caches.open(TILE_CACHE_NAME);
    let done = 0;
    let saved = 0;
    let failed = 0;
    const total = urls.length;
    const BATCH = 6;

    for (let i = 0; i < total; i += BATCH) {
      if (abortSignal && abortSignal.aborted) break;
      const slice = urls.slice(i, i + BATCH);
      await Promise.all(slice.map(async (u) => {
        if (abortSignal && abortSignal.aborted) return;
        try {
          const existing = await cache.match(u);
          if (existing) {
            saved++;
            return;
          }
          let resp = null;
          try {
            resp = await fetch(u, { mode: "cors", signal: abortSignal });
          } catch (e) {
            resp = await fetch(u, { mode: "no-cors", signal: abortSignal });
          }
          if (resp && (resp.ok || resp.type === "opaque")) {
            await cache.put(u, resp.clone());
            saved++;
          } else {
            failed++;
          }
        } catch (e) {
          failed++;
        } finally {
          done++;
          if (typeof onProgress === "function") {
            onProgress({ done, total, saved, failed });
          }
        }
      }));
    }
    return { done, total, saved, failed, aborted: !!(abortSignal && abortSignal.aborted) };
  }

  async function getCacheCount() {
    if (!("caches" in window)) return 0;
    try {
      const cache = await caches.open(TILE_CACHE_NAME);
      const keys = await cache.keys();
      return keys.length;
    } catch (e) {
      return 0;
    }
  }

  async function clearCache() {
    if (!("caches" in window)) return;
    await caches.delete(TILE_CACHE_NAME);
  }

  return {
    STORAGE_KEY,
    TILE_CACHE_NAME,
    loadConfig,
    saveConfig,
    parseMobacXml,
    tileXYToQuadKey,
    buildTileUrl,
    createLeafletLayer,
    computeTileUrlsForBounds,
    downloadTilesToCache,
    getCacheCount,
    clearCache
  };
})();
