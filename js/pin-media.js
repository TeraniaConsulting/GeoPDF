/**
 * pin-media.js
 * Photos for field pins, and exporting pins with their photos.
 *
 * - PinPhotoStore: keeps photos on the device in IndexedDB (localStorage is far
 *   too small for images). Each photo stores a full-size JPEG and a thumbnail.
 * - PinPhotoProcessor: turns a camera / gallery file into an upright JPEG,
 *   resized so a day of photos doesn't fill the phone.
 * - ExifGeoTag: writes GPS position, time and the pin name into a JPEG's EXIF,
 *   so exported photos still plot in the right place on their own.
 * - ZipWriter: a small, dependency-free ZIP writer (stored entries). JPEGs
 *   don't compress further, so storing keeps it fast on phones.
 * - PinExporter: builds the KMZ and the GIS ZIP package.
 */

(function () {
  'use strict';

  // ------------------------------------------------------------------------
  // IndexedDB photo store
  // ------------------------------------------------------------------------
  class PinPhotoStore {
    constructor(dbName = 'terania-geopdf', storeName = 'pin-photos') {
      this.dbName = dbName;
      this.storeName = storeName;
      this._dbPromise = null;
    }

    get supported() {
      return typeof indexedDB !== 'undefined';
    }

    _db() {
      if (!this._dbPromise) {
        this._dbPromise = new Promise((resolve, reject) => {
          const req = indexedDB.open(this.dbName, 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(this.storeName)) {
              const os = db.createObjectStore(this.storeName, { keyPath: 'id' });
              os.createIndex('wpId', 'wpId', { unique: false });
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
          req.onblocked = () => reject(new Error('Photo storage is blocked by another open copy of the app'));
        });
        // Allow a retry if opening failed
        this._dbPromise.catch(() => { this._dbPromise = null; });
      }
      return this._dbPromise;
    }

    async _tx(mode, fn) {
      const db = await this._db();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(this.storeName, mode);
        const os = tx.objectStore(this.storeName);
        let result;
        Promise.resolve(fn(os, r => { result = r; })).catch(reject);
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Photo storage transaction aborted'));
      });
    }

    put(record) {
      return this._tx('readwrite', os => { os.put(record); });
    }

    get(id) {
      return this._tx('readonly', (os, done) => {
        const req = os.get(id);
        req.onsuccess = () => done(req.result || null);
      });
    }

    delete(id) {
      return this._tx('readwrite', os => { os.delete(id); });
    }

    deleteForPin(wpId) {
      return this._tx('readwrite', os => {
        const req = os.index('wpId').openKeyCursor(IDBKeyRange.only(wpId));
        req.onsuccess = () => {
          const cur = req.result;
          if (cur) { os.delete(cur.primaryKey); cur.continue(); }
        };
      });
    }

    clear() {
      return this._tx('readwrite', os => { os.clear(); });
    }

    /** Total bytes of stored photos (full size + thumbnails). */
    totalBytes() {
      return this._tx('readonly', (os, done) => {
        let total = 0;
        const req = os.openCursor();
        req.onsuccess = () => {
          const cur = req.result;
          if (cur) {
            const v = cur.value;
            total += (v.blob ? v.blob.size : 0) + (v.thumb ? v.thumb.size : 0);
            cur.continue();
          } else {
            done(total);
          }
        };
      });
    }
  }

  // ------------------------------------------------------------------------
  // Photo processing (resize, upright, JPEG)
  // ------------------------------------------------------------------------
  const PinPhotoProcessor = {
    MAX_EDGE: 2048,     // ~4 MP: plenty for site records, ~0.5-1 MB each
    THUMB_EDGE: 320,
    QUALITY: 0.85,

    async _decode(file) {
      // createImageBitmap applies the camera's EXIF rotation where supported
      if (typeof createImageBitmap === 'function') {
        try {
          return await createImageBitmap(file, { imageOrientation: 'from-image' });
        } catch (e) { /* fall back to <img> */ }
      }
      const url = URL.createObjectURL(file);
      try {
        const img = new Image();
        img.decoding = 'async';
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = () => reject(new Error('This file could not be read as a photo'));
          img.src = url;
        });
        return img;
      } finally {
        // Keep the URL alive until drawn; revoked by the caller via close()
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
    },

    _toJpeg(source, srcW, srcH, maxEdge, quality) {
      const s = Math.min(1, maxEdge / Math.max(srcW, srcH));
      const w = Math.max(1, Math.round(srcW * s));
      const h = Math.max(1, Math.round(srcH * s));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, 0, w, h);
      return new Promise((resolve, reject) => {
        canvas.toBlob(b => {
          canvas.width = canvas.height = 0; // release memory early on iOS
          b ? resolve({ blob: b, width: w, height: h }) : reject(new Error('Could not encode photo'));
        }, 'image/jpeg', quality);
      });
    },

    /**
     * @param {File} file  camera or gallery image
     * @returns {Promise<{blob, thumb, width, height, takenAt, originalName}>}
     */
    async process(file) {
      if (!file || !/^image\//.test(file.type || 'image/')) {
        throw new Error('Please choose a photo');
      }
      const src = await this._decode(file);
      const srcW = src.width || src.naturalWidth;
      const srcH = src.height || src.naturalHeight;
      try {
        const full = await this._toJpeg(src, srcW, srcH, this.MAX_EDGE, this.QUALITY);
        const thumb = await this._toJpeg(src, srcW, srcH, this.THUMB_EDGE, 0.75);
        // A camera capture's lastModified is the moment the photo was taken
        const taken = file.lastModified ? new Date(file.lastModified) : new Date();
        return {
          blob: full.blob,
          thumb: thumb.blob,
          width: full.width,
          height: full.height,
          takenAt: taken.toISOString(),
          originalName: file.name || ''
        };
      } finally {
        if (src.close) src.close();
      }
    }
  };

  // ------------------------------------------------------------------------
  // EXIF GPS writer
  // ------------------------------------------------------------------------
  const ExifGeoTag = {
    _ascii(str) {
      // EXIF ASCII is 7-bit; replace anything else so readers don't choke
      const clean = String(str || '').replace(/[^\x20-\x7e]/g, '?');
      const out = new Uint8Array(clean.length + 1);
      for (let i = 0; i < clean.length; i++) out[i] = clean.charCodeAt(i);
      return out; // NUL terminated
    },

    _exifDate(d) {
      const p = n => String(n).padStart(2, '0');
      return `${d.getFullYear()}:${p(d.getMonth() + 1)}:${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    },

    _dms(deg) {
      const a = Math.abs(deg);
      const d = Math.floor(a);
      const mFull = (a - d) * 60;
      const m = Math.floor(mFull);
      const s = (mFull - m) * 60;
      return [[d, 1], [m, 1], [Math.round(s * 10000), 10000]];
    },

    /**
     * Build a TIFF/EXIF block (little-endian) with IFD0, Exif IFD and GPS IFD.
     * Each tag: [tag, type, count, valueBytes(Uint8Array)]
     */
    _buildTiff(info) {
      const T = { BYTE: 1, ASCII: 2, SHORT: 3, LONG: 4, RATIONAL: 5 };
      const rationals = list => {
        const b = new Uint8Array(list.length * 8);
        const dv = new DataView(b.buffer);
        list.forEach(([n, d], i) => {
          dv.setUint32(i * 8, n >>> 0, true);
          dv.setUint32(i * 8 + 4, d >>> 0, true);
        });
        return b;
      };
      const short = v => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v, true); return b; };
      const long = v => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); return b; };

      const date = info.date instanceof Date && !isNaN(info.date) ? info.date : new Date();
      const dateStr = this._ascii(this._exifDate(date));

      const ifd0 = [];
      if (info.description) ifd0.push([0x010E, T.ASCII, null, this._ascii(info.description)]);
      ifd0.push([0x0112, T.SHORT, 1, short(1)]);                       // Orientation: upright
      ifd0.push([0x0131, T.ASCII, null, this._ascii('Terania GeoPDF Navigator')]); // Software
      ifd0.push([0x0132, T.ASCII, null, dateStr]);                     // DateTime
      ifd0.push([0x8769, T.LONG, 1, null]);                            // Exif IFD pointer (patched)
      ifd0.push([0x8825, T.LONG, 1, null]);                            // GPS IFD pointer (patched)

      const exif = [
        [0x9000, 7 /* UNDEFINED */, 4, new Uint8Array([0x30, 0x32, 0x33, 0x32])], // ExifVersion 0232
        [0x9003, T.ASCII, null, dateStr],                              // DateTimeOriginal
        [0x9004, T.ASCII, null, dateStr]                               // DateTimeDigitized
      ];

      const gps = [
        [0x0000, T.BYTE, 4, new Uint8Array([2, 3, 0, 0])],             // GPSVersionID
        [0x0001, T.ASCII, null, this._ascii(info.lat < 0 ? 'S' : 'N')],
        [0x0002, T.RATIONAL, 3, rationals(this._dms(info.lat))],
        [0x0003, T.ASCII, null, this._ascii(info.lon < 0 ? 'W' : 'E')],
        [0x0004, T.RATIONAL, 3, rationals(this._dms(info.lon))]
      ];
      if (typeof info.alt === 'number' && isFinite(info.alt)) {
        gps.push([0x0005, T.BYTE, 1, new Uint8Array([info.alt < 0 ? 1 : 0])]);
        gps.push([0x0006, T.RATIONAL, 1, rationals([[Math.round(Math.abs(info.alt) * 100), 100]])]);
      }
      // GPS time stamp (UTC) + date stamp
      const u = date;
      gps.push([0x0007, T.RATIONAL, 3, rationals([[u.getUTCHours(), 1], [u.getUTCMinutes(), 1], [u.getUTCSeconds(), 1]])]);
      if (typeof info.accuracy === 'number' && isFinite(info.accuracy)) {
        gps.push([0x001F, T.RATIONAL, 1, rationals([[Math.round(info.accuracy * 100), 100]])]); // GPSHPositioningError
      }
      gps.push([0x0012, T.ASCII, null, this._ascii('WGS-84')]);       // GPSMapDatum
      const p = n => String(n).padStart(2, '0');
      gps.push([0x001D, T.ASCII, null, this._ascii(`${u.getUTCFullYear()}:${p(u.getUTCMonth() + 1)}:${p(u.getUTCDate())}`)]);

      const sortTags = list => list.sort((a, b) => a[0] - b[0]);
      [ifd0, exif, gps].forEach(sortTags);

      const ifdSize = list => 2 + list.length * 12 + 4;
      const dataSize = list => list.reduce((s, t) => {
        const len = t[3] ? t[3].length : 4;
        return s + (len > 4 ? len + (len & 1) : 0);
      }, 0);

      const off0 = 8;
      const offExif = off0 + ifdSize(ifd0) + dataSize(ifd0);
      const offGps = offExif + ifdSize(exif) + dataSize(exif);
      const total = offGps + ifdSize(gps) + dataSize(gps);

      // Patch pointers
      ifd0.forEach(t => {
        if (t[0] === 0x8769) t[3] = long(offExif);
        if (t[0] === 0x8825) t[3] = long(offGps);
      });

      const buf = new Uint8Array(total);
      const dv = new DataView(buf.buffer);
      buf.set([0x49, 0x49, 0x2A, 0x00], 0); // "II*\0"
      dv.setUint32(4, off0, true);

      const writeIfd = (list, start) => {
        let dataPos = start + ifdSize(list);
        dv.setUint16(start, list.length, true);
        list.forEach((t, i) => {
          const [tag, type, cnt, bytes] = t;
          const e = start + 2 + i * 12;
          const unit = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1 }[type];
          const count = cnt === null ? bytes.length : cnt;
          dv.setUint16(e, tag, true);
          dv.setUint16(e + 2, type, true);
          dv.setUint32(e + 4, count, true);
          const len = unit * count;
          if (len <= 4) {
            buf.set(bytes.subarray(0, len), e + 8);
          } else {
            dv.setUint32(e + 8, dataPos, true);
            buf.set(bytes, dataPos);
            dataPos += len + (len & 1);
          }
        });
        dv.setUint32(start + 2 + list.length * 12, 0, true); // no next IFD
      };
      writeIfd(ifd0, off0);
      writeIfd(exif, offExif);
      writeIfd(gps, offGps);
      return buf;
    },

    /**
     * Return a copy of a JPEG with an EXIF block carrying GPS + time.
     * Existing APP0 (JFIF) / APP1 (EXIF) segments are replaced.
     * @param {Uint8Array} jpeg
     */
    tag(jpeg, info) {
      if (!(jpeg[0] === 0xFF && jpeg[1] === 0xD8)) return jpeg; // not a JPEG
      const tiff = this._buildTiff(info);
      const segLen = 2 + 6 + tiff.length;
      if (segLen > 0xFFFF) return jpeg;

      // Skip leading APP0/APP1 segments of the source
      let pos = 2;
      while (pos + 4 <= jpeg.length && jpeg[pos] === 0xFF && (jpeg[pos + 1] === 0xE0 || jpeg[pos + 1] === 0xE1)) {
        const len = (jpeg[pos + 2] << 8) | jpeg[pos + 3];
        pos += 2 + len;
      }

      const out = new Uint8Array(2 + 2 + segLen + (jpeg.length - pos));
      out[0] = 0xFF; out[1] = 0xD8;
      out[2] = 0xFF; out[3] = 0xE1;
      out[4] = (segLen >> 8) & 0xFF; out[5] = segLen & 0xFF;
      out.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6); // "Exif\0\0"
      out.set(tiff, 12);
      out.set(jpeg.subarray(pos), 12 + tiff.length);
      return out;
    }
  };

  // ------------------------------------------------------------------------
  // ZIP writer (stored entries, UTF-8 names)
  // ------------------------------------------------------------------------
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  class ZipWriter {
    constructor() {
      this.entries = [];
      this._enc = new TextEncoder();
    }

    add(name, data, date = new Date()) {
      const bytes = typeof data === 'string' ? this._enc.encode(data) : data;
      this.entries.push({ name, nameBytes: this._enc.encode(name), bytes, crc: crc32(bytes), date });
    }

    _dos(d) {
      const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
      const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
      return { time, date };
    }

    toBlob(type = 'application/zip') {
      const parts = [];
      const central = [];
      let offset = 0;

      for (const e of this.entries) {
        const { time, date } = this._dos(e.date);
        const lh = new Uint8Array(30 + e.nameBytes.length);
        const dv = new DataView(lh.buffer);
        dv.setUint32(0, 0x04034b50, true);
        dv.setUint16(4, 20, true);          // version needed
        dv.setUint16(6, 0x0800, true);      // UTF-8 names
        dv.setUint16(8, 0, true);           // stored
        dv.setUint16(10, time, true);
        dv.setUint16(12, date, true);
        dv.setUint32(14, e.crc, true);
        dv.setUint32(18, e.bytes.length, true);
        dv.setUint32(22, e.bytes.length, true);
        dv.setUint16(26, e.nameBytes.length, true);
        dv.setUint16(28, 0, true);
        lh.set(e.nameBytes, 30);
        parts.push(lh, e.bytes);

        const ch = new Uint8Array(46 + e.nameBytes.length);
        const cv = new DataView(ch.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);          // version made by
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0800, true);
        cv.setUint16(10, 0, true);
        cv.setUint16(12, time, true);
        cv.setUint16(14, date, true);
        cv.setUint32(16, e.crc, true);
        cv.setUint32(20, e.bytes.length, true);
        cv.setUint32(24, e.bytes.length, true);
        cv.setUint16(28, e.nameBytes.length, true);
        cv.setUint32(42, offset, true);
        ch.set(e.nameBytes, 46);
        central.push(ch);

        offset += lh.length + e.bytes.length;
      }

      const cdSize = central.reduce((s, c) => s + c.length, 0);
      const end = new Uint8Array(22);
      const ev = new DataView(end.buffer);
      ev.setUint32(0, 0x06054b50, true);
      ev.setUint16(8, this.entries.length, true);
      ev.setUint16(10, this.entries.length, true);
      ev.setUint32(12, cdSize, true);
      ev.setUint32(16, offset, true);

      return new Blob([...parts, ...central, end], { type });
    }
  }

  // ------------------------------------------------------------------------
  // Exporter
  // ------------------------------------------------------------------------
  const xmlEsc = s => String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');

  const csvCell = v => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };

  const safeName = s => String(s || 'pin')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'pin';

  // KML colours are aabbggrr
  const CATEGORY_COLOURS = {
    'Boundary Mark': { hex: '#d93838', kml: 'ff3838d9' },
    'Control Point': { hex: '#7b3fbf', kml: 'ffbf3f7b' },
    'Asset / Pit': { hex: '#1f6fd1', kml: 'ffd16f1f' },
    'Hazard': { hex: '#f08c00', kml: 'ff008cf0' },
    'Inspection': { hex: '#143733', kml: 'ff333714' }
  };
  const DEFAULT_COLOUR = { hex: '#143733', kml: 'ff333714' };
  const colourFor = cat => CATEGORY_COLOURS[cat] || DEFAULT_COLOUR;

  class PinExporter {
    /**
     * @param {PinPhotoStore} store
     * @param {object} meta { title, crsName, gridLabel }
     */
    constructor(store, meta = {}) {
      this.store = store;
      this.meta = meta;
    }

    /** Collect photo bytes for every pin, geotagged, with export file names. */
    async _collectPhotos(waypoints, folder, onProgress) {
      const byPin = new Map();
      const files = [];
      const used = new Set();
      let done = 0;
      const total = waypoints.reduce((s, w) => s + ((w.photos && w.photos.length) || 0), 0);

      for (let i = 0; i < waypoints.length; i++) {
        const w = waypoints[i];
        const list = [];
        const ids = w.photos || [];
        for (let j = 0; j < ids.length; j++) {
          const rec = await this.store.get(ids[j]);
          done++;
          if (onProgress) onProgress(done, total);
          if (!rec || !rec.blob) continue;
          let base = `${String(i + 1).padStart(3, '0')}_${safeName(w.name)}_${j + 1}`;
          let name = `${base}.jpg`;
          let k = 2;
          while (used.has(name.toLowerCase())) name = `${base}-${k++}.jpg`;
          used.add(name.toLowerCase());

          const raw = new Uint8Array(await rec.blob.arrayBuffer());
          const tagged = ExifGeoTag.tag(raw, {
            lat: w.lat,
            lon: w.lon,
            alt: typeof w.altitude === 'number' ? w.altitude : null,
            accuracy: typeof w.accuracy === 'number' ? w.accuracy : null,
            date: new Date(rec.takenAt || w.timestamp),
            description: `${w.name}${w.category ? ' [' + w.category + ']' : ''}${w.note ? ' - ' + w.note : ''}`.slice(0, 500)
          });
          const path = `${folder}/${name}`;
          files.push({ path, bytes: tagged, date: new Date(rec.takenAt || w.timestamp) });
          list.push(path);
        }
        byPin.set(w.id, list);
      }
      return { byPin, files };
    }

    _num(v, dp) {
      return typeof v === 'number' && isFinite(v) ? Number(v.toFixed(dp)) : null;
    }

    buildCsv(waypoints, photoPaths) {
      const grid = this.meta.gridLabel || 'Grid';
      const head = ['Number', 'Name', 'Category', 'Latitude', 'Longitude',
        `Easting (${grid})`, `Northing (${grid})`, 'Altitude_m', 'GPS_Accuracy_m',
        'Date_Time', 'Notes', 'Photo_Count', 'Photos'];
      const rows = [head.map(csvCell).join(',')];
      waypoints.forEach((w, i) => {
        const photos = (photoPaths && photoPaths.get(w.id)) || [];
        rows.push([
          i + 1, w.name, w.category,
          w.lat.toFixed(8), w.lon.toFixed(8),
          typeof w.easting === 'number' ? w.easting.toFixed(3) : '',
          typeof w.northing === 'number' ? w.northing.toFixed(3) : '',
          typeof w.altitude === 'number' ? w.altitude.toFixed(2) : '',
          typeof w.accuracy === 'number' ? w.accuracy.toFixed(1) : '',
          w.timestamp, w.note || '', photos.length, photos.join('; ')
        ].map(csvCell).join(','));
      });
      // BOM so Excel opens UTF-8 names correctly
      return '﻿' + rows.join('\r\n') + '\r\n';
    }

    buildGeoJson(waypoints, photoPaths) {
      return JSON.stringify({
        type: 'FeatureCollection',
        name: safeName(this.meta.title || 'Terania_Field_Pins'),
        features: waypoints.map((w, i) => ({
          type: 'Feature',
          geometry: {
            type: 'Point',
            coordinates: typeof w.altitude === 'number'
              ? [this._num(w.lon, 8), this._num(w.lat, 8), this._num(w.altitude, 2)]
              : [this._num(w.lon, 8), this._num(w.lat, 8)]
          },
          properties: {
            number: i + 1,
            id: w.id,
            name: w.name,
            category: w.category,
            note: w.note || '',
            easting: this._num(w.easting, 3),
            northing: this._num(w.northing, 3),
            grid_crs: this.meta.crsName || null,
            gps_accuracy_m: this._num(w.accuracy, 1),
            timestamp: w.timestamp,
            photo_count: ((photoPaths && photoPaths.get(w.id)) || []).length,
            photos: ((photoPaths && photoPaths.get(w.id)) || []).join('; '),
            photo_1: ((photoPaths && photoPaths.get(w.id)) || [])[0] || null
          }
        }))
      }, null, 2);
    }

    buildKml(waypoints, photoPaths) {
      const cats = [...new Set(waypoints.map(w => w.category || 'Pin'))];
      const styleId = c => 'cat-' + safeName(c);
      const styles = cats.map(c => `
    <Style id="${styleId(c)}">
      <IconStyle>
        <color>${colourFor(c).kml}</color>
        <scale>1.1</scale>
        <Icon><href>http://maps.google.com/mapfiles/kml/paddle/wht-blank.png</href></Icon>
        <hotSpot x="0.5" y="0" xunits="fraction" yunits="fraction"/>
      </IconStyle>
      <BalloonStyle><text>$[description]</text></BalloonStyle>
    </Style>`).join('');

      const grid = this.meta.gridLabel || 'Grid';
      const placemarks = waypoints.map((w, i) => {
        const photos = (photoPaths && photoPaths.get(w.id)) || [];
        const when = new Date(w.timestamp);
        const rows = [
          ['Category', w.category],
          ['Lat / Lon', `${w.lat.toFixed(7)}, ${w.lon.toFixed(7)}`],
          typeof w.easting === 'number' ? [`E / N (${grid})`, `${w.easting.toFixed(2)} / ${w.northing.toFixed(2)}`] : null,
          typeof w.accuracy === 'number' ? ['GPS accuracy', `&#177; ${w.accuracy.toFixed(1)} m`] : null,
          ['Recorded', isNaN(when) ? w.timestamp : when.toLocaleString('en-AU')],
          w.note ? ['Notes', w.note] : null
        ].filter(Boolean).map(([k, v]) => `<tr><td style="font-weight:bold;padding-right:8px;vertical-align:top">${xmlEsc(k)}</td><td>${k === 'GPS accuracy' ? v : xmlEsc(v)}</td></tr>`).join('');
        const imgs = photos.map(p => `<p><a href="${xmlEsc(p)}"><img src="${xmlEsc(p)}" width="420"/></a></p>`).join('');
        const desc = `<div style="font-family:Arial,sans-serif;font-size:13px;max-width:440px"><table>${rows}</table>${imgs}</div>`;
        const ext = [
          ['number', i + 1], ['category', w.category], ['note', w.note || ''],
          ['easting', typeof w.easting === 'number' ? w.easting.toFixed(3) : ''],
          ['northing', typeof w.northing === 'number' ? w.northing.toFixed(3) : ''],
          ['gps_accuracy_m', typeof w.accuracy === 'number' ? w.accuracy.toFixed(1) : ''],
          ['photos', photos.join('; ')]
        ].map(([k, v]) => `<Data name="${k}"><value>${xmlEsc(v)}</value></Data>`).join('');
        const alt = typeof w.altitude === 'number' ? w.altitude.toFixed(2) : '0';
        return `
    <Placemark>
      <name>${xmlEsc(w.name)}</name>
      <TimeStamp><when>${xmlEsc(w.timestamp)}</when></TimeStamp>
      <styleUrl>#${styleId(w.category || 'Pin')}</styleUrl>
      <description><![CDATA[${desc.replace(/]]>/g, ']]&gt;')}]]></description>
      <ExtendedData>${ext}</ExtendedData>
      <Point><coordinates>${w.lon.toFixed(8)},${w.lat.toFixed(8)},${alt}</coordinates></Point>
    </Placemark>`;
      }).join('');

      return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${xmlEsc(this.meta.title || 'Field pins')}</name>
    <description>${xmlEsc(`Exported from Terania GeoPDF Navigator on ${new Date().toLocaleString('en-AU')}. ${waypoints.length} pin(s).`)}</description>${styles}${placemarks}
  </Document>
