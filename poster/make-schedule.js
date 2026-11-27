'use strict';
// Расписание постов Tarotland для автопостера: по аккаунту на язык (tr, en, ru), до трёх слотов в день (утро, день, вечер);
// сколько постов в какой день, задаёт pattern в config.json (Макс 27.11: «2-3 поста в день for now»).
// Каждый пост ставится в свой слот по времени суток и по строке «когда выкладывать» (дни недели, числа месяца).
//   node poster/make-schedule.js [--start 2026-12-01] [--days 200] [--langs tr,en,ru]
// Итог: poster/schedule.json. Уже выложенные посты (poster/posted.json) не ставятся заново,
// поэтому файл можно пересобрать в любой день, и он продолжит с того места, где остановились.
const fs = require('fs'), path = require('path');
const HERE = path.resolve(__dirname, '..'), OUT = path.join(__dirname, 'schedule.json');
const CFG = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? a.concat([[x.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]]) : a), []));
const langs = String(args.langs || Object.keys(CFG.accounts).join(',')).split(',');
const days = Number(args.days || 200);
const today = new Date().toISOString().slice(0, 10);
const start = args.start || CFG.start || today;

// местное время в часовом поясе аккаунта -> момент в UTC (с учётом летнего времени)
function offsetMs(utcMs, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - utcMs;
}
function localToUtc(date, time, tz) {
  const [y, m, d] = date.split('-').map(Number), [hh, mm] = time.split(':').map(Number), guess = Date.UTC(y, m - 1, d, hh, mm);
  let t = guess - offsetMs(guess, tz); t = guess - offsetMs(t, tz);
  return new Date(t).toISOString();
}
const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// строка «когда выкладывать» -> разрешённые дни недели (0 вс ... 6 сб), числа месяца и слоты
const WD = [
  [/в начале недели|в понедельник или вторник/, [1, 2]],
  [/понедельник-среду/, [1, 2, 3]],
  [/понедельник-четверг/, [1, 2, 3, 4]],
  [/среду-пятницу/, [3, 4, 5]],
  [/четверг-субботу/, [4, 5, 6]],
  [/четверг-воскресенье/, [4, 5, 6, 0]],
  [/пятницу-воскресенье/, [5, 6, 0]],
  [/субботу или воскресенье/, [6, 0]],
];
function rules(post) {
  // слот по времени суток из строки «когда выкладывать»; если там о времени ничего нет, пост может встать в любой слот,
  // но свой (по виду: утро светлое, день цветной, вечер тёмный) предпочтительнее
  const s = post.count || '', r = { slots: ['m', 'd', 'e'], own: post.time };
  for (const [re, set] of WD) if (re.test(s)) { r.weekdays = set; break; }
  if (/с 1 по 10/.test(s)) r.mdays = [1, 10];
  else if (/первых числах/.test(s)) r.mdays = [1, 7];
  else if (/первой половине месяца/.test(s)) r.mdays = [1, 15];
  else if (/не в конце месяца/.test(s)) r.mdays = [1, 24];
  if (/накануне или рано утром/.test(s)) r.slots = ['e', 'm'];
  else if (/днём или вечером/.test(s)) r.slots = ['d', 'e'];
  else if (/[Вв]ыкладывать (поздно )?вечером|, вечером/.test(s)) r.slots = ['e'];
  else if (/[Вв]ыкладывать утром|утром в понедельник/.test(s)) r.slots = ['m'];
  return r;
}
// насколько свободен пост: доля дней недели и чисел месяца, в которые его можно ставить, и число слотов
const freedom = (r) => (r.weekdays ? r.weekdays.length / 7 : 1) * (r.mdays ? (r.mdays[1] - r.mdays[0] + 1) / 31 : 1) * (r.slots.length / 3);
const fits = (r, date, slot) => {
  const wd = new Date(date + 'T00:00:00Z').getUTCDay(), md = Number(date.slice(8));
  return r.slots.includes(slot) && (!r.weekdays || r.weekdays.includes(wd)) && (!r.mdays || (md >= r.mdays[0] && md <= r.mdays[1]));
};

const posts = JSON.parse(fs.readFileSync(path.join(HERE, 'manifest.json'), 'utf8')).posts;
const posted = fs.existsSync(path.join(__dirname, 'posted.json')) ? JSON.parse(fs.readFileSync(path.join(__dirname, 'posted.json'), 'utf8')) : {};
// порядок: каждый вид постов (твиты, одиночные, карусели, промо) растянут по всему расписанию, чтобы они перемежались
const byKind = {};
for (const p of posts) (byKind[p.kind] = byKind[p.kind] || []).push(p);
const order = Object.values(byKind).flatMap((list) => list.map((p, i) => ({ p, rank: (i + 0.5) / list.length }))).sort((a, b) => a.rank - b.rank).map((x) => x.p);

const out = { made: new Date().toISOString(), start, note: 'Собрано poster/make-schedule.js. Время в UTC; местное время аккаунта в поле local.', items: [] };
const report = [];
for (const lang of langs) {
  const acc = CFG.accounts[lang]; if (!acc) throw Error('нет аккаунта для языка ' + lang + ' в poster/config.json');
  const manual = (CFG.manual && CFG.manual[lang]) || []; // посты, которые Макс выкладывает руками для сравнения
  const queue = order.filter((p) => p.files[lang] && !(posted[lang] && posted[lang][p.id]) && !manual.includes(p.id));
  let placed = 0, lastDate = start;
  for (let d = 0; d < days && queue.length; d++) {
    const date = addDays(start, d);
    // сколько постов в какой день: дни по кругу из config (pattern), например три поста, потом два
    const pattern = acc.pattern || CFG.pattern || [['m', 'd', 'e']], todays = pattern[d % pattern.length];
    for (const slot of ['m', 'd', 'e']) {
      if (!acc.slots[slot] || !todays.includes(slot)) continue;
      // из подходящих берём пост с самыми узкими условиями, при равенстве тот, что раньше в очереди
      let i = -1, best = Infinity;
      queue.forEach((p, k) => { const r = rules(p); if (!fits(r, date, slot)) return; const f = freedom(r) + (slot === r.own ? 0 : 2.5); if (f < best) { best = f; i = k; } });
      if (i < 0) continue;
      const p = queue.splice(i, 1)[0];
      const t = acc.slots[slot], when = localToUtc(date, t, acc.tz);
      if (Date.parse(when) < Date.now()) { queue.unshift(p); continue; } // прошедший слот сегодняшнего дня пропускаем
      out.items.push({ lang, id: p.id, kind: p.kind, when, local: date + ' ' + t + ' ' + acc.tz, slot, images: p.files[lang]['4x5'], caption: 'posts/' + p.id + '/caption-' + lang + '.txt', count: p.count });
      placed++; lastDate = date;
    }
  }
  report.push(lang + ': ' + placed + ' постов, с ' + start + ' по ' + lastDate + (queue.length ? '; не встали в ' + days + ' дней: ' + queue.map((p) => p.id).join(', ') : ''));
}
out.items.sort((a, b) => a.when.localeCompare(b.when) || a.lang.localeCompare(b.lang));
fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
console.log(report.join('\n') + '\nзаписано ' + path.relative(HERE, OUT));
