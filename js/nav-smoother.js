/**
 * nav-smoother.js
 * Smooth, navigation-app style motion for the GPS arrow.
 *
 * Raw phone GPS arrives roughly once a second and wanders by several metres
 * between fixes, and raw compass readings shake by several degrees many times
 * a second. Drawing either directly makes the arrow jump and jitter.
 *
 * This module:
 *  - Runs a constant-velocity Kalman filter over GPS fixes (in local metres),
 *    weighting each fix by its reported accuracy and rejecting wild outliers.
 *  - Predicts the position forward between fixes so the arrow glides at the
 *    screen refresh rate instead of stepping once a second.
 *  - Smooths the heading on the circle (no 359° -> 0° spin) and blends from the
 *    compass (standing / walking slowly) to the GPS course (moving faster).
 *  - Drives a single requestAnimationFrame loop that hands the app an eased
 *    position + heading every frame.
 */

const EARTH_R = 6378137;
const DEG = Math.PI / 180;

/** Normalise an angle to [0, 360) */
function norm360(a) {
  return ((a % 360) + 360) % 360;
}

/** Signed shortest difference b - a in degrees, in (-180, 180] */
function angleDiff(a, b) {
  let d = norm360(b) - norm360(a);
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/**
 * Constant-velocity Kalman filter in a local East/North plane (metres).
 * State: [x, y, vx, vy]. Covariance kept as a full 4x4 matrix.
 */
class PositionKalman {
  constructor(opts = {}) {
    // Process noise: how quickly the operator can change speed (m/s^2).
    this.accelNoise = opts.accelNoise || 0.8;
    this.reset();
  }

  reset() {
    this.origin = null; // { lat, lon }
    this.x = null;      // [x, y, vx, vy]
    this.P = null;      // 4x4
    this.t = null;      // seconds
    this.rejects = 0;
  }

  get initialised() {
    return this.x !== null;
  }

  toLocal(lat, lon) {
    const o = this.origin;
    return {
      x: (lon - o.lon) * DEG * EARTH_R * Math.cos(o.lat * DEG),
      y: (lat - o.lat) * DEG * EARTH_R
    };
  }

  toLatLon(x, y) {
    const o = this.origin;
    return {
      lat: o.lat + (y / EARTH_R) / DEG,
      lon: o.lon + (x / (EARTH_R * Math.cos(o.lat * DEG))) / DEG
    };
  }

  /** Predict the state forward by dt seconds (in place) */
  _predict(dt) {
    if (dt <= 0) return;
    const [x, y, vx, vy] = this.x;
    this.x = [x + vx * dt, y + vy * dt, vx, vy];

    // P = F P F^T + Q, with F = [[1,0,dt,0],[0,1,0,dt],[0,0,1,0],[0,0,0,1]]
    const P = this.P;
    const FP = [
      [P[0][0] + dt * P[2][0], P[0][1] + dt * P[2][1], P[0][2] + dt * P[2][2], P[0][3] + dt * P[2][3]],
      [P[1][0] + dt * P[3][0], P[1][1] + dt * P[3][1], P[1][2] + dt * P[3][2], P[1][3] + dt * P[3][3]],
      [P[2][0], P[2][1], P[2][2], P[2][3]],
      [P[3][0], P[3][1], P[3][2], P[3][3]]
    ];
    const N = [
      [FP[0][0] + dt * FP[0][2], FP[0][1] + dt * FP[0][3], FP[0][2], FP[0][3]],
      [FP[1][0] + dt * FP[1][2], FP[1][1] + dt * FP[1][3], FP[1][2], FP[1][3]],
      [FP[2][0] + dt * FP[2][2], FP[2][1] + dt * FP[2][3], FP[2][2], FP[2][3]],
      [FP[3][0] + dt * FP[3][2], FP[3][1] + dt * FP[3][3], FP[3][2], FP[3][3]]
    ];

    // Let the filter react faster when moving quickly (vehicles), stay calm on foot
    const spd = Math.hypot(this.x[2], this.x[3]);
    const a = this.accelNoise * (1 + Math.min(spd / 5, 1) * 2.5);
    const q = a * a;
    const dt2 = dt * dt, dt3 = dt2 * dt / 2, dt4 = dt2 * dt2 / 4;
    N[0][0] += dt4 * q; N[0][2] += dt3 * q; N[2][0] += dt3 * q; N[2][2] += dt2 * q;
    N[1][1] += dt4 * q; N[1][3] += dt3 * q; N[3][1] += dt3 * q; N[3][3] += dt2 * q;
    this.P = N;
  }

  /**
   * Feed a GPS fix.
   * @returns {boolean} false if the fix was rejected as an outlier
   */
  update(lat, lon, accuracy, tSec) {
    const sigma = Math.max(accuracy || 10, 1.5);
    const R = sigma * sigma;

    // (Re)initialise on first fix, after a long gap, or after repeated rejections
    if (!this.initialised || tSec - this.t > 30 || this.rejects >= 3) {
      this.origin = { lat, lon };
      this.x = [0, 0, 0, 0];
      this.P = [
        [R, 0, 0, 0],
        [0, R, 0, 0],
        [0, 0, 4, 0],
        [0, 0, 0, 4]
      ];
      this.t = tSec;
      this.rejects = 0;
      return true;
    }

    // Keep the local origin close so the flat-earth approximation stays exact
    const est = this.toLatLon(this.x[0], this.x[1]);
    const dist = Math.hypot(this.x[0], this.x[1]);
    if (dist > 2000) {
      this.origin = { lat: est.lat, lon: est.lon };
      this.x = [0, 0, this.x[2], this.x[3]];
    }

    const dt = Math.min(Math.max(tSec - this.t, 0), 10);
    this._predict(dt);
    this.t = tSec;

    const z = this.toLocal(lat, lon);
    const P = this.P;
    const ix = z.x - this.x[0];
    const iy = z.y - this.x[1];
    const S00 = P[0][0] + R, S01 = P[0][1], S10 = P[1][0], S11 = P[1][1] + R;
    const det = S00 * S11 - S01 * S10;
    if (!(det > 0)) return true;
    const Si = [[S11 / det, -S01 / det], [-S10 / det, S00 / det]];

    // Outlier gate (Mahalanobis distance^2, 2 DOF; 16 ~ 4 sigma)
    const m2 = ix * (Si[0][0] * ix + Si[0][1] * iy) + iy * (Si[1][0] * ix + Si[1][1] * iy);
    if (m2 > 16) {
      this.rejects++;
      return false;
    }
    this.rejects = 0;

    // K = P H^T S^-1  (H picks x, y)
    const K = [];
    for (let i = 0; i < 4; i++) {
      K.push([
        P[i][0] * Si[0][0] + P[i][1] * Si[1][0],
        P[i][0] * Si[0][1] + P[i][1] * Si[1][1]
      ]);
    }
    for (let i = 0; i < 4; i++) {
      this.x[i] += K[i][0] * ix + K[i][1] * iy;
    }
    // P = (I - K H) P
    const NP = [];
    for (let i = 0; i < 4; i++) {
      NP.push([]);
      for (let j = 0; j < 4; j++) {
        NP[i].push(P[i][j] - K[i][0] * P[0][j] - K[i][1] * P[1][j]);
      }
    }
    this.P = NP;
    return true;
  }

  /** Position predicted to time tSec without changing the filter state */
  predictAt(tSec, maxAhead = 2) {
    if (!this.initialised) return null;
    const dt = Math.min(Math.max(tSec - this.t, 0), maxAhead);
    const speed = Math.hypot(this.x[2], this.x[3]);
    // Below walking pace the velocity estimate is mostly GPS noise: don't let
    // the arrow creep around while the operator is standing still.
    const ramp = Math.min(Math.max((speed - 0.3) / 0.5, 0), 1);
    const x = this.x[0] + this.x[2] * dt * ramp;
    const y = this.x[1] + this.x[3] * dt * ramp;
    const ll = this.toLatLon(x, y);
    const course = norm360(Math.atan2(this.x[2], this.x[3]) / DEG);
    return { lat: ll.lat, lon: ll.lon, speed, course };
  }
}

/**
 * NavSmoother: owns the filters and the animation loop.
 * Usage:
 *   const nav = new NavSmoother();
 *   nav.pushFix(pos);            // every GPS fix
 *   nav.pushCompass(deg);        // every compass reading
 *   nav.onFrame(state => ...);   // { lat, lon, heading, accuracy, speed }
 */
class NavSmoother {
  constructor(opts = {}) {
    this.kalman = new PositionKalman(opts);
    this.frameCallbacks = [];

    // Target values from the sensors
    this.compassHeading = null;   // smoothed compass (deg)
    this.compassTime = 0;
    this.gpsCourse = null;        // GPS course over ground (deg)
    this.lastAccuracy = null;

    // Displayed (eased) values
    this.display = null;          // { lat, lon }
    this.displayHeading = null;   // unwrapped degrees (can go past 360 for smooth CSS)
    this.displayAccuracy = null;

    this._raf = null;
    this._lastFrame = null;
    this._loop = this._loop.bind(this);
  }

  onFrame(cb) {
    this.frameCallbacks.push(cb);
  }

  reset() {
    this.kalman.reset();
    this.display = null;
    this.displayAccuracy = null;
    this.gpsCourse = null;
  }

  /** Feed a GPS fix ({ lat, lon, accuracy, timestamp, heading, speed(km/h) }) */
  pushFix(pos) {
    const t = performance.now() / 1000;
    const accepted = this.kalman.update(pos.lat, pos.lon, pos.accuracy, t);
    if (!accepted) return false;
    this.lastAccuracy = pos.accuracy;

    // GPS course: trust the device's own course when it is moving
    const speedMs = (pos.speed || 0) / 3.6;
    if (pos.gpsCourse !== null && pos.gpsCourse !== undefined && speedMs > 1) {
      this.gpsCourse = pos.gpsCourse;
    } else {
      const p = this.kalman.predictAt(t, 0);
      if (p && p.speed > 1.2) this.gpsCourse = p.course;
    }

    if (!this.display) {
      this.display = { lat: pos.lat, lon: pos.lon };
      this.displayAccuracy = pos.accuracy;
    }
    this._ensureLoop();
    return true;
  }

  /** Feed a raw compass reading in degrees clockwise from north */
  pushCompass(deg) {
    if (deg === null || isNaN(deg)) return;
    const now = performance.now();
    if (this.compassHeading === null) {
      this.compassHeading = deg;
    } else {
      // Low-pass on the circle. Time-based so 20 Hz and 60 Hz sensors behave alike.
      const dt = Math.min((now - this.compassTime) / 1000, 0.5);
      const alpha = 1 - Math.exp(-dt / 0.18);
      const d = angleDiff(this.compassHeading, deg);
      // Ignore sub-degree shimmer entirely
      if (Math.abs(d) > 0.6) {
        this.compassHeading = norm360(this.compassHeading + d * alpha);
      }
    }
    this.compassTime = now;
    this._ensureLoop();
  }

  /** The heading we want the arrow to point at right now */
  targetHeading(speedMs) {
    const compassFresh = this.compassHeading !== null && (performance.now() - this.compassTime) < 3000;
    const course = this.gpsCourse;

    if (course === null && !compassFresh) return null;
    if (course === null) return this.compassHeading;
    if (!compassFresh) return speedMs > 0.8 ? course : null;

    // Blend: compass when standing/walking slowly, GPS course when clearly moving
    // (vehicles and the inside of a ute play havoc with magnetometers).
    const w = Math.min(Math.max((speedMs - 1.5) / 2.5, 0), 1); // 0 at 1.5 m/s, 1 at 4 m/s
    return norm360(this.compassHeading + angleDiff(this.compassHeading, course) * w);
  }

  _ensureLoop() {
    if (this._raf === null) {
      this._lastFrame = null;
      this._raf = requestAnimationFrame(this._loop);
    }
  }

  stop() {
    if (this._raf !== null) cancelAnimationFrame(this._raf);
    this._raf = null;
  }

  _loop(nowMs) {
    this._raf = requestAnimationFrame(this._loop);
    const dt = this._lastFrame === null ? 0.016 : Math.min((nowMs - this._lastFrame) / 1000, 0.25);
    this._lastFrame = nowMs;

    const pred = this.kalman.predictAt(performance.now() / 1000, 1.5);
    if (pred && this.display) {
      // Ease the drawn position toward the predicted one (time constant ~0.25 s)
      const k = 1 - Math.exp(-dt / 0.25);
      const dLat = pred.lat - this.display.lat;
      const dLon = pred.lon - this.display.lon;
      const jumpM = Math.hypot(dLat * DEG * EARTH_R, dLon * DEG * EARTH_R * Math.cos(pred.lat * DEG));
      if (jumpM > 250) {
        // Teleport for huge corrections (first lock / filter reset)
        this.display = { lat: pred.lat, lon: pred.lon };
      } else {
        this.display = { lat: this.display.lat + dLat * k, lon: this.display.lon + dLon * k };
      }
      if (this.lastAccuracy !== null) {
        this.displayAccuracy += (this.lastAccuracy - this.displayAccuracy) * (1 - Math.exp(-dt / 0.6));
      }
    }

    const speedMs = pred ? pred.speed : 0;
    const target = this.targetHeading(speedMs);
    if (target !== null) {
      if (this.displayHeading === null) {
        this.displayHeading = target;
      } else {
        const k = 1 - Math.exp(-dt / 0.12);
        // Unwrapped accumulate: the arrow always turns the short way round
        this.displayHeading += angleDiff(this.displayHeading, target) * k;
      }
    }

    const state = {
      lat: this.display ? this.display.lat : null,
      lon: this.display ? this.display.lon : null,
      accuracy: this.displayAccuracy,
      heading: this.displayHeading === null ? null : norm360(this.displayHeading),
      headingUnwrapped: this.displayHeading,
      speedMs
    };
    this.frameCallbacks.forEach(cb => cb(state));
  }
}

window.NavSmoother = NavSmoother;
window.NavMath = { norm360, angleDiff };
