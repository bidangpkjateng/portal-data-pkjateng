/**
 * Raw Google Sheets proxy + visit counter for the Bidang PK portal.
 * Deploy as Web app: Execute as Me, Who has access: Anyone.
 * It reads getDataRange(), so a Basic Filter/Filter View in the sheet does
 * not remove rows from the data returned to the website.
 */
const ALLOWED_SHEETS_ = {
  '1clhhPSSb9z-tgGbpSNjk_fwWZjr02moi2qJneyWkzzQ': ['INPUT DATA', 'PRESENTASE DESTANA'],
  '1Sl4AsiUlha_bI9yoQFl4yweimjvLxH2lXFoVtra2l4M': ['INPUT DATA EWS'],
  '1nnO7OKeJUPxfuZZ3dUNaoT6uilUW1-t4ZueCcCotahw': ['INPUT DATA'],
  '181d5X1Nf5riLo3YcOD7odwniF761vBONOirTsoCq2dQ': ['INPUT DATA', 'GABUNG DATA']
};

const CACHE_TTL_SEC_ = 300; // 5 menit
const CACHE_CHUNK_SIZE_ = 90000; // aman di bawah batas 100 KB per key CacheService

function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    const action = String(p.action || '').trim().toLowerCase();
    if (action === 'visit') return handleVisit_(p);
    if (action === 'visit_module') return handleVisitModule_(p);
    if (action === 'visit_stats') return handleVisitStats_();

    const id = String(p.id || '').trim();
    const sheetName = String(p.sheet || '').trim();
    const noCache = String(p.nocache || '0') === '1';
    if (!id || !sheetName) return json_({ok:false,error:'Missing id or sheet'});

    // Whitelist: hanya izinkan 4 spreadsheet resmi portal & sheet yang diizinkan.
    const allowedSheets = ALLOWED_SHEETS_[id];
    if (!allowedSheets || allowedSheets.indexOf(sheetName) < 0) {
      return json_({ok:false,error:'Akses spreadsheet/sheet tidak diizinkan'});
    }

    const cacheKey = 'sheet_v1_' + id + '_' + sheetName;
    if (!noCache) {
      const cached = cacheGetChunked_(cacheKey);
      if (cached) return rawJson_(cached);
    }

    const ss = SpreadsheetApp.openById(id);
    const sh = ss.getSheetByName(sheetName);
    if (!sh) return json_({ok:false,error:'Sheet not found: '+sheetName});

    // getDataRange/getDisplayValues reads the actual grid, not the currently
    // visible rows. This is intentional: the website must ignore sheet filters.
    const rows = sh.getDataRange().getDisplayValues();
    const headers = rows.length ? rows[0] : [];
    const payload = JSON.stringify({ok:true, spreadsheetId:id, sheet:sheetName, headers:headers, rows:rows});

    cachePutChunked_(cacheKey, payload, CACHE_TTL_SEC_);
    return rawJson_(payload);
  } catch (err) {
    return json_({ok:false,error:String(err && err.message || err)});
  }
}

function cacheGetChunked_(baseKey) {
  try {
    const cache = CacheService.getScriptCache();
    const metaRaw = cache.get(baseKey + '_meta');
    if (!metaRaw) return null;
    const count = Number(metaRaw);
    if (!count || count < 1 || count > 40) return null;
    const keys = [];
    for (let i = 0; i < count; i++) keys.push(baseKey + '_c' + i);
    const parts = cache.getAll(keys);
    let out = '';
    for (let i = 0; i < count; i++) {
      const chunk = parts[keys[i]];
      if (typeof chunk !== 'string') return null;
      out += chunk;
    }
    return out;
  } catch (_) {
    return null;
  }
}

function cachePutChunked_(baseKey, value, ttlSec) {
  try {
    if (!value || value.length > CACHE_CHUNK_SIZE_ * 40) return;
    const cache = CacheService.getScriptCache();
    const entries = {};
    const count = Math.ceil(value.length / CACHE_CHUNK_SIZE_);
    for (let i = 0; i < count; i++) {
      entries[baseKey + '_c' + i] = value.slice(i * CACHE_CHUNK_SIZE_, (i + 1) * CACHE_CHUNK_SIZE_);
    }
    entries[baseKey + '_meta'] = String(count);
    cache.putAll(entries, ttlSec);
  } catch (_) {}
}

function rawJson_(text) {
  return ContentService
    .createTextOutput(text)
    .setMimeType(ContentService.MimeType.JSON);
}

const MODULE_LABELS_ = {
  dashboard: 'Dashboard',
  destana: 'DESTANA',
  ews: 'EWS',
  lidi: 'Unit LIDI',
  dokumen: 'Dokumen Kebencanaan',
  spab: 'SPAB',
  peta: 'Peta Kebencanaan',
  edukasi: 'Edukasi Kebencanaan'
};
const MAX_CITIES_ = 100;
const MAX_DAILY_DAYS_ = 30;

