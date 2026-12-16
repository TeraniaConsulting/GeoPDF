/**
 * tile-fallback.js
 * A Leaflet tile layer that over-zooms the nearest lower-zoom tile when a
 * tile is missing, instead of showing a "Map data not yet available" image
 * or a hole. Aerial imagery is captured at different resolutions in
 * different places (city centres down to a few cm, rural areas much coarser),
 * so a fixed maximum zoom is either too low in towns or too high in the bush.
 *
 * The server must answer a missing tile with an error (e.g. HTTP 404). For
 * Esri services add "?blankTile=false" to the URL so missing tiles 404
 * instead of returning the placeholder image.
 */
(function () {
  'use strict';
  if (typeof L === 'undefined') return;

  L.TileLayer.Fallback = L.TileLayer.extend({
    options: {
      maxFallbackLevels: 8
    },

    initialize(url, options) {
      L.TileLayer.prototype.initialize.call(this, url, options);
      // Remember, per area, how far we had to step back so neighbouring
      // tiles skip the levels that are known to be missing.
      this._missDepth = new Map();
    },

    createTile(coords, done) {
      const key = this._areaKey(coords);
      const known = this._missDepth.get(key) || 0;
      const tile = L.TileLayer.prototype.createTile.call(this, coords, done);
      tile._fbCoords = { x: coords.x, y: coords.y, z: coords.z };
      tile._fbDepth = 0;
      if (known > 0) this._showParent(tile, known);
      return tile;
    },

    // Group tiles into ~4x4 tile areas at their zoom
    _areaKey(c) {
      return `${c.z}/${c.x >> 2}/${c.y >> 2}`;
    },

    _showParent(tile, depth) {
      const c = tile._fbCoords;
      const f = 1 << depth;
      const pc = { x: Math.floor(c.x / f), y: Math.floor(c.y / f), z: c.z - depth };
      const size = this.getTileSize();
      const ox = (c.x - pc.x * f) * size.x;
      const oy = (c.y - pc.y * f) * size.y;
      const w = size.x * f;
      const h = size.y * f;
      tile._fbDepth = depth;
      tile.style.width = `${w}px`;
      tile.style.height = `${h}px`;
      tile.style.marginLeft = `${-ox}px`;
      tile.style.marginTop = `${-oy}px`;
      // Only this tile's own square of the enlarged parent is shown
      tile.style.clipPath = `inset(${oy}px ${w - ox - size.x}px ${h - oy - size.y}px ${ox}px)`;
      tile.src = L.Util.template(this._url, L.extend({
        r: '',
        s: this._getSubdomain(pc),
        x: pc.x,
        y: pc.y,
        z: pc.z
      }, this.options));
    },

    _tileOnError(done, tile, e) {
      const c = tile && tile._fbCoords;
      const depth = ((tile && tile._fbDepth) || 0) + 1;
      if (c && depth <= this.options.maxFallbackLevels && c.z - depth >= 0) {
        const key = this._areaKey(c);
        if ((this._missDepth.get(key) || 0) < depth) this._missDepth.set(key, depth);
        this._showParent(tile, depth);
        return;
      }
      L.TileLayer.prototype._tileOnError.call(this, done, tile, e);
    }
  });

  L.tileLayer.fallback = (url, options) => new L.TileLayer.Fallback(url, options);
})();
