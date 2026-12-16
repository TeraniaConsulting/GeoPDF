/**
 * declination.js
 * Magnetic declination (variation) from the World Magnetic Model 2025 (WMM2025,
 * valid 2025-2030). Phone compasses point to MAGNETIC north; around northern
 * NSW that is ~11-12 degrees east of true north, so without this correction the
 * heading arrow would be visibly wrong against the plan and would swing when the
 * app blends from the compass to the GPS course (which is true north).
 *
 * WMM2025 coefficients: NOAA NCEI / British Geological Survey (public domain).
 * Exposes window.MagneticDeclination.get(lat, lon[, date]) -> degrees, east positive.
 */
(function () {
  const EPOCH = 2025.0;
  const N = 12;

  const G = [
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [-29351.8, -1410.8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [-2556.6, 2951.1, 1649.3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [1361.0, -2404.1, 1243.8, 453.6, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [895.0, 799.5, 55.7, -281.1, 12.1, 0, 0, 0, 0, 0, 0, 0, 0],
    [-233.2, 368.9, 187.2, -138.7, -142.0, 20.9, 0, 0, 0, 0, 0, 0, 0],
    [64.4, 63.8, 76.9, -115.7, -40.9, 14.9, -60.7, 0, 0, 0, 0, 0, 0],
    [79.5, -77.0, -8.8, 59.3, 15.8, 2.5, -11.1, 14.2, 0, 0, 0, 0, 0],
    [23.2, 10.8, -17.5, 2.0, -21.7, 16.9, 15.0, -16.8, 0.9, 0, 0, 0, 0],
    [4.6, 7.8, 3.0, -0.2, -2.5, -13.1, 2.4, 8.6, -8.7, -12.9, 0, 0, 0],
    [-1.3, -6.4, 0.2, 2.0, -1.0, -0.6, -0.9, 1.5, 0.9, -2.7, -3.9, 0, 0],
    [2.9, -1.5, -2.5, 2.4, -0.6, -0.1, -0.6, -0.1, 1.1, -1.0, -0.2, 2.6, 0],
    [-2.0, -0.2, 0.3, 1.2, -1.3, 0.6, 0.6, 0.5, -0.1, -0.4, -0.2, -1.3, -0.7]
  ];
  const H = [
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 4545.4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, -3133.6, -815.1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, -56.6, 237.5, -549.5, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 278.6, -133.9, 212.0, -375.6, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 45.4, 220.2, -122.9, 43.0, 106.1, 0, 0, 0, 0, 0, 0, 0],
    [0, -18.4, 16.8, 48.8, -59.8, 10.9, 72.7, 0, 0, 0, 0, 0, 0],
    [0, -48.9, -14.4, -1.0, 23.4, -7.4, -25.1, -2.3, 0, 0, 0, 0, 0],
    [0, 7.1, -12.6, 11.4, -9.7, 12.7, 0.7, -5.2, 3.9, 0, 0, 0, 0],
    [0, -24.8, 12.2, 8.3, -3.3, -5.2, 7.2, -0.6, 0.8, 10.0, 0, 0, 0],
    [0, 3.3, 0.0, 2.4, 5.3, -9.1, 0.4, -4.2, -3.8, 0.9, -9.1, 0, 0],
    [0, 0, 2.9, -0.6, 0.2, 0.5, -0.3, -1.2, -1.7, -2.9, -1.8, -2.3, 0],
    [0, -1.3, 0.7, 1.0, -1.4, 0.0, 0.6, -0.1, 0.8, 0.1, -1.0, 0.1, 0.2]
  ];
  const GT = [
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [12.0, 9.7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [-11.6, -5.2, -8.0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [-1.3, -4.2, 0.4, -15.6, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [-1.6, -2.4, -6.0, 5.6, -7.0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0.6, 1.4, 0.0, 0.6, 2.2, 0.9, 0, 0, 0, 0, 0, 0, 0],
    [-0.2, -0.4, 0.9, 1.2, -0.9, 0.3, 0.9, 0, 0, 0, 0, 0, 0],
    [0, -0.1, -0.1, 0.5, -0.1, -0.8, -0.8, 0.8, 0, 0, 0, 0, 0],
    [-0.1, 0.2, 0.0, 0.5, -0.1, 0.3, 0.2, 0, 0.2, 0, 0, 0, 0],
    [0, -0.1, 0.1, 0.3, -0.3, 0, 0.3, -0.1, 0.1, -0.1, 0, 0, 0],
    [0.1, 0.0, 0.1, 0.1, 0, -0.3, 0, -0.1, -0.1, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, -0.1, 0, 0, -0.1, -0.1, -0.1, -0.1, 0],
    [0, 0, 0, 0, 0, 0, 0.1, 0, 0, 0, -0.1, 0, -0.1]
  ];
  const HT = [
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, -21.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, -27.7, -12.1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 4.0, -0.3, -4.1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, -1.1, 4.1, 1.6, -4.4, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, -0.5, 2.2, 0.4, 1.7, 1.9, 0, 0, 0, 0, 0, 0, 0],
    [0, 0.3, -1.6, -0.4, 0.9, 0.7, 0.9, 0, 0, 0, 0, 0, 0],
    [0, 0.6, 0.5, -0.8, 0.0, -1.0, 0.6, -0.2, 0, 0, 0, 0, 0],
    [0, -0.2, 0.5, -0.4, 0.4, -0.5, -0.6, 0.3, 0.2, 0, 0, 0, 0],
    [0, -0.3, 0.3, -0.3, 0.3, 0.2, -0.1, -0.2, 0.4, 0.1, 0, 0, 0],
    [0, 0, 0, -0.2, 0.1, -0.1, 0.1, 0.0, -0.1, 0.2, 0, 0, 0],
    [0, 0, 0.1, 0, 0.1, 0, 0, 0.1, 0, 0, 0, 0, 0],
    [0, 0, 0, -0.1, 0.1, 0, 0, 0, 0, 0, 0, 0, -0.1]
  ];

  function decimalYear(date) {
    const y = date.getUTCFullYear();
    const start = Date.UTC(y, 0, 1);
    const end = Date.UTC(y + 1, 0, 1);
    return y + (date.getTime() - start) / (end - start);
  }

  function declination(latDeg, lonDeg, date) {
    const year = decimalYear(date || new Date());
    const t = year - EPOCH;
    const alt = 0; // km; the effect of elevation on declination is negligible here

    const a = 6378.137, b = 6356.7523142, re = 6371.2;
    const rl = latDeg * Math.PI / 180, rn = lonDeg * Math.PI / 180;
    const sl = Math.sin(rl), cl = Math.cos(rl);
    const a2 = a * a, b2 = b * b, c2 = a2 - b2, a4 = a2 * a2, b4 = b2 * b2, c4 = a4 - b4;

    // Geodetic -> geocentric
    const q = Math.sqrt(a2 - c2 * sl * sl);
    const q1 = alt * q;
    const q2 = Math.pow((q1 + a2) / (q1 + b2), 2);
    const ct = sl / Math.sqrt(q2 * cl * cl + sl * sl);
    const st = Math.sqrt(1 - ct * ct);
    const r = Math.sqrt(alt * alt + 2 * q1 + (a4 - c4 * sl * sl) / (q * q));
    const d = Math.sqrt(a2 * cl * cl + b2 * sl * sl);
    const ca = (alt + d) / r;
    const sa = c2 * cl * sl / (r * d);

    // Schmidt semi-normalised associated Legendre functions and d/dtheta
    const P = [], dP = [];
    for (let i = 0; i <= N; i++) { P.push(new Array(N + 1).fill(0)); dP.push(new Array(N + 1).fill(0)); }
    P[0][0] = 1;
    for (let n = 1; n <= N; n++) {
      for (let m = 0; m <= n; m++) {
        if (m === n) {
          if (n === 1) { P[1][1] = st; dP[1][1] = ct; }
          else {
            const k = Math.sqrt((2 * n - 1) / (2 * n));
            P[n][n] = k * st * P[n - 1][n - 1];
            dP[n][n] = k * (st * dP[n - 1][n - 1] + ct * P[n - 1][n - 1]);
          }
        } else {
          const has2 = n - 2 >= m;
          const k1 = has2 ? Math.sqrt((n - 1) * (n - 1) - m * m) : 0;
          const p2 = has2 ? P[n - 2][m] : 0;
          const d2 = has2 ? dP[n - 2][m] : 0;
          const den = Math.sqrt(n * n - m * m);
          P[n][m] = ((2 * n - 1) * ct * P[n - 1][m] - k1 * p2) / den;
          dP[n][m] = ((2 * n - 1) * (ct * dP[n - 1][m] - st * P[n - 1][m]) - k1 * d2) / den;
        }
      }
    }

    let br = 0, bt = 0, bp = 0;
    for (let n = 1; n <= N; n++) {
      const ar = Math.pow(re / r, n + 2);
      for (let m = 0; m <= n; m++) {
        const g = G[n][m] + t * GT[n][m];
        const h = H[n][m] + t * HT[n][m];
        const cm = Math.cos(m * rn), sm = Math.sin(m * rn);
        br += (n + 1) * ar * (g * cm + h * sm) * P[n][m];
        bt -= ar * (g * cm + h * sm) * dP[n][m];
        bp += ar * m * (g * sm - h * cm) * P[n][m];
      }
    }
    bp /= st;
    const X = -bt * ca - br * sa; // north
    const Y = bp;                 // east
    return Math.atan2(Y, X) * 180 / Math.PI;
  }

  // Declination changes by well under 0.01 deg over a site, so cache coarsely
  let cacheKey = null, cacheVal = 0;
  window.MagneticDeclination = {
    get(lat, lon, date) {
      if (lat === null || lon === null || isNaN(lat) || isNaN(lon)) return 0;
      const key = lat.toFixed(2) + ',' + lon.toFixed(2);
      if (key !== cacheKey || date) {
        cacheVal = declination(lat, lon, date);
        cacheKey = date ? null : key;
      }
      return cacheVal;
    }
  };
})();
