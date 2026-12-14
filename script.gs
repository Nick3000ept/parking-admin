/**
 * СБ3 Паркинг — backend (Google Apps Script Web App)
 * См. TZ.md.
 *
 * Этот файл — бэкап. Активный код живёт в Apps Script Editor,
 * привязанном к Google Sheets через Extensions → Apps Script.
 */

const CONFIG = {
  SPREADSHEET_ID: '1zB1IQJlla93txI9o-sH-mxD3CeeO0Ugkv8mHPDzcqiI',

  SHEET_GLAVNY: 'Главный',
  SHEET_RABOTY: 'Ведомость_работ',
  SHEET_PODRYADCHIKI: 'Ведомость_подрядчиков',
  SHEET_TIPY: 'Типы_помещений',
  SHEET_LOG: 'Лог_входов',
  SHEET_EQUIP: 'Монтаж_оборудования',
  SHEET_COMMENTS: 'Комментарии_помещений',
  SHEET_EQUIP_LOG: 'Журнал_монтажа',
  // Журнал отметок отделки (2026-09-08): A Дата записи, B Помещение, C Работа
  // (полное название), D Действие, E Кто, F Когда записано. Источник правды
  // по факту выполнения; в «Главный» сайт даты больше не пишет.
  SHEET_FACT: 'Факт с админки',

  // L = 12-я колонка. GAS пишет только в M+ (>= 13). См. §3 TZ.md.
  REGISTRY_LAST_COL: 12,

  // Колонки реестра (1-based)
  COL_KORP: 1,
  COL_FLOOR: 2,
  COL_NUM: 3,
  COL_NAME: 4,
  COL_AREA: 5,
  COL_PERIM: 6,
  COL_WALLS: 7,
  COL_KATEGORIA: 8,
  COL_CHERTEZH: 9,
  COL_ZAHVATKA: 10,
  COL_COMMENT: 11,
  COL_KS: 12,

  // Колонки листа Монтаж_оборудования (1-based). Одна строка = одна работа
  // в одном помещении. A–F — справочная часть (сайт не пишет: номер, корпус,
  // этаж, наименование, работа, подрядчик), G–I — процент/статус/журнал.
  EQUIP_COL_NUM: 1,
  EQUIP_COL_KORP: 2,
  EQUIP_COL_FLOOR: 3,
  EQUIP_COL_NAME: 4,
  EQUIP_COL_WORK: 5,
  EQUIP_COL_SP: 6,
  EQUIP_COL_PCT: 7,
  EQUIP_COL_STATUS: 8,
  EQUIP_COL_UPDATED: 9,
  EQUIP_FIRST_WRITE_COL: 7,
  EQUIP_LAST_WRITE_COL: 9,
  // Помещения какой группы панели попадают в лист при setupEquip
  EQUIP_PANEL: 'Тех помещения',

  TIMEZONE: 'Europe/Moscow',
  LOCK_TIMEOUT_MS: 30000,

  ADMIN_ID: 'admin',
  VIEWER_ID: 'viewer',
  TECH_ID: 'tech' // роль «Тех помещения»: видит всё, правит только проценты монтажа (по всем помещениям)
};

// Наборы работ по типам тех-помещений (match — подстрока наименования,
// без учёта регистра). Используются только при первичном наполнении листа
// setupEquip; дальше источник правды — сами строки листа, админ может
// добавлять строки для любых помещений и работ вручную.
// Подстроки сравниваются с наименованием в нижнем регистре и с ё→е.
// Порядок важен: первое совпадение выигрывает.
const EQUIP_WORKSETS = [
  { match: 'электрощитов', works: ['Монтаж кабеля', 'Монтаж оборудования', 'Расключение', 'Монтаж шинопровода', 'ПНР'] },
  { match: 'кроссов',      works: ['Заказ оборудования', 'Монтаж лотка', 'Монтаж кабеля', 'Монтаж оборудования', 'Расключение'] },
  { match: 'венткамера',   works: ['Монтаж оборудования', 'Монтаж воздуховодов'] },
  { match: 'итп',          works: ['Монтаж гребенки', 'Разводка трубопроводов'] },
  { match: 'цтп',          works: ['Монтаж оборудования', 'Разводка трубопроводов', 'Монтаж УКУТ'] },
  { match: 'узел учета',   works: ['Монтаж УУ', 'Монтаж трубопроводов'] },
  { match: 'кнс',          works: ['Монтаж оборудования', 'Монтаж трубопроводов'] },
  { match: 'насосная',     works: ['Монтаж оборудования', 'Монтаж трубопроводов'] },
  { match: 'тп-',          works: ['Монтаж оборудования', 'Расключение оборудования'] }
];

const EQUIP_STATUSES = ['Не начато', 'В работе', 'Готово'];

// =============================================================================
// Entry points
// =============================================================================

