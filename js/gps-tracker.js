/**
 * gps-tracker.js
 * Real-time Device Geolocation and Compass Orientation Engine.
 * - Manages high-accuracy GPS watchPosition
 * - Manages device orientation / magnetic compass heading
 * - Computes signal quality, accuracy, speed, altitude
 * - Supports simulated walk mode for indoor/office testing
 */

class GPSTracker {
  constructor(options = {}) {
    this.options = Object.assign({
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 15000
    }, options);

    this.watchId = null;
    this.currentPosition = null;
    this.currentHeading = null;
    this.isWatching = false;
    this.isSimulating = false;
    this.simInterval = null;
    this.followUser = true;

    // Listeners: (pos) => void
    this.onLocationCallbacks = [];
    this.onHeadingCallbacks = [];
    this.onErrorCallbacks = [];
    this.onStatusCallbacks = [];

    this._setupOrientation();
  }

  /**
   * Register location update callback
   */
  onLocation(cb) {
    this.onLocationCallbacks.push(cb);
  }

  /**
   * Register heading/compass update callback
   */
  onHeading(cb) {
    this.onHeadingCallbacks.push(cb);
  }

  /**
   * Register error callback
   */
  onError(cb) {
    this.onErrorCallbacks.push(cb);
  }

  /**
   * Register status change callback
   */
  onStatusChange(cb) {
    this.onStatusCallbacks.push(cb);
  }

  /**
   * Start tracking device position
   */
  start() {
    if (this.isWatching) return;

    if (!('geolocation' in navigator)) {
      this._emitError('Geolocation is not supported by your browser or device.');
      return;
    }

    this._emitStatus('acquiring', 'Acquiring GPS satellite fix...');

    this.watchId = navigator.geolocation.watchPosition(
      pos => this._handlePosition(pos),
      err => this._handleError(err),
      this.options
    );

    this.isWatching = true;
  }

  /**
   * Stop tracking
   */
  stop() {
    if (this.watchId !== null) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
    this.stopSimulation();
    this.isWatching = false;
    this._emitStatus('stopped', 'GPS tracking stopped');
  }

  /**
   * Handle incoming browser geolocation position
   */
  _handlePosition(pos) {
    // While the simulated walk runs, real fixes would fight it on screen
    if (this.isSimulating) return;
    const coords = pos.coords;
    const accuracy = coords.accuracy || 10;

    let quality = 'good';
    if (accuracy <= 5) quality = 'excellent';
    else if (accuracy <= 15) quality = 'good';
    else if (accuracy <= 30) quality = 'fair';
    else quality = 'poor';

    const cleanPos = {
      lat: coords.latitude,
      lon: coords.longitude,
      accuracy: accuracy,
      altitude: coords.altitude !== null ? coords.altitude : null,
      altitudeAccuracy: coords.altitudeAccuracy || null,
      heading: coords.heading !== null && !isNaN(coords.heading) ? coords.heading : this.currentHeading,
      // Course over ground straight from the GPS chip (null when stationary)
      gpsCourse: coords.heading !== null && !isNaN(coords.heading) ? coords.heading : null,
      speed: coords.speed !== null && !isNaN(coords.speed) ? (coords.speed * 3.6) : 0, // km/h
      timestamp: pos.timestamp || Date.now(),
      quality,
      isSimulated: false
    };

    this.currentPosition = cleanPos;
    this._emitStatus('active', `GPS Locked (±${Math.round(accuracy)}m)`);
    this.onLocationCallbacks.forEach(cb => cb(cleanPos));
  }

  /**
   * Handle geolocation error
   */
  _handleError(err) {
    let msg = 'Unable to retrieve location';
    switch (err.code) {
      case err.PERMISSION_DENIED:
        msg = 'Location permission was denied. Please allow location access in your device settings.';
        break;
      case err.POSITION_UNAVAILABLE:
        msg = 'GPS signal unavailable. Ensure location services are enabled on your device.';
        break;
      case err.TIMEOUT:
        msg = 'Location request timed out. Retrying GPS lock...';
        break;
    }
    // Keep showing "locked" through a brief dropout if we had a fix very recently
    const recent = this.currentPosition && Date.now() - this.currentPosition.timestamp < 20000;
    if (err.code === err.PERMISSION_DENIED || !recent) this._emitStatus('error', msg);
    this.onErrorCallbacks.forEach(cb => cb(msg, err));
  }

  /**
   * Listen to the device compass.
   *
   * Only ONE source is used. The old code listened to both
   * 'deviceorientationabsolute' and 'deviceorientation'; on Android the second
   * one is relative to wherever the phone happened to point when the page
   * loaded, so the arrow flicked between two different "norths" many times a
   * second. That was the main cause of the heading jitter.
   *
   * - iOS Safari: 'deviceorientation' with webkitCompassHeading (true north,
   *   needs a permission prompt triggered by a tap, see requestOrientationPermission).
   * - Android Chrome: 'deviceorientationabsolute' (alpha relative to north).
   * - Others: 'deviceorientation' only when the event says it is absolute.
   *
   * The reading is corrected for screen rotation so landscape works too.
   */
  _setupOrientation() {
    if (this._orientationListening || !window.DeviceOrientationEvent) return;
    this._orientationListening = true;

    const screenAngle = () => {
      if (screen.orientation && typeof screen.orientation.angle === 'number') return screen.orientation.angle;
      if (typeof window.orientation === 'number') return window.orientation;
      return 0;
    };

    const emit = heading => {
      if (heading === null || isNaN(heading)) return;
      heading = ((heading % 360) + 360) % 360;
      this.currentHeading = heading;
      this.hasCompass = true;
      this.onHeadingCallbacks.forEach(cb => cb(heading));
    };

    const iosHandler = e => {
      if (this.isSimulating) return;
      if (typeof e.webkitCompassHeading === 'number' && !isNaN(e.webkitCompassHeading)) {
        // webkitCompassHeading is relative to the top of the device, so add screen rotation
        emit(e.webkitCompassHeading + screenAngle());
      } else if (e.absolute === true && e.alpha !== null) {
        emit(360 - e.alpha + screenAngle());
      }
    };

    const absoluteHandler = e => {
      if (this.isSimulating || e.alpha === null) return;
      emit(360 - e.alpha + screenAngle());
    };

    if ('ondeviceorientationabsolute' in window) {
      window.addEventListener('deviceorientationabsolute', absoluteHandler, true);
    } else {
      window.addEventListener('deviceorientation', iosHandler, true);
    }
  }