</kml>
`;
    }

    /** KMZ: doc.kml + files/*.jpg (Google Earth's convention for embedded images). */
    async buildKmz(waypoints, onProgress) {
      const { byPin, files } = await this._collectPhotos(waypoints, 'files', onProgress);
      const zip = new ZipWriter();
      zip.add('doc.kml', this.buildKml(waypoints, byPin)); // must be the first entry
      files.forEach(f => zip.add(f.path, f.bytes, f.date));
      return zip.toBlob('application/vnd.google-earth.kmz');
    }

    /** GIS package: GeoJSON + CSV + KML + photos/ + README. */
    async buildZip(waypoints, onProgress) {
      const { byPin, files } = await this._collectPhotos(waypoints, 'photos', onProgress);
      const base = safeName(this.meta.title || 'pins');
      const zip = new ZipWriter();
      zip.add(`${base}_pins.geojson`, this.buildGeoJson(waypoints, byPin));
      zip.add(`${base}_pins.csv`, this.buildCsv(waypoints, byPin));
      zip.add(`${base}_pins.kml`, this.buildKml(waypoints, byPin));
      files.forEach(f => zip.add(f.path, f.bytes, f.date));
      zip.add('README.txt', [
        'Terania GeoPDF Navigator - field pins export',
        `Exported: ${new Date().toLocaleString('en-AU')}`,
        `Pins: ${waypoints.length}   Photos: ${files.length}`,
        this.meta.crsName ? `Grid coordinates: ${this.meta.crsName}` : '',
        '',
        'Files',
        `  ${base}_pins.csv      Open in Excel. One row per pin, photo file names in the Photos column.`,
        `  ${base}_pins.geojson  Drag into QGIS / ArcGIS Pro. Lat/lon are WGS84 (EPSG:4326).`,
        `  ${base}_pins.kml      Opens in Google Earth with photos in each pin's balloon`,
        '                        (keep it next to the photos folder).',
        '  photos/               Every photo, named <pin number>_<pin name>_<n>.jpg.',
        '                        Each photo has the pin position written into it (EXIF GPS),',
        '                        so photo apps and GIS photo importers place it on a map by itself.',
        '',
        'Keep the folder structure as is: the CSV, GeoJSON and KML refer to photos by relative path.'
      ].filter(l => l !== null).join('\r\n'));
      return zip.toBlob('application/zip');
    }
  }

  window.PinPhotoStore = PinPhotoStore;
  window.PinPhotoProcessor = PinPhotoProcessor;
  window.ExifGeoTag = ExifGeoTag;
  window.ZipWriter = ZipWriter;
  window.PinExporter = PinExporter;
  window.PinCategoryColour = colourFor;
})();
