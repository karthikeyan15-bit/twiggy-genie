// Ported from Swiggy-sync/src/utils/geolocation.ts (plain JS)

const SUPPORTED_CITY_ALIASES = {
  bengaluru: 'Bengaluru',
  bangalore: 'Bengaluru',
  mumbai: 'Mumbai',
  bombay: 'Mumbai',
  delhi: 'Delhi',
  'new delhi': 'Delhi',
  hyderabad: 'Hyderabad',
  chennai: 'Chennai',
  madras: 'Chennai',
  pune: 'Pune',
};

export function matchSupportedCity(text) {
  const low = String(text || '').toLowerCase();
  for (const [alias, canonical] of Object.entries(SUPPORTED_CITY_ALIASES)) {
    if (low.includes(alias)) return canonical;
  }
  return null;
}

export async function reverseGeocode(lat, lng) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}`,
      { signal: controller.signal }
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const addr = data?.address;
    const shortArea =
      addr?.suburb ||
      addr?.neighbourhood ||
      addr?.city_district ||
      addr?.town ||
      addr?.city ||
      addr?.state_district ||
      `${lat.toFixed(3)}, ${lng.toFixed(3)}`;

    const parts = [addr?.road, addr?.suburb || addr?.neighbourhood, addr?.city || addr?.town].filter(Boolean);
    const fullAddress =
      parts.length > 0
        ? parts.join(', ')
        : data?.display_name || `GPS (${lat.toFixed(4)}, ${lng.toFixed(4)})`;

    const matchedCity = matchSupportedCity([addr?.city, addr?.town, addr?.state_district, data?.display_name].join(' '));
    return { shortArea, fullAddress, matchedCity };
  } catch {
    return {
      shortArea: `${lat.toFixed(3)}, ${lng.toFixed(3)}`,
      fullAddress: `Current GPS (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
      matchedCity: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function fetchLiveLocation() {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('Geolocation is not supported by this browser'));
      return;
    }

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        const { shortArea, fullAddress, matchedCity } = await reverseGeocode(lat, lng);
        resolve({ lat, lng, shortArea, fullAddress, matchedCity });
      },
      (err) => {
        reject(new Error(err.message || 'Unable to retrieve live location'));
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }
    );
  });
}