function doGet(e) {
  try {
    const params = (e && e.parameter) || {};
    const action = params.action || 'load';

    if (action === 'ping') {
      return jsonResponse(pingDiagnostic());
    }

    if (action === 'contractorOptions') {
      return jsonResponse(parkingContractorOptions_(params));
    }

    // Свежий пропуск портала на 30 дней (страница на parking.acons.space просит раз в сутки)
    if (action === 'portalRenew') {
      const whoR = isPortalPass_(params.token) ? portalWho_(params.token) : null;
      if (!whoR || whoR.companies) return jsonResponse({ ok: false, error: 'bad_pass' });
      return jsonResponse(portalRenew_(whoR));
    }

    const token = params.token || '';
    const user = authenticate(token);
    if (!user) {
      return jsonResponse({ ok: false, error: 'Доступ закрыт' });
    }

    if (user.companies && action !== 'load') {
      return jsonResponse({ ok: false, error: 'Доступ закрыт' });
    }
    if (action === 'load') {
      logLogin_(user, params.ua || '');
      // factSheet — только для нагрузочных тестов (лист «Факт_тест...»),
      // боевой фронт этот параметр не передаёт
      return jsonResponse(loadSnapshot(user, testFactSheet_(params.factSheet)));
    }

    if (action === 'setupEquip') {
      return jsonResponse(setupEquipSheet(user));
    }

    if (action === 'equipStats') {
      return jsonResponse(equipStats());
    }

    // Последние строки журнала попыток записи (Лог_записей) — для удалённой
    // диагностики «сохранил, а в таблице пусто». Только Админ и Наблюдатель.
    if (action === 'writeLog') {
      if (!user.isAdmin && !user.isViewer) {
        return jsonResponse({ ok: false, error: 'Только для админа и наблюдателя' });
      }
      const sh = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID).getSheetByName('Лог_записей');
      if (!sh || sh.getLastRow() < 2) return jsonResponse({ ok: true, rows: [] });
      const n = Math.min(50, sh.getLastRow() - 1);
      const nCols = Math.max(7, sh.getLastColumn());
      const vals = sh.getRange(sh.getLastRow() - n + 1, 1, n, nCols).getValues();
      const rows = vals.map(function (v) {
        return {
          when: v[0] instanceof Date ? Utilities.formatDate(v[0], CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss') : String(v[0]),
          who: String(v[1]), action: String(v[2]),
          total: v[3], ok: v[4], rejected: v[5], reasons: String(v[6] || ''),
          // Детали контрольного перечитывания (с 2026-09-08)
          asked_set: v[7], asked_clear: v[8], already_set: v[9], already_empty: v[10],
          written: v[11], cleared: v[12], retried: v[13], not_confirmed: v[14],
          not_confirmed_list: String(v[15] || ''), samples: String(v[16] || '')
        };
      });
      return jsonResponse({ ok: true, rows: rows });
    }

    // Сверка листа «Факт с админки» (журнал отметок) с датами листа «Главный».
    // Отдаёт только агрегаты и примеры расхождений — без выгрузки данных.
    if (action === 'factCheck') {
      if (!user.isAdmin && !user.isViewer) {
        return jsonResponse({ ok: false, error: 'Только для админа и наблюдателя' });
      }
      return jsonResponse(factCheck_());
    }

    return jsonResponse({ ok: false, error: 'Unknown action: ' + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function doPost(e) {
  // Без обёрточного lock'а — read-операции (auth, проверка прав) идут параллельно.
  // Lock берётся ТОЛЬКО на финальный setValue/clearContent внутри setDate/clearDate.
  try {
    const body = JSON.parse(e.postData.contents);
    const user = authenticate(body.token);
    if (!user) {
      return jsonResponse({ ok: false, error: 'Доступ закрыт' });
    }

    if (user.companies && body.action !== 'setEquip' && body.action !== 'setEquipBatch') {
      return jsonResponse({ ok: false, error: 'Доступ закрыт' });
    }

    // Одиночные setDate/clearDate оставлены для уже открытых вкладок старого
    // фронта — с 2026-09-08 они идут тем же путём, что и батч: запись в журнал
    // «Факт с админки», лист «Главный» не меняется.
    if (body.action === 'setDate') {
      return jsonResponse(setMarks(user, [{ action: 'set', num: body.num, id_raboty: body.id_raboty }]));
    }
    if (body.action === 'clearDate') {
      return jsonResponse(setMarks(user, [{ action: 'clear', num: body.num, id_raboty: body.id_raboty }]));
    }
    if (body.action === 'setMarks') {
      return jsonResponse(setMarks(user, body.marks, testFactSheet_(body.factSheet)));
    }
    if (body.action === 'setEquip') {
      return jsonResponse(setEquip(user, body.num, body.work, body.pct));
    }
    if (body.action === 'setEquipBatch') {
      return jsonResponse(setEquipBatch(user, body.items));
    }
    if (body.action === 'setComment') {
      return jsonResponse(setComment(user, body.num, body.text));
    }

    return jsonResponse({ ok: false, error: 'Unknown action: ' + body.action });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

// =============================================================================
// Auth
// =============================================================================

function authenticate(token) {
  if (!token) return null;
  // Пропуск портала acons.space (2026-09-21): в поле token вместо 16-символьного токена
  // подрядчика приходит подписанный пропуск (в нём есть точка) — роль и ФИО из портала.
  if (isPortalPass_(token)) {
    const who = portalWho_(token);
    if (!who) return null;
    if (who.companies) {
      return { name: who.fio || who.login, login: who.login, id: who.login,
               portal: true, companies: who.companies, isAdmin: false, isViewer: false, isTech: false };
    }
    const id = PORTAL_ROLE_IDS[who.role];
    return {
      name: who.fio || who.login,
      id: id,
      login: who.login,
      portal: true,
      isAdmin: id === CONFIG.ADMIN_ID,
      isViewer: id === CONFIG.VIEWER_ID,
      isTech: id === CONFIG.TECH_ID
    };
  }
  const sheet = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID).getSheetByName(CONFIG.SHEET_PODRYADCHIKI);
  if (!sheet) return null;
  const data = sheet.getDataRange().getValues();
  // Header: A:Подрядчик, B:ИД_подрядчик, C:Статус, D:Токен
  for (var i = 1; i < data.length; i++) {
    const rowToken = String(data[i][3] || '');
    const rowStatus = String(data[i][2] || '');
    if (rowToken === String(token) && rowStatus === 'Активен') {
      const id = String(data[i][1] || '').trim();
      return {
        name: String(data[i][0] || '').trim(),
        id: id,
        isAdmin: id === CONFIG.ADMIN_ID,
        isViewer: id === CONFIG.VIEWER_ID,
        isTech: id === CONFIG.TECH_ID
      };
    }
  }
  return null;
}

// ───────────── Вход через портал acons.space (2026-09-21, Портал_acons/TZ.md §9 шаг 6) ─────────────
// Страница на parking.acons.space получает от портала подписанный пропуск ?p= и шлёт его в бэк
// тем же полем token, что и токен подрядчика (отличаем по точке: токены — 16 hex без точек).
// Копия схемы СБ3/Отделки:
//   1. checkPortalPass_ — подпись HMAC-SHA256 общим секретом PORTAL_SECRET, код 'parking', срок, роль;
//   2. portalLive_ — живая сверка с сервером портала (роль могли снять), кэш 5 минут;
//      сервер не ответил → доверяем пропуску (сбой портала не должен выбрасывать людей).
// Роли портала = роли Паркинга: «Админ», «Наблюдатель», «tech» (Тех помещения) — те же права,
// что у токенов admin/viewer/tech из «Ведомость_подрядчиков»; автор отметок — ФИО учётки.
// Токены подрядчиков ?t= не меняются. Роли сравниваются в нижнем регистре.
// Script Property PORTAL_SECRET (тот же, что у портала) задаёт владелец вручную.
var PORTAL_APP = 'parking';
var PORTAL_ROLE_IDS = { 'админ': 'admin', 'наблюдатель': 'viewer', 'tech': 'tech' };
var PORTAL_CONTRACTOR = 'подрядчик';
var PORTAL_ROLES = Object.keys(PORTAL_ROLE_IDS).concat(PORTAL_CONTRACTOR);
var PORTAL_PASS_TTL_SEC = 30 * 86400;
var PORTAL_RECHECK_SEC = 300;
var PORTAL_CHECK_URL = 'https://acons.space/api/portal/check';

function isPortalPass_(t) { return String(t || '').indexOf('.') > 0; }

/** Пропуск подлинный и роль на портале не снята → {login, fio, role}; иначе null. */
function portalWho_(pp) {
  var pass = checkPortalPass_(pp, PORTAL_APP, PORTAL_ROLES);
  if (!pass) return null;
  var login = String(pass.login || '').trim().toLowerCase();
  if (!login) return null;
  var scoped = String(pass.role).toLowerCase() === PORTAL_CONTRACTOR;
  if (scoped && (typeof pass.version !== 'string' || !/^\d+:\d+:[a-f0-9]{64}$/.test(pass.version))) return null;
  var live = portalLive_(login, scoped ? pass.version : '');
  if (scoped) {
    if (!live || live.role !== PORTAL_CONTRACTOR ||
        !Array.isArray(live.companies)) return null;
    return { login: login, fio: live.fio, role: live.role, companies: live.companies };
  }
  if (live && live.role === PORTAL_CONTRACTOR) return null;
  if (live && !live.role) return null;   // отключён, срок вышел или роль в Паркинге снята
  var role = String((live && live.role) || pass.role || '').trim().toLowerCase();
  if (PORTAL_ROLES.indexOf(role) < 0) return null;
  return { login: login, fio: String((live && live.fio) || pass.fio || '').trim(), role: role };
}

/**
 * Текущая роль человека в Паркинге по данным сервера портала acons.space, кэш 5 минут.
 * {role, fio}: role '' — доступа нет; null — сервер не ответил (пускаем по пропуску).
 * Запрос подписан PORTAL_SECRET: sig = hex(HMAC-SHA256('логин|parking|ts')), ts — unix-секунды.
 */
function portalLive_(login, version) {
  login = String(login || '').trim().toLowerCase();
  var cache = CacheService.getScriptCache();
  var key = 'plive_' + Utilities.base64EncodeWebSafe(login);
  var c = version ? null : cache.get(key);
  if (c) return c === 'err' ? null : JSON.parse(c);
  try {
    var ts = String(Math.floor(Date.now() / 1000));
    var message = login + '|' + PORTAL_APP + '|' + ts + (version ? '|' + version : '');
    var sig = Utilities.computeHmacSha256Signature(message, secret_())
      .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
    var url = PORTAL_CHECK_URL + '?login=' + encodeURIComponent(login) + '&app=' + PORTAL_APP +
              '&ts=' + ts + '&sig=' + sig + (version ? '&v=' + encodeURIComponent(version) : '');
    var resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
    if (resp.getResponseCode() !== 200) throw new Error('сервер портала: HTTP ' + resp.getResponseCode());
    var j = JSON.parse(resp.getContentText());
    if (!j.ok) throw new Error('сервер портала: ' + j.error);
    var role = String(j.role || '').trim().toLowerCase();
    var res = { role: PORTAL_ROLES.indexOf(role) >= 0 ? role : '', fio: String(j.fio || '') };
    if (version) {
      res.companies = j.contractors;
    } else {
      cache.put(key, JSON.stringify(res), PORTAL_RECHECK_SEC);
    }
    return res;
  } catch (e) {
    if (!version) cache.put(key, 'err', 60);   // не долбим сервер при сбое, через минуту попробуем снова
    return null;
  }
}

/**
 * ЗАПУСТИТЬ ОДИН РАЗ В РЕДАКТОРЕ (владелец) после выкладки входа через портал: Google спросит
 * разрешение «подключаться к внешним сервисам» — нажать «Разрешить». В журнале должен появиться
 * ответ сервера с "ok": true. До этого вход через портал не работает, токены подрядчиков — работают.
 */
function authorizeServer() {
  var r = UrlFetchApp.fetch('https://acons.space/api/portal?action=ping', { muteHttpExceptions: true });
  Logger.log('Сервер портала ответил: HTTP ' + r.getResponseCode() + ' ' + r.getContentText().slice(0, 120));
  Logger.log('PORTAL_SECRET ' + (PropertiesService.getScriptProperties().getProperty('PORTAL_SECRET') ? 'задан' : 'НЕ ЗАДАН'));
}

/** Свежий пропуск на 30 дней с текущими ролью и ФИО — страница просит раз в сутки. */
function portalRenew_(who) {
  var now = Math.floor(Date.now() / 1000);
  var payload = JSON.stringify({ l: who.login, n: who.fio, a: PORTAL_APP, r: who.role,
                                 exp: now + PORTAL_PASS_TTL_SEC, iat: now });
  var p = b64url_(Utilities.newBlob(payload).getBytes()) + '.' +
          b64url_(Utilities.computeHmacSha256Signature(payload, secret_()));
  return { ok: true, p: p, role: who.role, fio: who.fio };
}

/** Проверка пропуска — копия эталона из Портал_acons/Code.gs. {login, fio, role} или null. */
function checkPortalPass_(p, myCode, allowedRoles) {
  try {
    var parts = String(p || '').split('.');
    if (parts.length !== 2) return null;
    var b64 = parts[0];
    while (b64.length % 4) b64 += '=';
    var payload = Utilities.newBlob(Utilities.base64DecodeWebSafe(b64)).getDataAsString();
    // Подпись «как у Google»: computeHmacSha256Signature(строка, строка) — сервер портала считает так же
    var sig = b64url_(Utilities.computeHmacSha256Signature(payload, secret_()));
    if (sig !== parts[1]) return null;
    var d = JSON.parse(payload);
    if (d.a !== myCode || !d.exp || d.exp < Math.floor(Date.now() / 1000)) return null;
    if (allowedRoles && allowedRoles.indexOf(String(d.r || '').trim().toLowerCase()) < 0) return null;
    return { login: d.l, fio: d.n, role: d.r, version: d.v };
  } catch (e) { return null; }
}

function parkingContractorOptions_(params) {
  const ts = String(params.ts || '');
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!/^\d+$/.test(ts) || Math.abs(nowSeconds - Number(ts)) > 60) {
    return { ok: false, error: 'Доступ закрыт' };
  }
  const signature = Utilities.computeHmacSha256Signature('parking|contractorOptions|' + ts, secret_())
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
  if (signature !== params.sig) return { ok: false, error: 'Доступ закрыт' };
  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  const names = new Set();
  const directory = ss.getSheetByName(CONFIG.SHEET_PODRYADCHIKI);
  const reserved = new Set([CONFIG.ADMIN_ID, CONFIG.VIEWER_ID, CONFIG.TECH_ID]);
  if (directory && directory.getLastRow() > 1) {
    const rows = directory.getRange(2, 1, directory.getLastRow() - 1, 3).getValues();
    for (const row of rows) {
      const [name, id, status] = row.map(value => String(value || '').trim());
      if (name && id && status === 'Активен' && !reserved.has(id)) names.add(name);
    }
  }
  for (const entry of Object.values(loadEquip_(ss))) {
    for (const work of entry.works) if (work.sp) names.add(work.sp);
  }
  return { ok: true, contractors: Array.from(names) };
}

function ownsEquipment_(user, company) {
  return !!company && (user.companies ? user.companies.indexOf(company) >= 0 : company === user.name);
}

function secret_() {
  var s = PropertiesService.getScriptProperties().getProperty('PORTAL_SECRET');
  if (!s) throw new Error('PORTAL_SECRET не задан в свойствах скрипта');
  return s;
}

function b64url_(bytes) { return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, ''); }

// =============================================================================
// Load snapshot
// =============================================================================

/**
 * Полный снимок для фронта. factSheetName задают только нагрузочные тесты —
 * боевой фронт его не передаёт и читает журнал CONFIG.SHEET_FACT.
 */
function loadSnapshot(user, factSheetName) {
  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);

  if (user.companies) return loadContractorEquipment_(ss, user);

  // Работы
  const rabotySheet = ss.getSheetByName(CONFIG.SHEET_RABOTY);
  if (!rabotySheet) throw new Error('Лист "' + CONFIG.SHEET_RABOTY + '" не найден');
  const rabotyData = rabotySheet.getDataRange().getValues();
  const works = [];
  // Header: A:Полное название, B:Поверхность, C:Название для площадки, D:ИД_работы
  for (var i = 1; i < rabotyData.length; i++) {
    if (!rabotyData[i][0]) continue;
    works.push({
      full_name: String(rabotyData[i][0] || '').trim(),
      surface: String(rabotyData[i][1] || '').trim(),
      short_name: String(rabotyData[i][2] || rabotyData[i][0] || '').trim(),
      id_raboty: String(rabotyData[i][3] || '').trim(),
      order: i
    });
  }

  // Типы помещений
  const tipySheet = ss.getSheetByName(CONFIG.SHEET_TIPY);
  if (!tipySheet) throw new Error('Лист "' + CONFIG.SHEET_TIPY + '" не найден');
  const tipyData = tipySheet.getDataRange().getValues();
  const tipyMap = {};
  // Header: A:Тип_помещения_детально, B:Тип_помещения_панель, C:Цвет
  for (var i = 1; i < tipyData.length; i++) {
    if (!tipyData[i][0]) continue;
    tipyMap[String(tipyData[i][0])] = {
      panel: String(tipyData[i][1] || ''),
      color_name: String(tipyData[i][2] || '')
    };
  }

  // Главный
  const glSheet = ss.getSheetByName(CONFIG.SHEET_GLAVNY);
  if (!glSheet) throw new Error('Лист "' + CONFIG.SHEET_GLAVNY + '" не найден');
  const glData = glSheet.getDataRange().getValues();
  if (glData.length < 2) {
    return {
      ok: true,
      user: user,
      rooms: [],
      works: works,
      work_cols: {},
      assignments: {},
      tip_panels: collectUniquePanels(tipyMap),
      equip: {},
      comments: {},
      server_time: now()
    };
  }
  const headers = glData[0];

  // Маппинг ИД_работы -> { col_date, col_sp } (1-based)
  // Заголовок колонки СП = Работы.Полное название + " СП" — обязательна.
  // Колонка даты (заголовок = Полное название) с 2026-09-08 необязательна:
  // факт живёт в журнале «Факт с админки», в «Главный» сайт не пишет.
  // Если колонка даты в листе осталась — она читается только как запасной
  // источник для пар, которых ещё нет в журнале.
  const workColMap = {};
  for (var j = CONFIG.REGISTRY_LAST_COL; j < headers.length; j++) {
    const h = String(headers[j] || '').trim();
    for (var w = 0; w < works.length; w++) {
      const fullName = works[w].full_name;
      const idR = works[w].id_raboty;
      if (h === fullName) {
        if (!workColMap[idR]) workColMap[idR] = {};
        workColMap[idR].col_date = j + 1;
      }
      if (h === fullName + ' СП') {
        if (!workColMap[idR]) workColMap[idR] = {};
        workColMap[idR].col_sp = j + 1;
      }
    }
  }

  // Факт выполнения: последняя строка журнала по паре «помещение + работа»
  const factMap = readFactMap_(ss, factSheetName);
  const fullNameById = {};
  for (var wf = 0; wf < works.length; wf++) fullNameById[works[wf].id_raboty] = works[wf].full_name;

  // Помещения и назначения
  const rooms = [];
  const assignments = {};
  for (var i = 1; i < glData.length; i++) {
    const row = glData[i];
    const num = row[CONFIG.COL_NUM - 1];
    if (!num) continue;

    const numStr = String(num).trim();
    const naimenovanie = String(row[CONFIG.COL_NAME - 1] || '');
    const tipyInfo = tipyMap[naimenovanie] || { panel: '', color_name: '' };

    rooms.push({
      row: i + 1,
      korp: String(row[CONFIG.COL_KORP - 1] || ''),
      floor: String(row[CONFIG.COL_FLOOR - 1] || ''),
      num: numStr,
      name: naimenovanie,
      area: formatNumber(row[CONFIG.COL_AREA - 1]),
      perim: formatNumber(row[CONFIG.COL_PERIM - 1]),
      walls: formatNumber(row[CONFIG.COL_WALLS - 1]),
      kategoria: String(row[CONFIG.COL_KATEGORIA - 1] || ''),
      chertezh: String(row[CONFIG.COL_CHERTEZH - 1] || ''),
      zahvatka: String(row[CONFIG.COL_ZAHVATKA - 1] || ''),
      ks: String(row[CONFIG.COL_KS - 1] || ''),
      tip_panel: tipyInfo.panel,
      color_name: tipyInfo.color_name
    });

    const cellAssignments = {};
    for (var wid in workColMap) {
      if (!workColMap.hasOwnProperty(wid)) continue;
      const cols = workColMap[wid];
      if (!cols.col_sp) continue;

      const spVal = row[cols.col_sp - 1];
      const sp = spVal ? String(spVal).trim() : '';

      // Дата факта: журнал главнее. Пары нет в журнале — запасной источник
      // старая колонка даты в «Главном» (если её ещё не убрали из листа).
      const factKey = numStr + '|' + (fullNameById[wid] || '');
      var dateStr;
      if (factKey in factMap) {
        dateStr = factMap[factKey];
      } else if (cols.col_date) {
        const dateVal = row[cols.col_date - 1];
        if (dateVal instanceof Date) {
          dateStr = Utilities.formatDate(dateVal, CONFIG.TIMEZONE, 'yyyy-MM-dd');
        } else if (dateVal !== '' && dateVal !== null && dateVal !== undefined) {
          dateStr = String(dateVal);
        } else {
          dateStr = '';
        }
      } else {
        dateStr = '';
      }

      if (sp || dateStr) {
        cellAssignments[wid] = { sp: sp, date: dateStr };
      }
    }
    assignments[numStr] = cellAssignments;
  }

  return {
    ok: true,
    user: user,
    rooms: rooms,
    works: works,
    work_cols: workColMap,
    assignments: assignments,
    tip_panels: collectUniquePanels(tipyMap),
    equip: loadEquip_(ss),
    comments: loadComments_(ss),
    server_time: now(),
    version_hash: computeVersionHash(headers, works.length, Object.keys(tipyMap).length)
  };
}

/**
 * Читает лист Монтаж_оборудования (одна строка = одна работа в помещении)
 * в map: номер помещения -> { works: [{ work, sp, pct, status, upd }] }.
 * Листа нет или он старой структуры (E1 не «Работа») — пустой map:
 * фронт просто не покажет блок.
 */
function loadContractorEquipment_(ss, user) {
  const equip = Object.create(null);
  for (const [num, entry] of Object.entries(loadEquip_(ss))) {
    const works = entry.works.filter(work => ownsEquipment_(user, work.sp));
    if (works.length) equip[num] = { works: works };
  }
  const rooms = [];
  if (Object.keys(equip).length) {
    const rows = ss.getSheetByName(CONFIG.SHEET_GLAVNY).getDataRange().getValues();
    for (const row of rows.slice(1)) {
      const num = String(row[CONFIG.COL_NUM - 1] || '').trim();
      if (!equip[num]) continue;
      rooms.push({
        num: num,
        korp: String(row[CONFIG.COL_KORP - 1] || ''),
        floor: String(row[CONFIG.COL_FLOOR - 1] || ''),
        name: String(row[CONFIG.COL_NAME - 1] || ''),
        area: formatNumber(row[CONFIG.COL_AREA - 1]),
        kategoria: String(row[CONFIG.COL_KATEGORIA - 1] || ''),
        tip_panel: 'Тех помещения',
        zahvatka: String(row[CONFIG.COL_ZAHVATKA - 1] || '')
      });
    }
  }
  return { ok: true, user: user, rooms: rooms, equip: equip, works: [], assignments: {},
           work_cols: {}, tip_panels: [], comments: {}, server_time: now() };
}

function loadEquip_(ss) {
  const equip = {};
  const sheet = ss.getSheetByName(CONFIG.SHEET_EQUIP);
  if (!sheet || sheet.getLastRow() < 2) return equip;
  if (String(sheet.getRange(1, CONFIG.EQUIP_COL_WORK).getValue() || '').trim() !== 'Работа') return equip;

  const data = sheet.getRange(1, 1, sheet.getLastRow(), CONFIG.EQUIP_COL_UPDATED).getValues();
  for (var i = 1; i < data.length; i++) {
    const num = String(data[i][CONFIG.EQUIP_COL_NUM - 1] || '').trim();
    const work = String(data[i][CONFIG.EQUIP_COL_WORK - 1] || '').trim();
    if (!num || !work) continue;
    if (!equip[num]) equip[num] = { works: [] };
    equip[num].works.push({
      work: work,
      sp: String(data[i][CONFIG.EQUIP_COL_SP - 1] || '').trim(),
      pct: normalizePct_(data[i][CONFIG.EQUIP_COL_PCT - 1]),
      status: String(data[i][CONFIG.EQUIP_COL_STATUS - 1] || '').trim() || 'Не начато',
      upd: String(data[i][CONFIG.EQUIP_COL_UPDATED - 1] || '')
    });
  }
  return equip;
}

/**
 * Читает лист Комментарии_помещений в map: номер помещения -> { text, upd }.
 * Листа нет — пустой map (создастся при первом сохранении комментария).
 */
function loadComments_(ss) {
  const comments = {};
  const sheet = ss.getSheetByName(CONFIG.SHEET_COMMENTS);
  if (!sheet || sheet.getLastRow() < 2) return comments;
  const data = sheet.getRange(2, 1, sheet.getLastRow() - 1, 3).getValues();
  for (var i = 0; i < data.length; i++) {
    const num = String(data[i][0] || '').trim();
    const text = String(data[i][1] || '');
    if (!num || !text) continue;
    comments[num] = { text: text, upd: String(data[i][2] || '') };
  }
  return comments;
}

/** Процент из ячейки -> целое 0..100. Пустое/мусор -> 0. */
function normalizePct_(v) {
  var n = Math.round(Number(v));
  if (isNaN(n) || n < 0) return 0;
  if (n > 100) return 100;
  return n;
}

function collectUniquePanels(tipyMap) {
  const set = {};
  for (var key in tipyMap) {
    if (tipyMap.hasOwnProperty(key)) {
      const p = tipyMap[key].panel;
      if (p) set[p] = true;
    }
  }
  return Object.keys(set);
}

function computeVersionHash(headers, worksCount, tipyCount) {
  // Простой хеш для детекта изменений структуры. Не криптографический.
  const s = headers.join('|') + '#works=' + worksCount + '#tipy=' + tipyCount;
  var hash = 0;
  for (var i = 0; i < s.length; i++) {
    hash = ((hash << 5) - hash) + s.charCodeAt(i);
    hash |= 0;
  }
  return String(hash);
}

// =============================================================================
// Write actions
// =============================================================================

// Старые setDate/clearDate (запись даты прямо в ячейку листа «Главный»)
// удалены 2026-09-08: сайт больше не пишет в «Главный», обе команды из
// doPost идут через setMarks в журнал «Факт с админки».


/**
 * Батчевая запись отметок в журнал «Факт с админки» (с 2026-09-08).
 *
 * Куда пишем: только журнал — по строке на каждое изменение
 * [Дата записи, Помещение, Работа, Действие, Кто, Когда записано].
 * Снятие отметки = строка с пустой датой и действием «снято».
 * Лист «Главный» сайт не меняет вовсе: оттуда читаются только назначения
 * подрядчиков (колонки «<Работа> СП»).
 *
 * Почему так: запись в конкретную ячейку Google Sheets периодически не
 * доходила при успешном ответе сервера (инцидент 2026-09-08; сверка журнала
 * попыток с фактом: 03.09 — 82 позиции «ок» / 39 дат в таблице, 05.09 — 12 / 0).
 * Добавление строк в конец листа за всё время не потерялось ни разу.
 *
 * Текущее состояние пары «помещение + работа» = последняя строка журнала;
 * если пары в журнале ещё нет — старая колонка даты в «Главный» (переходный
 * период, пока колонки дат не убраны из листа).
 *
 * marks: [{ action: 'set'|'clear', num, id_raboty, hint }] — hint игнорируется.
 * factSheetName — имя листа-журнала, задаётся только тестами; пусто = боевой.
 * Возвращает: { ok: true, results: [{ ok, num, id_raboty, date?, error?, note? }] }
 */
function setMarks(user, marks, factSheetName) {
  if (user.isViewer) return { ok: false, error: 'У роли «Наблюдатель» нет прав на редактирование' };
  if (user.isTech) return { ok: false, error: 'Роль «Тех помещения» отмечает только монтаж оборудования' };
  if (!Array.isArray(marks) || marks.length === 0) {
    return { ok: false, error: 'Пустой батч' };
  }

  const results = new Array(marks.length);
  // Итог контрольного перечитывания — попадает в журнал «Лог_записей»
  const verify = { written: 0, cleared: 0, retried: 0, failed: 0, failedList: [] };
  withLock_(function () {
    const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
    const sheet = ss.getSheetByName(CONFIG.SHEET_GLAVNY);
    if (!sheet) {
      for (var k = 0; k < marks.length; k++) {
        results[k] = { ok: false, num: marks[k].num, id_raboty: marks[k].id_raboty, error: 'Лист "' + CONFIG.SHEET_GLAVNY + '" не найден' };
      }
      return;
    }

    // ИД_работы -> Полное название (одно чтение Ведомость_работ)
    const workNameById = {};
    const rabotySheet = ss.getSheetByName(CONFIG.SHEET_RABOTY);
    if (rabotySheet) {
      const rabotyData = rabotySheet.getDataRange().getValues();
      for (var w = 1; w < rabotyData.length; w++) {
        const id = String(rabotyData[w][3] || '').trim();
        if (id) workNameById[id] = String(rabotyData[w][0] || '').trim();
      }
    }

    // Весь Главный одним чтением: заголовки и назначения подрядчиков
    const values = sheet.getRange(1, 1, sheet.getLastRow(), sheet.getLastColumn()).getValues();
    const headers = values[0];

    // Колонка подрядчика по работе (обязательна); колонка даты — только как
    // запасной источник состояния, если её ещё не убрали из листа.
    const colsByWorkId = {};
    function colsForWork_(idRaboty) {
      const key = String(idRaboty).trim();
      if (colsByWorkId[key]) return colsByWorkId[key];
      const workName = workNameById[key];
      var out;
      if (!workName) {
        out = { error: 'Работа не найдена: ' + idRaboty };
      } else {
        var colDate = null;
        var colSp = null;
        for (var j = 0; j < headers.length; j++) {
          const h = String(headers[j] || '').trim();
          if (h === workName) colDate = j + 1;
          if (h === workName + ' СП') colSp = j + 1;
        }
        out = colSp
          ? { colDate: colDate, colSp: colSp, workName: workName }
          : { error: 'Колонка «' + workName + ' СП» не найдена в листе Главный' };
      }
      colsByWorkId[key] = out;
      return out;
    }

    // Номер помещения -> строка листа (первое совпадение)
    const rowByNum = {};
    for (var r = 1; r < values.length; r++) {
      const numVal = String(values[r][CONFIG.COL_NUM - 1] || '').trim();
      if (numVal && !(numVal in rowByNum)) rowByNum[numVal] = r + 1;
    }

    // Факт: последняя строка журнала по паре побеждает
    const factMap = readFactMap_(ss, factSheetName);

    const today = new Date();
    const todayStr = Utilities.formatDate(today, CONFIG.TIMEZONE, 'yyyy-MM-dd');
    const stamp = new Date();
    const rowsToAppend = [];
    const targets = []; // {i, num, work, id_raboty, want} — want: дата или '' (снято)

    for (var i = 0; i < marks.length; i++) {
      const m = marks[i] || {};
      const num = m.num;
      const idRaboty = m.id_raboty;
      const action = m.action;
      try {
        const cols = colsForWork_(idRaboty);
        if (cols.error) { results[i] = { ok: false, num: num, id_raboty: idRaboty, error: cols.error }; continue; }

        const row = rowByNum[String(num).trim()];
        if (!row) { results[i] = { ok: false, num: num, id_raboty: idRaboty, error: 'Помещение не найдено: ' + num }; continue; }

        const rowVals = values[row - 1];
        const spRaw = rowVals[cols.colSp - 1];
        const spValue = spRaw ? String(spRaw).trim() : '';

        const factKey = String(num).trim() + '|' + cols.workName;
        var currentDate;
        if (factKey in factMap) {
          currentDate = factMap[factKey];
        } else if (cols.colDate) {
          currentDate = normDate_(rowVals[cols.colDate - 1]);
        } else {
          currentDate = '';
        }

        if (!user.isAdmin) {
          if (spValue !== user.name) {
            results[i] = { ok: false, num: num, id_raboty: idRaboty, error: 'Эта работа не назначена вам' };
            continue;
          }
        } else {
          if (action === 'set' && !spValue) {
            results[i] = { ok: false, num: num, id_raboty: idRaboty, error: 'Работа не назначена никому, нечего отмечать' };
            continue;
          }
        }

        if (action === 'set') {
          if (currentDate) {
            results[i] = { ok: true, num: num, id_raboty: idRaboty, date: currentDate, note: 'already_set' };
            continue;
          }
          rowsToAppend.push([today, num, cols.workName, 'отмечено', user.name, stamp]);
          targets.push({ i: i, num: num, work: cols.workName, id_raboty: idRaboty, want: todayStr });
          factMap[factKey] = todayStr; // повтор той же пары в батче увидит дату
          results[i] = { ok: true, num: num, id_raboty: idRaboty, date: todayStr, note: 'written' };
        } else if (action === 'clear') {
          if (!currentDate) {
            results[i] = { ok: true, num: num, id_raboty: idRaboty, date: '', note: 'already_empty' };
            continue;
          }
          rowsToAppend.push(['', num, cols.workName, 'снято', user.name, stamp]);
          targets.push({ i: i, num: num, work: cols.workName, id_raboty: idRaboty, want: '' });
          factMap[factKey] = '';
          results[i] = { ok: true, num: num, id_raboty: idRaboty, date: '', note: 'cleared' };
        } else {
          results[i] = { ok: false, num: num, id_raboty: idRaboty, error: 'Unknown action: ' + action };
        }
      } catch (err) {
        results[i] = { ok: false, num: num, id_raboty: idRaboty, error: String(err && err.message ? err.message : err) };
      }
    }

    if (rowsToAppend.length === 0) return;

    // --- Запись в журнал + контрольное перечитывание -----------------------
    // Пишем блоком в конец листа, затем перечитываем ровно эти строки и
    // сверяем помещение / работу / дату. Не сошлось — дописываем повторно и
    // проверяем ещё раз; и только если снова не сошлось, честно возвращаем
    // ошибку по позиции (фронт откатит карточку и покажет причину).
    const fact = getOrCreateFactSheet_(ss, factSheetName);
    const startRow = fact.getLastRow() + 1;
    fact.getRange(startRow, 1, rowsToAppend.length, 6).setValues(rowsToAppend);
    SpreadsheetApp.flush();

    const back = fact.getRange(startRow, 1, rowsToAppend.length, 3).getValues();
    const retry = [];
    for (var v = 0; v < targets.length; v++) {
      if (factRowMatches_(back[v], targets[v])) {
        if (targets[v].want) verify.written++; else verify.cleared++;
      } else {
        retry.push(targets[v]);
      }
    }

    if (retry.length > 0) {
      verify.retried = retry.length;
      const again = retry.map(function (t) {
        return [t.want ? today : '', t.num, t.work, t.want ? 'отмечено' : 'снято', user.name, stamp];
      });
      const startRow2 = fact.getLastRow() + 1;
      fact.getRange(startRow2, 1, again.length, 6).setValues(again);
      SpreadsheetApp.flush();
      const back2 = fact.getRange(startRow2, 1, again.length, 3).getValues();
      for (var v2 = 0; v2 < retry.length; v2++) {
        const t = retry[v2];
        if (factRowMatches_(back2[v2], t)) {
          if (t.want) verify.written++; else verify.cleared++;
        } else {
          results[t.i] = {
            ok: false, num: t.num, id_raboty: t.id_raboty,
            error: 'Журнал не подтвердил запись — отметка НЕ сохранена, повторите'
          };
          verify.failed++;
          if (verify.failedList.length < 20) verify.failedList.push(t.num);
        }
      }
    }
  });

  logAttempt_('setMarks', user.name, marks.length, results, marks, verify);
  return { ok: true, results: results };
}

/**
 * Разрешает подменить лист-журнал ТОЛЬКО на тестовый («Факт_тест...»).
 * Нужен для нагрузочных проверок, чтобы не мусорить в боевом журнале.
 * Любое другое имя игнорируется — подменить боевой журнал через параметр
 * запроса нельзя.
 */
function testFactSheet_(name) {
  const s = String(name || '').trim();
  return s.indexOf('Факт_тест') === 0 ? s : null;
}

/** Совпадает ли перечитанная строка журнала с тем, что мы записывали. */
function factRowMatches_(back, target) {
  if (!back) return false;
  return String(back[1] || '').trim() === String(target.num).trim() &&
         String(back[2] || '').trim() === String(target.work).trim() &&
         normDate_(back[0]) === target.want;
}

/**
 * Лист-журнал отметок; создаётся сам с нужными заголовками.
 * sheetName задают только тесты, боевой лист — CONFIG.SHEET_FACT.
 */
function getOrCreateFactSheet_(ss, sheetName) {
  const name = sheetName || CONFIG.SHEET_FACT;
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(['Дата записи', 'Помещение', 'Работа', 'Действие', 'Кто', 'Когда записано']);
  }
  return sh;
}

/**
 * Журнал отметок -> карта 'помещение|работа' -> дата ('yyyy-MM-dd', '' = снято).
 * Побеждает последняя строка по паре: журнал только дописывается, поэтому
 * порядок строк = порядок событий. Строки, внесённые в лист вручную, читаются
 * наравне с записями сайта (колонки «Действие / Кто / Когда» необязательны).
 */
function readFactMap_(ss, sheetName) {
  const map = {};
  const sh = ss.getSheetByName(sheetName || CONFIG.SHEET_FACT);
  if (!sh) return map;
  const last = sh.getLastRow();
  if (last < 2) return map;
  const vals = sh.getRange(2, 1, last - 1, 3).getValues();
  for (var i = 0; i < vals.length; i++) {
    const num = String(vals[i][1] || '').trim();
    const work = String(vals[i][2] || '').trim();
    if (!num || !work) continue;
    map[num + '|' + work] = normDate_(vals[i][0]);
  }
  return map;
}

/**
 * Пустая ли ячейка на самом деле: '' , null, undefined или строка из пробелов
 * (в листе встречаются ячейки с невидимыми пробелами после ручных правок).
 */
function isEmptyCell_(v) {
  if (v === '' || v === null || v === undefined) return true;
  if (v instanceof Date) return false;
  return String(v).trim() === '';
}

/**
 * Журнал попыток записи — лист «Лог_записей» (создаётся сам): когда, кто,
 * действие, сколько позиций, сколько ок/отказано, первые причины отказов.
 * Нужен для разбора жалоб «сохранил, а в таблице пусто» (инцидент 2026-09-03):
 * пустой журнал за спорное время = запросы до сервера не доехали.
 * Ошибка журнала не ломает запись.
 */
function logAttempt_(action, userName, total, results, marks, verify) {
  try {
    var okCount = 0, errCount = 0, reasons = [];
    var nSet = 0, nClear = 0, nAlreadySet = 0, nAlreadyEmpty = 0;
    var samples = [];
    for (var i = 0; i < results.length; i++) {
      var r = results[i] || {};
      var mk = (marks && marks[i]) ? marks[i] : {};
      if (mk.action === 'set') nSet++;
      else if (mk.action === 'clear') nClear++;
      if (r.note === 'already_set') nAlreadySet++;
      if (r.note === 'already_empty') nAlreadyEmpty++;
      if (samples.length < 10 && mk.num) {
        samples.push(String(mk.num) + ' ' + String(mk.action || '?') +
          (r.note ? '/' + r.note : (r.ok ? '' : '/отказ')));
      }
      if (r.ok) okCount++;
      else {
        errCount++;
        if (reasons.length < 3) reasons.push(String(r.num || '') + ': ' + String(r.error || ''));
      }
    }
    var v = verify || { written: 0, cleared: 0, retried: 0, failed: 0, failedList: [] };

    var ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
    var sh = ss.getSheetByName('Лог_записей');
    var headers = ['Когда', 'Кто', 'Действие', 'Позиций', 'ОК', 'Отказано', 'Первые причины',
                   'Просили поставить', 'Просили снять', 'Уже стояло', 'Уже пусто',
                   'Записано и проверено', 'Снято и проверено', 'Повторов', 'Не подтвердилось',
                   'Что не подтвердилось', 'Примеры позиций'];
    if (!sh) {
      sh = ss.insertSheet('Лог_записей');
      sh.appendRow(headers);
    } else if (sh.getLastColumn() < headers.length) {
      // Лист от прежней версии (7 колонок) — дописываем заголовки новых
      sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    }
    var reasonsStr = safeLogText_(reasons.join('; '));
    sh.appendRow([new Date(), userName, action, total, okCount, errCount, reasonsStr,
      nSet, nClear, nAlreadySet, nAlreadyEmpty,
      v.written, v.cleared, v.retried, v.failed,
      safeLogText_(v.failedList.join(', ')), safeLogText_(samples.join('; '))]);
  } catch (e) { /* журнал не должен ломать запись */ }
}

/**
 * Приводит дату к 'yyyy-MM-dd'. Понимает настоящие даты, текст 'дд.мм.гггг'
 * (~3,5 тыс. ячеек внесены вручную) и уже готовый ISO. Пустое -> ''.
 */
function normDate_(v) {
  if (v === '' || v === null || v === undefined) return '';
  if (v instanceof Date) return Utilities.formatDate(v, CONFIG.TIMEZONE, 'yyyy-MM-dd');
  var s = String(v).trim();
  if (!s) return '';
  var m = s.match(/^(\d{1,2})[.\/](\d{1,2})[.\/](\d{4})/);
  if (m) {
    return m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  return s;
}

/**
 * Сверка листа «Факт с админки» (журнал отметок: A дата, B помещение,
 * C работа полным названием) с датами листа «Главный». Только чтение.
 * Возвращает агрегаты и до 10 примеров на каждый вид расхождения —
 * данные целиком наружу не отдаются.
 */
function factCheck_() {
  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  const factSheet = ss.getSheetByName(CONFIG.SHEET_FACT);
  if (!factSheet) return { ok: false, error: 'Лист "' + CONFIG.SHEET_FACT + '" не найден' };

  // Справочник работ
  const rabotyData = ss.getSheetByName(CONFIG.SHEET_RABOTY).getDataRange().getValues();
  const workNames = {};
  for (var w = 1; w < rabotyData.length; w++) {
    const full = String(rabotyData[w][0] || '').trim();
    if (full) workNames[full] = true;
  }

  // Главный: колонки дат по названию работы + даты по помещениям
  const gl = ss.getSheetByName(CONFIG.SHEET_GLAVNY);
  const glData = gl.getDataRange().getValues();
  const headers = glData[0];
  const colDateByWork = {};
  for (var j = CONFIG.REGISTRY_LAST_COL; j < headers.length; j++) {
    const h = String(headers[j] || '').trim();
    if (workNames[h]) colDateByWork[h] = j + 1;
  }
  const glDates = {};   // 'num|work' -> 'yyyy-MM-dd'
  const knownRooms = {};
  var glFilled = 0;
  const glByWork = {};
  for (var r = 1; r < glData.length; r++) {
    const num = String(glData[r][CONFIG.COL_NUM - 1] || '').trim();
    if (!num) continue;
    knownRooms[num] = true;
    for (var wn in colDateByWork) {
      if (!colDateByWork.hasOwnProperty(wn)) continue;
      const d = normDate_(glData[r][colDateByWork[wn] - 1]);
      if (d) {
        glDates[num + '|' + wn] = d;
        glFilled++;
        glByWork[wn] = (glByWork[wn] || 0) + 1;
      }
    }
  }

  // Факт с админки: последняя строка по паре побеждает
  const fLast = ss.getSheetByName(CONFIG.SHEET_FACT).getLastRow();
  const fData = fLast > 1 ? factSheet.getRange(2, 1, fLast - 1, 3).getValues() : [];
  const fDates = {};    // 'num|work' -> 'yyyy-MM-dd' ('' = снято)
  const unknownWorks = {};
  const unknownRooms = {};
  var fRows = 0, fEmptyDate = 0;
  const fByWork = {};
  for (var i = 0; i < fData.length; i++) {
    const num = String(fData[i][1] || '').trim();
    const wn = String(fData[i][2] || '').trim();
    if (!num && !wn) continue;
    fRows++;
    if (!workNames[wn]) unknownWorks[wn] = (unknownWorks[wn] || 0) + 1;
    if (!knownRooms[num]) unknownRooms[num] = (unknownRooms[num] || 0) + 1;
    const d = normDate_(fData[i][0]);
    if (!d) fEmptyDate++;
    fDates[num + '|' + wn] = d;
  }
  for (var k in fDates) {
    if (!fDates.hasOwnProperty(k) || !fDates[k]) continue;
    const wn2 = k.split('|')[1];
    fByWork[wn2] = (fByWork[wn2] || 0) + 1;
  }

  // Сравнение
  const missingInFact = [];  // есть в Главном, нет в журнале
  const extraInFact = [];    // есть в журнале, нет в Главном
  const mismatch = [];       // дата отличается
  var okCount = 0, missingCount = 0, extraCount = 0, mismatchCount = 0;

  for (var key in glDates) {
    if (!glDates.hasOwnProperty(key)) continue;
    const g = glDates[key];
    const f = fDates[key];
    if (!f) {
      missingCount++;
      if (missingInFact.length < 10) missingInFact.push(key + ' = ' + g);
    } else if (f !== g) {
      mismatchCount++;
      if (mismatch.length < 10) mismatch.push(key + ': главный ' + g + ' / журнал ' + f);
    } else {
      okCount++;
    }
  }
  for (var key2 in fDates) {
    if (!fDates.hasOwnProperty(key2) || !fDates[key2]) continue;
    if (!glDates[key2]) {
      extraCount++;
      if (extraInFact.length < 10) extraInFact.push(key2 + ' = ' + fDates[key2]);
    }
  }

  return {
    ok: true,
    fact_sheet: CONFIG.SHEET_FACT,
    fact_rows: fRows,
    fact_pairs: Object.keys(fDates).length,
    fact_empty_date_rows: fEmptyDate,
    glavny_dates: glFilled,
    matched: okCount,
    missing_in_fact: missingCount,
    extra_in_fact: extraCount,
    date_mismatch: mismatchCount,
    unknown_works: unknownWorks,
    unknown_rooms_count: Object.keys(unknownRooms).length,
    unknown_rooms_sample: Object.keys(unknownRooms).slice(0, 10),
    by_work_glavny: glByWork,
    by_work_fact: fByWork,
    sample_missing: missingInFact,
    sample_extra: extraInFact,
    sample_mismatch: mismatch
  };
}

/** Экранирование текста для журнала: защита от formula injection. */
function safeLogText_(s) {
  var out = String(s || '');
  if (/^[=+@-]/.test(out)) out = "'" + out;
  return out.length > 400 ? out.slice(0, 400) : out;
}

/**
 * Запись факта по монтажу оборудования: процент одной работы в одном помещении
 * (строка листа Монтаж_оборудования ищется по паре номер+работа при каждом
 * запросе — защита от сдвижки строк). Статус вычисляется из процента
 * (0 — Не начато, 1–99 — В работе, 100 — Готово) и пишется автоматически.
 *
 * Права: Админ и роль «Тех помещения» — любая строка; подрядчик — только
 * строки, где он вписан в колонку «Подрядчик»; Наблюдатель — нет.
 */
function setEquip(user, num, work, pct) {
  if (user.companies) {
    const batch = setEquipBatch(user, [{ num: num, work: work, pct: pct }]);
    return batch.ok ? Object.assign({}, batch.results[0], { updated: batch.updated }) : batch;
  }
  if (user.isViewer) return { ok: false, error: 'У роли «Наблюдатель» нет прав на редактирование' };

  const workStr = String(work || '').trim();
  if (!workStr) return { ok: false, error: 'Не указана работа' };
  if (pct === null || pct === undefined || pct === '' || isNaN(Number(pct))) {
    return { ok: false, error: 'Процент не распознан: ' + pct };
  }
  const pctNum = normalizePct_(pct);
  const statusStr = pctNum >= 100 ? 'Готово' : (pctNum > 0 ? 'В работе' : 'Не начато');

  const sheet = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID).getSheetByName(CONFIG.SHEET_EQUIP);
  if (!sheet) return { ok: false, error: 'Лист "' + CONFIG.SHEET_EQUIP + '" не найден' };
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { ok: false, error: 'Лист "' + CONFIG.SHEET_EQUIP + '" пуст' };

  const refData = sheet.getRange(2, 1, lastRow - 1, CONFIG.EQUIP_COL_PCT).getValues();
  var row = null;
  var sp = '';
  var oldPct = 0;
  for (var k = 0; k < refData.length; k++) {
    if (String(refData[k][CONFIG.EQUIP_COL_NUM - 1] || '').trim() === String(num).trim() &&
        String(refData[k][CONFIG.EQUIP_COL_WORK - 1] || '').trim() === workStr) {
      row = k + 2;
      sp = String(refData[k][CONFIG.EQUIP_COL_SP - 1] || '').trim();
      oldPct = normalizePct_(refData[k][CONFIG.EQUIP_COL_PCT - 1]);
      break;
    }
  }
  if (!row) return { ok: false, error: 'Строка не найдена в листе монтажа: ' + num + ' / ' + workStr };

  if (!user.isAdmin && !user.isTech && !ownsEquipment_(user, sp)) {
    return { ok: false, error: 'Эта работа в этом помещении не назначена вам' };
  }

  const updated = now() + ' ' + user.name;
  withLock_(function () {
    const ssw = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
    const sh = ssw.getSheetByName(CONFIG.SHEET_EQUIP);
    sh.getRange(row, CONFIG.EQUIP_COL_PCT).setValue(pctNum);
    sh.getRange(row, CONFIG.EQUIP_COL_STATUS).setValue(statusStr);
    sh.getRange(row, CONFIG.EQUIP_COL_UPDATED).setValue(updated);
    if (pctNum !== oldPct) {
      logEquip_(ssw, user, [{ num: String(num).trim(), work: workStr, oldPct: oldPct, newPct: pctNum }]);
    }
  });

  return { ok: true, num: num, work: workStr, status: statusStr, pct: pctNum, updated: updated };
}

/**
 * Пакетная запись процентов монтажа: один HTTP, один Lock, одно чтение листа.
 * items: [{ num, work, pct }]. Повтор пары (num, work) в батче — последний
 * выигрывает. Запись группами через RangeList (ячейки с одинаковым значением
 * пишутся одним вызовом), точечно по ячейкам — параллельные ручные правки
 * других строк в Sheets не затираются.
 * Возвращает { ok: true, results: [{ ok, num, work, pct?, status?, error? }], updated }.
 */
function setEquipBatch(user, items) {
  if (user.isViewer) return { ok: false, error: 'У роли «Наблюдатель» нет прав на редактирование' };
  if (!Array.isArray(items) || items.length === 0) return { ok: false, error: 'Пустой батч' };
  if (items.length > 500) return { ok: false, error: 'Слишком большой батч (>500)' };

  const results = new Array(items.length);
  const updated = now() + ' ' + user.name;

  withLock_(function () {
    const sheet = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID).getSheetByName(CONFIG.SHEET_EQUIP);
    if (!sheet || sheet.getLastRow() < 2) {
      for (var k = 0; k < items.length; k++) {
        results[k] = { ok: false, num: items[k] && items[k].num, work: items[k] && items[k].work, error: 'Лист "' + CONFIG.SHEET_EQUIP + '" не найден или пуст' };
      }
      return;
    }

    // Одно чтение: пара (номер, работа) -> строка + подрядчик + текущий процент
    const refData = sheet.getRange(2, 1, sheet.getLastRow() - 1, CONFIG.EQUIP_COL_PCT).getValues();
    const rowByKey = {};
    for (var r = 0; r < refData.length; r++) {
      const key = String(refData[r][CONFIG.EQUIP_COL_NUM - 1] || '').trim() + '|' +
        String(refData[r][CONFIG.EQUIP_COL_WORK - 1] || '').trim();
      if (!(key in rowByKey)) {
        rowByKey[key] = {
          row: r + 2,
          sp: String(refData[r][CONFIG.EQUIP_COL_SP - 1] || '').trim(),
          oldPct: normalizePct_(refData[r][CONFIG.EQUIP_COL_PCT - 1])
        };
      }
    }

    // Валидация в памяти; повтор пары в батче — последний выигрывает
    const finalByKey = {}; // key -> { row, pctNum, statusStr }
    for (var i = 0; i < items.length; i++) {
      const it = items[i] || {};
      const num = String(it.num || '').trim();
      const workStr = String(it.work || '').trim();
      if (!num || !workStr) {
        results[i] = { ok: false, num: it.num, work: it.work, error: 'Не указано помещение или работа' };
        continue;
      }
      if (it.pct === null || it.pct === undefined || it.pct === '' || isNaN(Number(it.pct))) {
        results[i] = { ok: false, num: num, work: workStr, error: 'Процент не распознан: ' + it.pct };
        continue;
      }
      const rec = rowByKey[num + '|' + workStr];
      if (!rec) {
        results[i] = { ok: false, num: num, work: workStr, error: 'Строка не найдена в листе монтажа' };
        continue;
      }
      if (!user.isAdmin && !user.isTech && !ownsEquipment_(user, rec.sp)) {
        results[i] = { ok: false, num: num, work: workStr, error: 'Эта работа не назначена вам' };
        continue;
      }
      const pctNum = normalizePct_(it.pct);
      const statusStr = pctNum >= 100 ? 'Готово' : (pctNum > 0 ? 'В работе' : 'Не начато');
      finalByKey[num + '|' + workStr] = {
        row: rec.row, pctNum: pctNum, statusStr: statusStr,
        num: num, work: workStr, oldPct: rec.oldPct
      };
      results[i] = { ok: true, num: num, work: workStr, pct: pctNum, status: statusStr };
    }

    // Групповая запись: ячейки с одинаковым значением — одним setValue
    const pctGroups = {};    // pct -> [a1, ...]
    const statusGroups = {}; // статус -> [a1, ...]
    const updCells = [];
    for (var key in finalByKey) {
      if (!finalByKey.hasOwnProperty(key)) continue;
      const f = finalByKey[key];
      (pctGroups[f.pctNum] = pctGroups[f.pctNum] || []).push(a1_(f.row, CONFIG.EQUIP_COL_PCT));
      (statusGroups[f.statusStr] = statusGroups[f.statusStr] || []).push(a1_(f.row, CONFIG.EQUIP_COL_STATUS));
      updCells.push(a1_(f.row, CONFIG.EQUIP_COL_UPDATED));
    }
    for (var p in pctGroups) {
      if (pctGroups.hasOwnProperty(p)) sheet.getRangeList(pctGroups[p]).setValue(Number(p));
    }
    for (var s in statusGroups) {
      if (statusGroups.hasOwnProperty(s)) sheet.getRangeList(statusGroups[s]).setValue(s);
    }
    if (updCells.length > 0) sheet.getRangeList(updCells).setValue(updated);

    // Журнал изменений — для аналитики «за неделю/месяц»
    const logEntries = [];
    for (var lk in finalByKey) {
      if (!finalByKey.hasOwnProperty(lk)) continue;
      const lf = finalByKey[lk];
      if (lf.pctNum !== lf.oldPct) {
        logEntries.push({ num: lf.num, work: lf.work, oldPct: lf.oldPct, newPct: lf.pctNum });
      }
    }
    logEquip_(SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID), user, logEntries);
  });

  logAttempt_('setEquipBatch', user.name, items.length, results);
  return { ok: true, results: results, updated: updated };
}