function readJsonProp_(props, key, fallback) {
  try {
    const raw = props.getProperty(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return (parsed && typeof parsed === 'object') ? parsed : fallback;
  } catch (_) {
    return fallback;
  }
}

function cleanLabel_(val, maxLen) {
  return String(val || '')
    .replace(/[\r\n\t<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen || 45);
}

function pruneDaily_(dailyObj) {
  const keys = Object.keys(dailyObj || {}).sort();
  if (keys.length <= MAX_DAILY_DAYS_) return dailyObj;
  const drop = keys.slice(0, keys.length - MAX_DAILY_DAYS_);
  drop.forEach(k => { delete dailyObj[k]; });
  return dailyObj;
}

function handleVisit_(p) {
  const lock = LockService.getScriptLock();
  let locked = false;
  try {
    locked = lock.tryLock(5000);
    const props = PropertiesService.getScriptProperties();
    const today = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd');
    const stats = readJsonProp_(props, 'TRAFFIC_STATS', { total: 0, unique: 0, today: 0, date: today });
    stats.total = Number(stats.total) || 0;
    stats.unique = Number(stats.unique) || 0;
    stats.today = Number(stats.today) || 0;
    stats.date = String(stats.date || today);

    let changed = false;
    if (stats.date !== today) {
      stats.date = today;
      stats.today = 0;
      changed = true;
    }

    const hit = String(p.hit || '0') === '1';
    const isUnique = String(p.unique || '0') === '1';

    if (hit) {
      stats.total += 1;
      stats.today += 1;
      changed = true;
    }
    if (isUnique) {
      stats.unique += 1;
      changed = true;
    }

    const saved = Boolean(changed && locked);
    if (saved) {
      const updates = { TRAFFIC_STATS: JSON.stringify(stats) };

      if (hit) {
        // 1. Tren harian (maks 30 hari terakhir)
        const daily = readJsonProp_(props, 'TRAFFIC_DAILY', {});
        const curDay = Number(daily[today]) || 0;
        daily[today] = Math.max(curDay + 1, stats.today);
        pruneDaily_(daily);
        updates.TRAFFIC_DAILY = JSON.stringify(daily);

        // 2. Sebaran kota/kabupaten (maks 100 entri teratas, format Kab tanpa prefix / Kota pakai "KOTA")
        const rawCity = cleanLabel_(p.city, 45);
        const city = normalizeTrafficCity_(rawCity);
        const region = city === 'Tidak terdeteksi' ? '' : cleanLabel_(p.region, 40);
        const cities = readJsonProp_(props, 'TRAFFIC_CITIES', {});
        if (cities[city]) {
          cities[city].n = (Number(cities[city].n) || 0) + 1;
          if ((!cities[city].p || cities[city].p === 'Java') && region) cities[city].p = region;
        } else if (Object.keys(cities).length < MAX_CITIES_ || city === 'Tidak terdeteksi') {
          cities[city] = { n: 1, p: region };
        } else {
          if (!cities['Lainnya']) cities['Lainnya'] = { n: 0, p: '' };
          cities['Lainnya'].n = (Number(cities['Lainnya'].n) || 0) + 1;
        }
        updates.TRAFFIC_CITIES = JSON.stringify(cities);

        // 3. Perangkat (HP vs Desktop)
        const device = String(p.device || '').toLowerCase() === 'mobile' ? 'mobile' : 'desktop';
        const devices = readJsonProp_(props, 'TRAFFIC_DEVICES', { mobile: 0, desktop: 0 });
        devices.mobile = Number(devices.mobile) || 0;
        devices.desktop = Number(devices.desktop) || 0;
        devices[device] += 1;
        updates.TRAFFIC_DEVICES = JSON.stringify(devices);
      }

      props.setProperties(updates, false);
    }

    return json_({
      ok: true,
      saved: saved,
      total: stats.total,
      today: stats.today,
      unique: stats.unique,
      date: stats.date
    });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  } finally {
    if (locked) {
      try { lock.releaseLock(); } catch (_) {}
    }
  }
}

function handleVisitModule_(p) {
  const mod = String(p.mod || '').trim().toLowerCase();
  if (!MODULE_LABELS_[mod]) return json_({ ok: false, error: 'Invalid module' });
  const lock = LockService.getScriptLock();
  let locked = false;
  try {
    locked = lock.tryLock(3000);
    if (!locked) return json_({ ok: true, saved: false });
    const props = PropertiesService.getScriptProperties();
    const modules = readJsonProp_(props, 'TRAFFIC_MODULES', {});
    modules[mod] = (Number(modules[mod]) || 0) + 1;
    props.setProperty('TRAFFIC_MODULES', JSON.stringify(modules));
    return json_({ ok: true, saved: true, mod: mod, count: modules[mod] });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  } finally {
    if (locked) {
      try { lock.releaseLock(); } catch (_) {}
    }
  }
}

function normalizeTrafficCity_(raw) {
  let s = cleanLabel_(raw, 50);
  if (!s) return 'Tidak terdeteksi';
  const low = s.toLowerCase();
  if (low === 'tidak terdeteksi' || low === 'lainnya') return low === 'lainnya' ? 'Lainnya' : 'Tidak terdeteksi';
  // Hapus prefix kabupaten agar kabupaten cukup ditulis namanya saja
  if (/^(kabupaten|kab\.?)\s+/i.test(s)) {
    return s.replace(/^(kabupaten|kab\.?)\s+/i, '').trim().toUpperCase();
  }
  s = s.replace(/\s+regency$/i, '').trim();
  // Format kota: selalu diawali "KOTA "
  if (/^kota\s+/i.test(s)) {
    return 'KOTA ' + s.replace(/^kota\s+/i, '').trim().toUpperCase();
  }
  if (/\s+city$/i.test(s)) {
    return 'KOTA ' + s.replace(/\s+city$/i, '').trim().toUpperCase();
  }
  const up = s.toUpperCase();
  // Di Jawa Tengah, Surakarta/Solo & Salatiga hanya ada versi Kota
  if (up === 'SURAKARTA' || up === 'SOLO') return 'KOTA SURAKARTA';
  if (up === 'SALATIGA') return 'KOTA SALATIGA';
  return up;
}

function handleVisitStats_() {
  try {
    const props = PropertiesService.getScriptProperties();
    const today = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd');
    const stats = readJsonProp_(props, 'TRAFFIC_STATS', { total: 0, unique: 0, today: 0, date: today });
    const todayCount = String(stats.date || '') === today ? (Number(stats.today) || 0) : 0;

    // 14 hari terakhir (berurutan lama -> baru, diisi 0 jika kosong)
    const dailyMap = readJsonProp_(props, 'TRAFFIC_DAILY', {});
    const daily = [];
    const now = new Date();
    for (let i = 13; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 86400000);
      const key = Utilities.formatDate(d, 'Asia/Jakarta', 'yyyy-MM-dd');
      const val = Number(dailyMap[key]) || 0;
      daily.push({
        date: key,
        count: key === today ? Math.max(val, todayCount) : val
      });
    }

    // Sebaran wilayah (gabungkan nama yang ekuivalen setelah normalisasi & kirim semua entri)
    const citiesMap = readJsonProp_(props, 'TRAFFIC_CITIES', {});
    const merged = {};
    Object.keys(citiesMap).forEach(rawName => {
      const cnt = Number((citiesMap[rawName] && citiesMap[rawName].n) || 0);
      if (cnt <= 0) return;
      const name = normalizeTrafficCity_(rawName);
      const reg = String((citiesMap[rawName] && citiesMap[rawName].p) || '');
      if (!merged[name]) {
        merged[name] = { name: name, region: reg, count: cnt };
      } else {
        merged[name].count += cnt;
        if ((!merged[name].region || merged[name].region === 'Java') && reg) merged[name].region = reg;
      }
    });
    const allCities = Object.keys(merged).map(k => merged[k]);
    allCities.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'id'));
    const citiesTotal = allCities.reduce((acc, x) => acc + x.count, 0);
    const regionCount = allCities.filter(x => x.name !== 'Tidak terdeteksi' && x.name !== 'Lainnya').length;

    // Modul terpopuler
    const modMap = readJsonProp_(props, 'TRAFFIC_MODULES', {});
    const modules = Object.keys(modMap)
      .filter(id => MODULE_LABELS_[id] && (Number(modMap[id]) || 0) > 0)
      .map(id => ({ id: id, label: MODULE_LABELS_[id], count: Number(modMap[id]) || 0 }))
      .sort((a, b) => b.count - a.count);

    // Perangkat
    const devMap = readJsonProp_(props, 'TRAFFIC_DEVICES', { mobile: 0, desktop: 0 });
    const devices = {
      mobile: Number(devMap.mobile) || 0,
      desktop: Number(devMap.desktop) || 0
    };

    return json_({
      ok: true,
      total: Number(stats.total) || 0,
      today: todayCount,
      unique: Number(stats.unique) || 0,
      date: today,
      regionCount: regionCount,
      citiesTotal: citiesTotal,
      cities: allCities,
      daily: daily,
      modules: modules,
      devices: devices
    });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function json_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
