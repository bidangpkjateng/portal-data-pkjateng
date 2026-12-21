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

function handleVisit_(p) {
  const lock = LockService.getScriptLock();
  let locked = false;
  try {
    locked = lock.tryLock(5000);
    const props = PropertiesService.getScriptProperties();
    const today = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd');
    const stats = { total: 0, unique: 0, today: 0, date: today };
    const raw = props.getProperty('TRAFFIC_STATS');
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          stats.total = Number(parsed.total) || 0;
          stats.unique = Number(parsed.unique) || 0;
          stats.today = Number(parsed.today) || 0;
          stats.date = String(parsed.date || today);
        }
      } catch (_) {}
    }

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
      props.setProperty('TRAFFIC_STATS', JSON.stringify(stats));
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

function json_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