/**
 * Пишет изменения процентов в лист Журнал_монтажа (создаёт при первом вызове).
 * Колонки: Дата (настоящая дата+время), Номер, Работа, Было %, Стало %, Кто.
 * Любая ошибка проглатывается — журнал не должен ломать сохранение.
 */
function logEquip_(ss, user, entries) {
  if (!entries || entries.length === 0) return;
  try {
    var sheet = ss.getSheetByName(CONFIG.SHEET_EQUIP_LOG);
    if (!sheet) {
      sheet = ss.insertSheet(CONFIG.SHEET_EQUIP_LOG);
      sheet.getRange(1, 1, 1, 6).setValues([['Дата', 'Номер помещения', 'Работа', 'Было %', 'Стало %', 'Кто']]).setFontWeight('bold');
      sheet.setFrozenRows(1);
      sheet.getRange('A:A').setNumberFormat('yyyy-mm-dd HH:mm:ss');
    }
    const stamp = new Date();
    const rows = [];
    for (var i = 0; i < entries.length; i++) {
      rows.push([stamp, entries[i].num, entries[i].work, entries[i].oldPct, entries[i].newPct, user.name || '']);
    }
    sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, 6).setValues(rows);
  } catch (e) {
    // молчим — журнал вторичен
  }
}

/**
 * Комментарий к помещению — лист Комментарии_помещений (A: Номер, B: Комментарий,
 * C: Обновлено). Лист создаётся при первом сохранении. Права: любой активный
 * пользователь, кроме Наблюдателя. Пустой текст очищает комментарий.
 * Ввод экранируется от formula injection и ограничен 500 символами.
 */
