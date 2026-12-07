/**
 * Feature-detected browser Geolocation & DeviceOrientation (Compass / Gyro AR) helper.
 * Gracefully reports iframe permission restrictions without crashing.
 */

export function checkSensorSupport() {
  return {
    hasGeo: typeof navigator !== "undefined" && "geolocation" in navigator,
    hasOrientation: typeof window !== "undefined" && "DeviceOrientationEvent" in window,
    needsOrientationPermission:
      typeof DeviceOrientationEvent !== "undefined" &&
      typeof DeviceOrientationEvent.requestPermission === "function"
  };
}

export function requestBrowserLocation(timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    if (!navigator?.geolocation) {
      reject(new Error("Geolocation is unavailable in this view. Use City Search or coordinates."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          lat: Number(pos.coords.latitude.toFixed(4)),
          lon: Number(pos.coords.longitude.toFixed(4)),
          accuracyM: Math.round(pos.coords.accuracy || 0)
        });
      },
      (err) => {
        if (err.code === 1) {
          reject(new Error("Location permission denied or blocked by iframe policy. Pick a city or enter Lat/Lon."));
        } else {
          reject(new Error(`Location unavailable (${err.message}).`));
        }
      },
      { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 60000 }
    );
  });
}

export class CompassController {
  constructor(onOrientation) {
    this.onOrientation = onOrientation;
    this.active = false;
    this._handler = null;
    this._smoothAz = null;
    this._smoothAlt = null;
    this._receivedAny = false;
  }

  async start() {
    if (!("DeviceOrientationEvent" in window)) {
      throw new Error("Compass/accelerometer sensors are not supported on this device.");
    }
    if (typeof DeviceOrientationEvent.requestPermission === "function") {
      const state = await DeviceOrientationEvent.requestPermission();
      if (state !== "granted") {
        throw new Error("Motion sensor permission denied.");
      }
    }

    this._receivedAny = false;
    this._handler = (ev) => {
      // iOS provides webkitCompassHeading (0=N clockwise); Android absolute alpha is CCW
      let az = null;
      if (typeof ev.webkitCompassHeading === "number" && !Number.isNaN(ev.webkitCompassHeading)) {
        az = ev.webkitCompassHeading;
      } else if (typeof ev.alpha === "number" && !Number.isNaN(ev.alpha)) {
        az = (360 - ev.alpha) % 360;
      }

      if (az === null || typeof ev.beta !== "number") return;
      this._receivedAny = true;

      // Held vertically in portrait: beta ~ 90 -> horizon (alt=0); tilted up toward sky: beta > 90 -> alt > 0
      const rawAlt = Math.max(-85, Math.min(88, ev.beta - 90));
      const alphaSmooth = 0.22;

      if (this._smoothAz === null) {
        this._smoothAz = az;
        this._smoothAlt = rawAlt;
      } else {
        // Shortest angular wrap for azimuth
        let dAz = ((az - this._smoothAz + 540) % 360) - 180;
        this._smoothAz = (this._smoothAz + alphaSmooth * dAz + 360) % 360;
        this._smoothAlt = this._smoothAlt + alphaSmooth * (rawAlt - this._smoothAlt);
      }

      this.onOrientation(this._smoothAz, this._smoothAlt);
    };

    const evName = "ondeviceorientationabsolute" in window ? "deviceorientationabsolute" : "deviceorientation";
    window.addEventListener(evName, this._handler, true);
    this._evName = evName;
    this.active = true;

    // Detect silent iframe sensor block after 1.5s
    setTimeout(() => {
      if (this.active && !this._receivedAny) {
        this.onOrientation(null, null, "No sensor readings received (compass may be blocked in this iframe or unavailable on desktop).");
      }
    }, 1500);
  }

  stop() {
    if (this._handler && this._evName) {
      window.removeEventListener(this._evName, this._handler, true);
    }
    this.active = false;
    this._handler = null;
    this._smoothAz = null;
    this._smoothAlt = null;
  }
}