  /**
   * iOS 13+ only delivers compass data after the user grants permission,
   * and the prompt can only be shown from inside a tap/click handler.
   * Returns true when the compass is (or may be) available.
   */
  async requestOrientationPermission() {
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      if (this.orientationPermission === 'granted') return true;
      try {
        const response = await DeviceOrientationEvent.requestPermission();
        this.orientationPermission = response;
        return response === 'granted';
      } catch (e) {
        return false;
      }
    }
    return true;
  }

  get needsOrientationPermission() {
    return typeof DeviceOrientationEvent !== 'undefined' &&
      typeof DeviceOrientationEvent.requestPermission === 'function' &&
      this.orientationPermission !== 'granted';
  }

  /**
   * Simulate a walk across a GeoPDF for testing purposes
   * @param {Object} boundsLatLng - { south, west, north, east }
   */
  startSimulation(boundsLatLng) {
    this.stopSimulation();
    this.isSimulating = true;

    const south = boundsLatLng.south;
    const north = boundsLatLng.north;
    const west = boundsLatLng.west;
    const east = boundsLatLng.east;

    // Figure-8 across the plan, walked at a realistic ~1.4 m/s (5 km/h)
    const cLat = (north + south) / 2, cLon = (east + west) / 2;
    const rLat = (north - south) * 0.35, rLon = (east - west) * 0.35;
    const mPerDegLat = 111320;
    const mPerDegLon = 111320 * Math.cos(cLat * Math.PI / 180);
    const pathAt = tt => ({
      lat: cLat + rLat * Math.sin(tt),
      lon: cLon + rLon * Math.sin(tt * 2)
    });
    const walkSpeed = 1.4; // m/s
    let t = 0;

    this.simInterval = setInterval(() => {
      // Advance along the curve until we've covered walkSpeed metres
      let covered = 0;
      let prev = pathAt(t);
      while (covered < walkSpeed) {
        t += 0.0005;
        const p = pathAt(t);
        covered += Math.hypot((p.lat - prev.lat) * mPerDegLat, (p.lon - prev.lon) * mPerDegLon);
        prev = p;
      }
      const { lat, lon } = prev;
      const ahead = pathAt(t + 0.002);
      const heading = (Math.atan2((ahead.lon - lon) * mPerDegLon, (ahead.lat - lat) * mPerDegLat) * 180 / Math.PI + 360) % 360;

      // Add phone-like GPS noise (~1.5 m) so the demo behaves like the real thing
      const noiseM = 1.5;
      const nLat = (Math.random() - 0.5) * 2 * noiseM / 111320;
      const nLon = (Math.random() - 0.5) * 2 * noiseM / (111320 * Math.cos(lat * Math.PI / 180));

      const simPos = {
        lat: lat + nLat,
        lon: lon + nLon,
        accuracy: 2.1 + Math.sin(t) * 0.5,
        altitude: 15.4 + Math.cos(t) * 1.2,
        altitudeAccuracy: 1.0,
        heading: Math.round(heading),
        gpsCourse: heading,
        speed: walkSpeed * 3.6, // km/h
        timestamp: Date.now(),
        quality: 'excellent',
        isSimulated: true
      };

      this.currentPosition = simPos;
      this.currentHeading = heading;

      this._emitStatus('simulated', 'Simulated Walk Active');
      this.onLocationCallbacks.forEach(cb => cb(simPos));
    }, 1000);

    // Simulated compass: noisy readings at ~20 Hz, like a real magnetometer
    this.simCompassInterval = setInterval(() => {
      if (this.currentPosition && this.currentPosition.isSimulated) {
        const noisy = this.currentPosition.gpsCourse + (Math.random() - 0.5) * 12;
        this.onHeadingCallbacks.forEach(cb => cb(((noisy % 360) + 360) % 360));
      }
    }, 50);
  }

  stopSimulation() {
    if (this.simInterval) {
      clearInterval(this.simInterval);
      this.simInterval = null;
    }
    if (this.simCompassInterval) {
      clearInterval(this.simCompassInterval);
      this.simCompassInterval = null;
    }
    this.isSimulating = false;
  }

  _emitStatus(status, message) {
    this.onStatusCallbacks.forEach(cb => cb(status, message));
  }

  _emitError(msg) {
    this.onErrorCallbacks.forEach(cb => cb(msg));
  }
}

// Make globally available
window.GPSTracker = GPSTracker;