function setComment(user, num, text) {
  if (user.isViewer) return { ok: false, error: 'У роли «Наблюдатель» нет прав на редактирование' };
  const numStr = String(num || '').trim();
  if (!numStr) return { ok: false, error: 'Не указано помещение' };

  var textStr = String(text === null || text === undefined ? '' : text).slice(0, 500).trim();
  // Защита от formula injection: значения на =, +, -, @ — апостроф спереди
  if (/^[=+\-@]/.test(textStr)) textStr = "'" + textStr;

  const updated = textStr ? (now() + ' ' + user.name) : '';
  withLock_(function () {
    const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
    var sheet = ss.getSheetByName(CONFIG.SHEET_COMMENTS);
    if (!sheet) {
      sheet = ss.insertSheet(CONFIG.SHEET_COMMENTS);
      sheet.getRange(1, 1, 1, 3).setValues([['Номер помещения', 'Комментарий', 'Обновлено']]).setFontWeight('bold');
      sheet.setFrozenRows(1);
    }
    const lastRow = sheet.getLastRow();
    var row = null;
    if (lastRow > 1) {
      const nums = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (var i = 0; i < nums.length; i++) {
        if (String(nums[i][0] || '').trim() === numStr) { row = i + 2; break; }
      }
    }
    if (row) {
      sheet.getRange(row, 2, 1, 2).setValues([[textStr, updated]]);
    } else if (textStr) {
      sheet.appendRow([numStr, textStr, updated]);
    }
  });

  return { ok: true, num: numStr, text: textStr.replace(/^'/, ''), updated: updated };
}

/** A1-адрес ячейки по (row, col) 1-based — для getRangeList. */
function a1_(row, col) {
  var letters = '';
  var c = col;
  while (c > 0) {
    letters = String.fromCharCode(65 + ((c - 1) % 26)) + letters;
    c = Math.floor((c - 1) / 26);
  }
  return letters + row;
}

/**
 * Берёт script lock только на короткое время выполнения write-операции.
 * Защищает от одновременной записи в одну и ту же ячейку.
 */
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_TIMEOUT_MS);
  try {
    fn();
    SpreadsheetApp.flush();
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

/**
 * Fast path: если фронт передал hint (row + colDate + colSp), читаем только
 * нужный диапазон. Защита — проверяем что в hint.row реально стоит ожидаемый
 * Номер; если нет — fallback на полный locateCell (Sheets могли поменять).
 */
function resolveCell_(num, idRaboty, hint) {
  const sheet = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID).getSheetByName(CONFIG.SHEET_GLAVNY);
  if (!sheet) return { error: 'Лист "' + CONFIG.SHEET_GLAVNY + '" не найден' };
  return resolveCellInSheet_(sheet, num, idRaboty, hint);
}

/** То же что resolveCell_, но работает с уже открытым sheet — для батча. */
function resolveCellInSheet_(sheet, num, idRaboty, hint) {
  if (hint && hint.row && hint.colDate && hint.colSp &&
      hint.colDate > CONFIG.REGISTRY_LAST_COL && hint.colSp > CONFIG.REGISTRY_LAST_COL) {
    const fromCol = Math.min(CONFIG.COL_NUM, hint.colDate, hint.colSp);
    const toCol = Math.max(CONFIG.COL_NUM, hint.colDate, hint.colSp);
    const values = sheet.getRange(hint.row, fromCol, 1, toCol - fromCol + 1).getValues()[0];
    const actualNum = String(values[CONFIG.COL_NUM - fromCol] || '').trim();

    if (actualNum === String(num).trim()) {
      const dateVal = values[hint.colDate - fromCol];
      const spVal = values[hint.colSp - fromCol];
      var dateStr = '';
      if (dateVal instanceof Date) {
        dateStr = Utilities.formatDate(dateVal, CONFIG.TIMEZONE, 'yyyy-MM-dd');
      } else if (dateVal !== '' && dateVal !== null && dateVal !== undefined) {
        dateStr = String(dateVal);
      }
      return {
        row: hint.row,
        colDate: hint.colDate,
        colSp: hint.colSp,
        spValue: spVal ? String(spVal).trim() : '',
        currentDate: dateStr
      };
    }
    // Hint протух — fallback
  }
  return locateCell(num, idRaboty);
}

function locateCell(num, idRaboty) {
  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  const sheet = ss.getSheetByName(CONFIG.SHEET_GLAVNY);
  if (!sheet) return { error: 'Лист "' + CONFIG.SHEET_GLAVNY + '" не найден' };

  // Найти работу
  const rabotySheet = ss.getSheetByName(CONFIG.SHEET_RABOTY);
  if (!rabotySheet) return { error: 'Лист "' + CONFIG.SHEET_RABOTY + '" не найден' };
  const rabotyData = rabotySheet.getDataRange().getValues();
  var workName = null;
  for (var i = 1; i < rabotyData.length; i++) {
    if (String(rabotyData[i][3] || '').trim() === String(idRaboty).trim()) {
      workName = String(rabotyData[i][0] || '').trim();
      break;
    }
  }
  if (!workName) return { error: 'Работа не найдена: ' + idRaboty };

  // Найти колонки
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var colDate = null;
  var colSp = null;
  for (var j = 0; j < headers.length; j++) {
    const h = String(headers[j] || '').trim();
    if (h === workName) colDate = j + 1;
    if (h === workName + ' СП') colSp = j + 1;
  }
  if (!colDate || !colSp) {
    return { error: 'Колонки работы "' + workName + '" не найдены в листе Главный' };
  }

  // Найти строку
  const lastRow = sheet.getLastRow();
  const numValues = sheet.getRange(2, CONFIG.COL_NUM, lastRow - 1, 1).getValues();
  var row = null;
  for (var k = 0; k < numValues.length; k++) {
    if (String(numValues[k][0] || '').trim() === String(num).trim()) {
      row = k + 2;
      break;
    }
  }
  if (!row) return { error: 'Помещение не найдено: ' + num };

  // Текущие значения
  const dateVal = sheet.getRange(row, colDate).getValue();
  const spVal = sheet.getRange(row, colSp).getValue();
  var dateStr = '';
  if (dateVal instanceof Date) {
    dateStr = Utilities.formatDate(dateVal, CONFIG.TIMEZONE, 'yyyy-MM-dd');
  } else if (dateVal !== '' && dateVal !== null && dateVal !== undefined) {
    dateStr = String(dateVal);
  }

  return {
    row: row,
    colDate: colDate,
    colSp: colSp,
    spValue: spVal ? String(spVal).trim() : '',
    currentDate: dateStr
  };
}

/**
 * Сводка по монтажу оборудования для окна «Аналитика»:
 * текущий срез листа + прогресс за 7 и 30 дней из Журнала_монтажа.
 * Доступна любой авторизованной роли (только чтение).
 */
function equipStats() {
  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);

  // Текущий срез
  const totals = { positions: 0, done: 0, inProgress: 0, notStarted: 0 };
  const eqSheet = ss.getSheetByName(CONFIG.SHEET_EQUIP);
  if (eqSheet && eqSheet.getLastRow() > 1) {
    const data = eqSheet.getRange(2, 1, eqSheet.getLastRow() - 1, CONFIG.EQUIP_COL_PCT).getValues();
    for (var i = 0; i < data.length; i++) {
      if (!String(data[i][CONFIG.EQUIP_COL_NUM - 1] || '').trim()) continue;
      totals.positions++;
      const pct = normalizePct_(data[i][CONFIG.EQUIP_COL_PCT - 1]);
      if (pct >= 100) totals.done++;
      else if (pct > 0) totals.inProgress++;
      else totals.notStarted++;
    }
  }

  // Прогресс из журнала: окна 7 и 30 дней от текущего момента
  function emptyWindow() { return { positions: 0, completed: 0, delta: 0, byWork: {} }; }
  const week = emptyWindow();
  const month = emptyWindow();
  const logSheet = ss.getSheetByName(CONFIG.SHEET_EQUIP_LOG);
  if (logSheet && logSheet.getLastRow() > 1) {
    const nowMs = Date.now();
    const weekFrom = nowMs - 7 * 24 * 3600 * 1000;
    const monthFrom = nowMs - 30 * 24 * 3600 * 1000;
    const log = logSheet.getRange(2, 1, logSheet.getLastRow() - 1, 6).getValues();
    const weekSeen = {};
    const monthSeen = {};
    for (var r = 0; r < log.length; r++) {
      const d = log[r][0];
      if (!(d instanceof Date)) continue;
      const t = d.getTime();
      if (t < monthFrom) continue;
      const key = String(log[r][1] || '').trim() + '|' + String(log[r][2] || '').trim();
      const work = String(log[r][2] || '').trim();
      const oldPct = normalizePct_(log[r][3]);
      const newPct = normalizePct_(log[r][4]);
      const entryDelta = newPct - oldPct;
      const completed = oldPct < 100 && newPct >= 100 ? 1 : 0;

      [{ win: month, seen: monthSeen, from: monthFrom },
       { win: week,  seen: weekSeen,  from: weekFrom }].forEach(function (w) {
        if (t < w.from) return;
        if (!w.seen[key]) { w.seen[key] = true; w.win.positions++; }
        w.win.delta += entryDelta;
        w.win.completed += completed;
        if (!w.win.byWork[work]) w.win.byWork[work] = { positions: 0, completed: 0, delta: 0, seen: {} };
        const bw = w.win.byWork[work];
        if (!bw.seen[key]) { bw.seen[key] = true; bw.positions++; }
        bw.delta += entryDelta;
        bw.completed += completed;
      });
    }
    // Служебные seen-наборы наружу не отдаём
    [week, month].forEach(function (w) {
      for (var k in w.byWork) {
        if (w.byWork.hasOwnProperty(k)) delete w.byWork[k].seen;
      }
    });
  }

  return { ok: true, totals: totals, week: week, month: month, server_time: now() };
}

// =============================================================================
// Diagnostics
// =============================================================================

function pingDiagnostic() {
  try {
    const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
    const allSheets = ss.getSheets().map(function (s) { return s.getName(); });
    const expected = [CONFIG.SHEET_GLAVNY, CONFIG.SHEET_RABOTY, CONFIG.SHEET_PODRYADCHIKI, CONFIG.SHEET_TIPY];
    const sheetsFound = {};
    expected.forEach(function (name) {
      sheetsFound[name] = allSheets.indexOf(name) !== -1;
    });
    const allOk = expected.every(function (n) { return sheetsFound[n]; });

    var glavnyInfo = null;
    if (sheetsFound[CONFIG.SHEET_GLAVNY]) {
      const g = ss.getSheetByName(CONFIG.SHEET_GLAVNY);
      glavnyInfo = { rows: g.getLastRow(), cols: g.getLastColumn() };
    }

    return {
      ok: allOk,
      version: 'full',
      sheets_found: sheetsFound,
      all_sheets_in_file: allSheets,
      glavny_info: glavnyInfo,
      server_time: now()
    };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

// =============================================================================
// Setup (запускается вручную из Apps Script Editor один раз)
// =============================================================================

/**
 * Создаёт листы Работы, Подрядчики, Типы помещений если их нет,
 * наполняет стартовыми данными. Также добавляет недостающие парные колонки
 * работ в лист Главный. Безопасно: ничего не перезаписывает.
 *
 * Запуск: в Apps Script Editor выбрать setupAll в dropdown функций, нажать Run.
 * Результат смотреть в View → Logs (или Ctrl+Enter).
 */
function setupAll() {
  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  const report = [];

  // 1. Работы
  report.push(setupSheet_(ss, CONFIG.SHEET_RABOTY,
    ['Полное название', 'Поверхность', 'Название для площадки', 'ИД_работы'],
    [
      ['Гидроизоляция полов', 'Полы', 'Гидроизоляция', 'down_hydro'],
      ['Заливка стяжки', 'Полы', 'Стяжка', 'down_st'],
      ['Укладка плитки', 'Полы', 'Плитка', 'down_kerama'],
      ['Покраска потолка', 'Потолки', 'Покраска потолок', 'up_color'],
      ['Штукатурка стен', 'Стены', 'Штукатурка', 'wall_stukat'],
      ['Покраска стен', 'Стены', 'Покраска стены', 'wall_paint'],
      ['Монтаж двери', 'Двери', 'Двери', 'doors'],
      ['Заливка топпинга', 'Полы', 'Топпинг', 'down_topping'],
      ['Укладка линолеума', 'Полы', 'Линолеум', 'down_linoleum']
    ]
  ));

  // 2. Подрядчики
  report.push(setupSheet_(ss, CONFIG.SHEET_PODRYADCHIKI,
    ['Подрядчик', 'ИД_подрядчик', 'Статус', 'Токен'],
    [
      ['Овчинников',   'ovchi',  'Активен', '81bc3299c7ceb6fb'],
      ['Спектр',       'spectr', 'Активен', 'ce3d0facb5187091'],
      ['Альфа Строй',  'alfa',   'Активен', '8ca318c5521b5b66'],
      ['Админ',        'admin',  'Активен', genToken_()]
    ]
  ));

  // 3. Типы помещений
  report.push(setupSheet_(ss, CONFIG.SHEET_TIPY,
    ['Тип_помещения_детально', 'Тип_помещения_панель', 'Цвет'],
    [
      ['Кладовая', 'Кладовая', 'Желтый'],
      ['Тамбур-шлюз (ЛХ/ПБЗ)', 'ТШ', ''],
      ['Лестничная клетка', 'ЛК', ''],
      ['Архив', 'Прочие помещения', ''],
      ['Душевая охраны', 'Прочие помещения', ''],
      ['Комната отдыха (охрана)', 'Прочие помещения', ''],
      ['Раздевалка мужская', 'Прочие помещения', ''],
      ['Комната приема пищи', 'Прочие помещения', ''],
      ['Душевая мужская', 'Прочие помещения', ''],
      ['Душевая женская', 'Прочие помещения', ''],
      ['Раздевалка женская', 'Прочие помещения', ''],
      ['ПУИ', 'Прочие помещения', ''],
      ['Комната отдыха (техники)', 'Прочие помещения', ''],
      ['Склад материалов и оборудования', 'Прочие помещения', ''],
      ['Мастерская', 'Прочие помещения', ''],
      ['Помещение КНС', 'Тех помещения', 'Серый'],
      ['Проход', 'Прочие помещения', ''],
      ['Коридор', 'Прочие помещения', ''],
      ['Тамбур-шлюз', 'Прочие помещения', ''],
      ['Помещение для уборочной машины', 'Прочие помещения', ''],
      ['Инвентарная', 'Прочие помещения', ''],
      ['Автостоянка', 'Автостоянка', ''],
      ['Лифтовой холл', 'ЛХ', ''],
      ['Тамбур', 'Тамбур', '']
    ]
  ));

  // 4. Колонки работ в Главном
  report.push(addMissingWorkColumns_(ss));

  // 5. Покажем итоговые токены для удобства
  report.push(getTokensReport_(ss));

  const summary = report.join('\n\n');
  Logger.log(summary);
  return summary;
}

/**
 * Создаёт лист Монтаж_оборудования (одна строка = одна работа в помещении)
 * и наполняет по наборам EQUIP_WORKSETS: электрощитовые, кроссовые, венткамеры
 * из группы «Тех помещения» Главного. Идемпотентно: лист новой структуры уже
 * есть — ничего не меняет. Лист СТАРОЙ структуры (плоские позиции в колонках)
 * не удаляется — переименовывается в архив.
 *
 * Вызывается через ?action=setupEquip&token=... (любой активный пользователь,
 * кроме Наблюдателя) или вручную из редактора: setupEquipSheetManual.
 */
function setupEquipSheet(user) {
  if (user && user.isViewer) {
    return { ok: false, error: 'У роли «Наблюдатель» нет прав на настройку' };
  }
  const result = { ok: true };
  withLock_(function () {
    const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
    var sheet = ss.getSheetByName(CONFIG.SHEET_EQUIP);
    var existingSheet = null; // лист новой структуры — дозаполним недостающие строки
    if (sheet) {
      const e1 = String(sheet.getRange(1, CONFIG.EQUIP_COL_WORK).getValue() || '').trim();
      if (e1 === 'Работа') {
        existingSheet = sheet;
      } else {
        // Старая структура — в архив (не удаляем данные)
        var archName = CONFIG.SHEET_EQUIP + '_архив';
        if (ss.getSheetByName(archName)) {
          archName += '_' + Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd_HHmmss');
        }
        sheet.setName(archName);
        result.archived = archName;
      }
    }

    // Тип помещения -> группа панели
    const tipySheet = ss.getSheetByName(CONFIG.SHEET_TIPY);
    if (!tipySheet) throw new Error('Лист "' + CONFIG.SHEET_TIPY + '" не найден');
    const tipyData = tipySheet.getDataRange().getValues();
    const panelByName = {};
    for (var i = 1; i < tipyData.length; i++) {
      if (tipyData[i][0]) panelByName[String(tipyData[i][0]).trim()] = String(tipyData[i][1] || '').trim();
    }

    // Тех-помещения из Главного (реестровый порядок), подбор набора работ по имени
    const glSheet = ss.getSheetByName(CONFIG.SHEET_GLAVNY);
    if (!glSheet) throw new Error('Лист "' + CONFIG.SHEET_GLAVNY + '" не найден');
    const glData = glSheet.getDataRange().getValues();
    const rows = [];
    var roomsMatched = 0;
    for (var r = 1; r < glData.length; r++) {
      const num = String(glData[r][CONFIG.COL_NUM - 1] || '').trim();
      if (!num) continue;
      const name = String(glData[r][CONFIG.COL_NAME - 1] || '').trim();
      if (panelByName[name] !== CONFIG.EQUIP_PANEL) continue;

      var workset = null;
      const nameLow = name.toLowerCase().replace(/ё/g, 'е');
      for (var w = 0; w < EQUIP_WORKSETS.length; w++) {
        if (nameLow.indexOf(EQUIP_WORKSETS[w].match) !== -1) { workset = EQUIP_WORKSETS[w]; break; }
      }
      if (!workset) continue; // тип без набора работ — админ добавит строки вручную при необходимости

      roomsMatched++;
      for (var j = 0; j < workset.works.length; j++) {
        rows.push([
          num,
          String(glData[r][CONFIG.COL_KORP - 1] || ''),
          String(glData[r][CONFIG.COL_FLOOR - 1] || ''),
          name,
          workset.works[j],
          '', // Подрядчик — заполняет админ в таблице
          0, 'Не начато', '' // Процент / Статус / Обновлено
        ]);
      }
    }
    if (rows.length === 0) throw new Error('Не найдено помещений под наборы работ');

    const pctRule = SpreadsheetApp.newDataValidation()
      .requireNumberBetween(0, 100).setAllowInvalid(false).build();
    const statusRule = SpreadsheetApp.newDataValidation()
      .requireValueInList(EQUIP_STATUSES, true).setAllowInvalid(false).build();

    if (existingSheet) {
      // Дозаполнение: добавляем в конец только пары (помещение, работа),
      // которых ещё нет. Существующие строки (проценты, подрядчиков) не трогаем.
      sheet = existingSheet;
      const existingPairs = {};
      if (sheet.getLastRow() > 1) {
        const cur = sheet.getRange(2, 1, sheet.getLastRow() - 1, CONFIG.EQUIP_COL_WORK).getValues();
        for (var c = 0; c < cur.length; c++) {
          existingPairs[String(cur[c][CONFIG.EQUIP_COL_NUM - 1] || '').trim() + '|' +
            String(cur[c][CONFIG.EQUIP_COL_WORK - 1] || '').trim()] = true;
        }
      }
      const toAdd = [];
      for (var a = 0; a < rows.length; a++) {
        if (!existingPairs[String(rows[a][0]).trim() + '|' + String(rows[a][4]).trim()]) toAdd.push(rows[a]);
      }
      if (toAdd.length === 0) {
        result.note = 'up_to_date';
        result.rows = Math.max(0, sheet.getLastRow() - 1);
        return;
      }
      const startRow = sheet.getLastRow() + 1;
      sheet.getRange(startRow, 1, toAdd.length, toAdd[0].length).setValues(toAdd);
      sheet.getRange(startRow, CONFIG.EQUIP_COL_PCT, toAdd.length, 1).setDataValidation(pctRule);
      sheet.getRange(startRow, CONFIG.EQUIP_COL_STATUS, toAdd.length, 1).setDataValidation(statusRule);
      result.added = toAdd.length;
      result.rows = sheet.getLastRow() - 1;
      return;
    }

    const headers = [
      'Номер помещения', 'Корпус', 'Этаж', 'Наименование',
      'Работа', 'Подрядчик', '% готовности', 'Статус', 'Обновлено'
    ];
    sheet = ss.insertSheet(CONFIG.SHEET_EQUIP);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sheet.getRange(2, 1, rows.length, headers.length).setValues(rows);
    sheet.setFrozenRows(1);
    sheet.getRange(2, CONFIG.EQUIP_COL_PCT, rows.length, 1).setDataValidation(pctRule);
    sheet.getRange(2, CONFIG.EQUIP_COL_STATUS, rows.length, 1).setDataValidation(statusRule);
    sheet.autoResizeColumns(1, headers.length);

    result.created = true;
    result.rooms = roomsMatched;
    result.rows = rows.length;
  });
  return result;
}

/** Ручной запуск создания листа монтажа из редактора Apps Script. */
function setupEquipSheetManual() {
  const res = setupEquipSheet(null);
  Logger.log(JSON.stringify(res));
  return res;
}

/**
 * Показывает текущие токены подрядчиков. Запускать из редактора.
 */
function getTokens() {
  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  const report = getTokensReport_(ss);
  Logger.log(report);
  return report;
}

/**
 * Регенерирует токен указанного подрядчика. Запускать из редактора.
 * Поменяйте параметр idPodryadchik на нужный (например 'admin' или 'spectr').
 */
function regenerateToken(idPodryadchik) {
  const id = idPodryadchik || 'admin';
  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  const sheet = ss.getSheetByName(CONFIG.SHEET_PODRYADCHIKI);
  if (!sheet) throw new Error('Лист Подрядчики не найден');
  const data = sheet.getDataRange().getValues();
  for (var i = 1; i < data.length; i++) {
    if (String(data[i][1]).trim() === id) {
      const newToken = genToken_();
      sheet.getRange(i + 1, 4).setValue(newToken);
      const msg = 'Подрядчик "' + data[i][0] + '" (id=' + id + ') — новый токен: ' + newToken;
      Logger.log(msg);
      return msg;
    }
  }
  throw new Error('Подрядчик с ИД_подрядчик=' + id + ' не найден');
}

function setupSheet_(ss, name, headers, data) {
  var sheet = ss.getSheetByName(name);
  if (sheet) {
    return '[пропущено] Лист "' + name + '" уже существует (' + sheet.getLastRow() + ' строк)';
  }
  sheet = ss.insertSheet(name);
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  if (data.length > 0) {
    sheet.getRange(2, 1, data.length, headers[0] ? headers.length : data[0].length).setValues(data);
  }
  sheet.setFrozenRows(1);
  sheet.autoResizeColumns(1, headers.length);
  return '[создан] Лист "' + name + '" — ' + data.length + ' строк';
}

function addMissingWorkColumns_(ss) {
  const glSheet = ss.getSheetByName(CONFIG.SHEET_GLAVNY);
  const rabotySheet = ss.getSheetByName(CONFIG.SHEET_RABOTY);
  if (!glSheet || !rabotySheet) return '[пропущено] Главный или Работы не найдены, колонки не добавлены';

  const rabotyData = rabotySheet.getDataRange().getValues();
  const works = [];
  for (var i = 1; i < rabotyData.length; i++) {
    if (rabotyData[i][0]) works.push(String(rabotyData[i][0]).trim());
  }

  const headers = glSheet.getRange(1, 1, 1, glSheet.getLastColumn()).getValues()[0]
    .map(function (h) { return String(h || '').trim(); });
  const headerSet = {};
  headers.forEach(function (h) { headerSet[h] = true; });

  const toAdd = [];
  works.forEach(function (w) {
    if (!headerSet[w]) toAdd.push(w);
    if (!headerSet[w + ' СП']) toAdd.push(w + ' СП');
  });

  if (toAdd.length === 0) {
    return '[ok] Все колонки работ уже есть в Главном (' + works.length + ' работ)';
  }

  const startCol = glSheet.getLastColumn() + 1;
  // Проверка безопасности: добавляем только после реестровой части
  if (startCol <= CONFIG.REGISTRY_LAST_COL) {
    throw new Error('Безопасность: startCol ' + startCol + ' внутри реестра');
  }
  glSheet.getRange(1, startCol, 1, toAdd.length).setValues([toAdd]).setFontWeight('bold');
  return '[добавлены] Колонки работ в Главном: ' + toAdd.join(', ');
}

function getTokensReport_(ss) {
  const sheet = ss.getSheetByName(CONFIG.SHEET_PODRYADCHIKI);
  if (!sheet) return '[ошибка] Лист Подрядчики не найден';
  const data = sheet.getDataRange().getValues();
  const lines = ['Токены подрядчиков:'];
  for (var i = 1; i < data.length; i++) {
    if (!data[i][0]) continue;
    lines.push('  ' + data[i][0] + ' (' + data[i][1] + ', ' + data[i][2] + '): ' + data[i][3]);
  }
  return lines.join('\n');
}

function genToken_() {
  var hex = '';
  while (hex.length < 16) {
    hex += Math.floor(Math.random() * 4294967295).toString(16);
  }
  return hex.slice(0, 16);
}

// =============================================================================
// Utilities
// =============================================================================

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Записывает строку в лист «Лог_входов». Если листа нет — создаёт с заголовками.
 * Безопасно: любая ошибка проглатывается, чтобы не сломать вход пользователя.
 */
function logLogin_(user, userAgent) {
  try {
    const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
    var sheet = ss.getSheetByName(CONFIG.SHEET_LOG);
    if (!sheet) {
      sheet = ss.insertSheet(CONFIG.SHEET_LOG);
      sheet.appendRow(['Дата', 'Время', 'Подрядчик', 'ИД_подрядчик', 'Роль', 'User-Agent']);
      sheet.setFrozenRows(1);
      sheet.getRange('A:A').setNumberFormat('yyyy-mm-dd');
      sheet.getRange('B:B').setNumberFormat('HH:mm:ss');
    }
    const now = new Date();
    const role = user.isAdmin ? 'Админ' : (user.isViewer ? 'Наблюдатель' : (user.isTech ? 'Тех помещения' : 'Подрядчик'));
    sheet.appendRow([
      Utilities.formatDate(now, CONFIG.TIMEZONE, 'yyyy-MM-dd'),
      Utilities.formatDate(now, CONFIG.TIMEZONE, 'HH:mm:ss'),
      user.name || '',
      user.id || '',
      role,
      String(userAgent || '').slice(0, 200)
    ]);
  } catch (e) {
    // молчим — лог не должен мешать работе
  }
}

function assertWritableColumn(col) {
  if (col <= CONFIG.REGISTRY_LAST_COL) {
    throw new Error(
      'Запись в реестровую часть листа Главный запрещена. ' +
      'Колонка ' + col + ' <= ' + CONFIG.REGISTRY_LAST_COL + ' (L). ' +
      'Только M+ (>= 13) разрешены для записи.'
    );
  }
}

function formatNumber(v) {
  if (v === '' || v === null || v === undefined) return '';
  if (typeof v === 'number') {
    // округление до 2 знаков чтобы не было артефактов вроде 26.369999999999997
    return String(Math.round(v * 100) / 100).replace('.', ',');
  }
  return String(v);
}

function now() {
  return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
}
