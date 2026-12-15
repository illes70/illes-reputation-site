/*!
 * Ille's Reputation Widget
 * Two tools in one embeddable card:
 *   1. Reputation check  – a 2-minute self-assessment that scores a visitor's
 *      online reputation (0–100), names their top 3 priorities and turns the
 *      result into a pre-filled consultation request.
 *   2. Rating calculator – how many new reviews it takes to reach a target
 *      star rating, how long that takes, and a month-by-month projection.
 *
 * Embed anywhere (no dependencies, styles are isolated in Shadow DOM):
 *   <script src="widget/reputation-widget.js" defer></script>
 *   <illes-reputation-widget lang="hu"></illes-reputation-widget>
 *
 * Attributes
 *   lang   "en" | "hu"       – starting language (default: page language, else "en")
 *   email  address           – where consultation requests go
 *   tab    "check" | "calc"  – which tool opens first (default "check")
 */
(() => {
  'use strict';

  const TAG = 'illes-reputation-widget';
  if (!window.customElements || customElements.get(TAG)) return;

  const DEFAULT_EMAIL = 'reputationmanagementilles@gmail.com';
  const EMAIL_RE = /^[^\s@<>"'()]+@[^\s@<>"'()]+\.[^\s@<>"'()]+$/;
  const LANGS = ['en', 'hu'];

  /* ------------------------------------------------------------------ */
  /* Reputation check: questions and scoring                             */
  /* ------------------------------------------------------------------ */

  // `max` is the question's weight; points are summed over the questions
  // that apply to this visitor and normalised to 0–100.
  const QUESTIONS = [
    { id: 'who', options: ['business', 'professional', 'private'] },
    { id: 'serp', max: 30, options: ['positive', 'mixed', 'negative', 'top3', 'unknown'],
      pts: { positive: 30, mixed: 22, negative: 10, top3: 0, unknown: 12 } },
    { id: 'crisis', max: 20, options: ['none', 'old', 'recent'],
      pts: { none: 20, old: 10, recent: 0 } },
    { id: 'rating', max: 20, options: ['high', 'good', 'mid', 'low', 'none'],
      pts: { high: 20, good: 15, mid: 8, low: 2, none: 8 },
      when: (a) => a.who !== 'private' },
    { id: 'count', max: 10, options: ['many', 'some', 'few'],
      pts: { many: 10, some: 6, few: 2 },
      when: (a) => a.who !== 'private' && a.rating !== 'none' },
    { id: 'reply', max: 10, options: ['always', 'sometimes', 'never'],
      pts: { always: 10, sometimes: 5, never: 0 },
      when: (a) => a.who !== 'private' && a.rating !== 'none' },
    { id: 'presence', max: 10, options: ['full', 'partial', 'none'],
      pts: { full: 10, partial: 5, none: 0 } },
  ];

  const activeQuestions = (answers) => QUESTIONS.filter((q) => !q.when || q.when(answers));

  function scoreOf(answers) {
    let got = 0;
    let max = 0;
    for (const q of activeQuestions(answers)) {
      if (!q.max) continue;
      max += q.max;
      got += q.pts[answers[q.id]] || 0;
    }
    let score = max ? Math.round((got / max) * 100) : 0;
    // Visible damage caps the score, whatever else is in good shape.
    if (answers.serp === 'top3' || answers.crisis === 'recent') score = Math.min(score, 59);
    if (answers.serp === 'negative') score = Math.min(score, 79);
    return score;
  }

  const BANDS = [
    { id: 'good', min: 80, color: '#0aac23' },
    { id: 'warning', min: 60, color: '#fbb315' },
    { id: 'serious', min: 40, color: '#f18a59' },
    { id: 'critical', min: 0, color: '#dc3c3d' },
  ];
  const bandOf = (score) => BANDS.find((b) => score >= b.min);

  // Which service on the site each recommendation leads to.
  const REC_SERVICE = {
    serp_top3: 'remove', serp_negative: 'remove', crisis_recent: 'remove', crisis_old: 'remove',
    serp_unknown: 'search',
    rating_low: 'reviews', rating_mid: 'reviews', rating_good: 'reviews', rating_none: 'reviews',
    count_few: 'reviews', count_some: 'reviews', reply_never: 'reviews', reply_some: 'reviews',
    presence_none: 'presence', presence_partial: 'presence',
    monitor: 'brand',
  };

  function recommendationsFor(a) {
    const out = [];
    const add = (key, prio, action) => out.push({ key, prio, action });
    if (a.serp === 'top3') add('serp_top3', 1);
    if (a.serp === 'negative') add('serp_negative', 2);
    if (a.serp === 'unknown') add('serp_unknown', 4);
    if (a.crisis === 'recent') add('crisis_recent', 1);
    if (a.crisis === 'old') add('crisis_old', 4);
    if (a.who !== 'private') {
      if (a.rating === 'low') add('rating_low', 2, 'calc');
      if (a.rating === 'mid') add('rating_mid', 4, 'calc');
      if (a.rating === 'good') add('rating_good', 6, 'calc');
      if (a.rating === 'none') add('rating_none', 5);
      if (a.rating !== 'none') {
        if (a.count === 'few') add('count_few', 5);
        if (a.count === 'some') add('count_some', 7);
        if (a.reply === 'never') add('reply_never', 3);
        if (a.reply === 'sometimes') add('reply_some', 6);
      }
    }
    if (a.presence === 'none') add('presence_none', 3);
    if (a.presence === 'partial') add('presence_partial', 6);
    out.sort((x, y) => x.prio - y.prio);
    const top = out.slice(0, 3);
    if (top.length < 3) top.push({ key: 'monitor', prio: 9 });
    return top;
  }

  // Starting values for the calculator, taken from the check's answers.
  const RATING_PREFILL = { high: 4.6, good: 4.2, mid: 3.7, low: 3.2 };
  const COUNT_PREFILL = { many: 60, some: 25, few: 6 };

  /* ------------------------------------------------------------------ */
  /* Rating calculator                                                   */
  /* ------------------------------------------------------------------ */

  const EPS = (x) => Math.round(x * 1e9) / 1e9; // absorb floating-point noise
  const parseNum = (s) => {
    if (s === '' || s == null) return NaN;
    return Number(String(s).trim().replace(',', '.'));
  };

  function computeCalc(c) {
    const R = parseNum(c.R);
    const N = parseNum(c.N);
    const T = parseNum(c.T);
    const r = parseNum(c.r);
    const M = String(c.M).trim() === '' ? 0 : parseNum(c.M);
    const errors = {};
    const isRating = (v) => v >= 1 && v <= 5;
    if (!(Number.isInteger(N) && N >= 0)) errors.N = 'count';
    if (N > 0 && !isRating(R)) errors.R = 'rating';
    if (!isRating(T)) errors.T = 'rating';
    if (!isRating(r)) errors.r = 'rating';
    if (!(M >= 0)) errors.M = 'perMonth';
    if (Object.keys(errors).length) return { status: 'invalid', errors };

    const base = { R, N, T, r, M };

    if (N > 0 && R >= T) {
      // How many 1★ reviews in a row would pull the average below target.
      const margin = T <= 1 ? null : Math.floor(EPS((N * (R - T)) / (T - 1))) + 1;
      // Cost of a single 1★ review at the current level.
      const offsetNow = r > R ? Math.ceil(EPS((R - 1) / (r - R))) : null;
      return { ...base, status: 'reached', margin, offsetNow };
    }

    let needed;
    if (N === 0) {
      if (r < T) return { ...base, status: 'impossible' };
      needed = 1;
    } else {
      if (r <= T) return { ...base, status: T >= 5 ? 'perfect' : 'impossible' };
      needed = Math.max(1, Math.ceil(EPS((N * (T - R)) / (r - T))));
    }

    const months = M > 0 ? Math.ceil(EPS(needed / M)) : null;
    const offset = r > T && T > 1 ? Math.ceil(EPS((T - 1) / (r - T))) : null;

    let series = null;
    let horizon = null;
    if (months != null) {
      horizon = Math.min(Math.max(months, 3), 60);
      series = [];
      for (let i = 0; i <= horizon; i++) {
        const added = i * M;
        const total = N + added;
        const avg = total > 0 ? ((N > 0 ? R * N : 0) + r * added) / total : null;
        series.push({ month: i, total: Math.round(total), avg });
      }
      if (series[0].avg == null) series.shift(); // no reviews yet: start at month 1
    }
    return { ...base, status: 'ok', needed, months, offset, series, horizon };
  }

  /* ------------------------------------------------------------------ */
  /* Copy                                                                */
  /* ------------------------------------------------------------------ */

  // Hungarian definite article for a number as written ("a 4,5" / "az 5,0").
  const huArticle = (s) => (/^(1(?!\d)|5)/.test(String(s)) ? 'az' : 'a');

  const I18N = {
    en: {
      locale: 'en-US',
      brand: 'Reputation toolkit',
      tabs: { check: 'Reputation check', calc: 'Rating calculator' },
      langLabel: 'Language',
      intro: {
        title: 'Free reputation check',
        lead: 'See how your online reputation looks to a potential client, and what to fix first.',
        points: ['Score out of 100', 'Your top 3 priorities', 'Free and anonymous'],
        meta: 'About 2 minutes. Nothing is sent anywhere unless you choose to send it.',
        start: 'Start the check',
      },
      progress: (n, total) => `Question ${n} of ${total}`,
      back: 'Back',
      q: {
        who: { title: 'Who is this check for?', short: 'Profile',
          o: { business: ['A business or brand'],
            professional: ['A professional or public figure', 'Doctor, lawyer, executive, creator…'],
            private: ['Myself, as a private person'] } },
        serp: { title: 'Search your name (or business name) on Google in a private window. What is on the first page?',
          short: 'Google page 1',
          o: { positive: ['Only my own or positive content'],
            mixed: ['Mostly positive, some neutral or unrelated results'],
            negative: ['At least one negative result', 'An article, forum post or review'],
            top3: ['Negative content in the top 3 results'],
            unknown: ["I haven't checked yet"] } },
        crisis: { title: 'Is negative content about you spreading right now?', short: 'Active negative content',
          o: { none: ['No'], old: ["There was, but it's more than a year old"], recent: ['Yes, from the last few months'] } },
        rating: { title: 'What is your average star rating on Google (or your main review platform)?', short: 'Star rating',
          o: { high: ['4.5 – 5.0'], good: ['4.0 – 4.4'], mid: ['3.5 – 3.9'], low: ['Below 3.5'], none: ["No reviews yet / I don't know"] } },
        count: { title: 'How many reviews do you have there?', short: 'Number of reviews',
          o: { many: ['50 or more'], some: ['10 – 49'], few: ['Fewer than 10'] } },
        reply: { title: 'How often do you reply to reviews?', short: 'Replies to reviews',
          o: { always: ['Always, usually within 2 days'], sometimes: ['Sometimes'], never: ['Rarely or never'] } },
        presence: { title: 'Do you control and maintain your own online profiles?', hint: 'Website, Google Business Profile, LinkedIn, social media', short: 'Own profiles',
          o: { full: ['Yes, claimed and up to date'], partial: ['Some of them'], none: ["No, or they're outdated"] } },
      },
      result: {
        label: 'Your reputation score',
        priorities: 'What to do first',
        service: 'Service',
        disclaimer: 'This is a quick self-assessment, not a full audit.',
        ctaTitle: 'Want a professional to look at it?',
        ctaText: 'We review your situation confidentially and tell you what can be removed, pushed down or improved, free of charge.',
        cta: 'Get a free, confidential consultation',
        ctaNote: 'Opens your email app with your results filled in.',
        copy: 'Copy results',
        copied: 'Copied',
        restart: 'Start over',
        openCalc: 'Open the rating calculator',
      },
      bands: {
        good: ['Strong', 'Your online reputation is in good shape. The goal now is to keep it that way and react fast if something appears.'],
        warning: ['Vulnerable', 'Mostly fine, but there are gaps that a single negative event could exploit.'],
        serious: ['At risk', 'Visible problems are likely costing you clients or opportunities right now.'],
        critical: ['Critical', 'Your online reputation needs urgent attention. The sooner you act, the easier it is to fix.'],
      },
      services: {
        remove: 'Remove or suppress harmful content',
        search: 'Improve search engine results',
        reviews: 'Manage and improve online reviews',
        presence: 'Optimize online presence',
        brand: 'Build and protect your brand',
      },
      recs: {
        serp_top3: ['Push the negative results out of the top 3', 'Most searchers never scroll past the first few results. We build and rank strong, positive pages so the harmful ones drop out of sight, and request removal wherever there are legal grounds.'],
        serp_negative: ['Push the negative result off page 1', 'A single negative result on page 1 shapes first impressions. Positive, well-optimised content can push it to page 2, where very few people look.'],
        serp_unknown: ['Check what clients see when they search for you', 'Search in a private window, on mobile too, and look at the Images and News tabs as well. We can run a full, confidential search audit for you.'],
        crisis_recent: ['Act on the recent negative content now', 'The first weeks decide how far it spreads and how high it ranks. A calm response strategy, removal requests and close monitoring make the biggest difference early on.'],
        crisis_old: ['Have old negative content removed or delisted', 'Outdated or inaccurate content can often be taken down by the publisher or, where personal data is involved, delisted from search results under the EU GDPR “right to be forgotten”.'],
        rating_low: ['Rebuild your star rating', 'Below 3.5 stars many people rule you out before reading a single review. See exactly how many new reviews it takes to recover.'],
        rating_mid: ['Lift your rating above 4.0', 'Between 3.5 and 3.9 stars you lose out to competitors rated 4 or higher. A steady flow of reviews from happy clients moves the average faster than you might think.'],
        rating_good: ['Aim for 4.5 or higher', "You're close. A structured review-request routine can get you into the range most people trust."],
        rating_none: ['Start collecting reviews', 'No reviews looks like no track record. Ask satisfied clients right after a successful job, with a direct link that makes it a 30-second task.'],
        count_few: ['Make your rating harder to knock over', 'With fewer than 10 reviews, a single 1★ review moves your average a lot. More reviews make your rating stable.'],
        count_some: ['Keep new reviews coming in', 'Recent reviews matter: people and platforms both look at how fresh they are.'],
        reply_never: ['Reply to reviews, especially the negative ones', 'A calm, professional reply shows future clients how you handle problems, and often matters more than the complaint itself.'],
        reply_some: ['Reply to every review within 2 days', 'Consistency builds trust. A simple routine and a few templates keep it to minutes a week.'],
        presence_none: ['Claim your profiles', 'Content you control is your best defence: it fills the first page with accurate information and leaves less room for anything harmful.'],
        presence_partial: ['Complete and update your profiles', 'Fill in every profile you own with up-to-date details and photos, and link them to each other.'],
        monitor: ['Set up reputation monitoring', 'Get alerted when something new appears about you, so you can react before it spreads.'],
      },
      mail: {
        checkSubject: (s, b) => `Reputation check: ${s}/100 (${b})`,
        calcSubject: (R, T) => `Rating calculator: ${R} → ${T}`,
        hello: 'Hello,',
        checkIntro: 'I completed the reputation check on your website.',
        resultLine: (s, b) => `Result: ${s}/100 – ${b}`,
        answers: 'My answers:',
        steps: 'Suggested first steps:',
        calcIntro: 'I used the rating calculator on your website.',
        ask: "I'd like a free, confidential consultation.",
        fields: ['Name:', 'Phone:', 'Best time to reach me:'],
      },
      calc: {
        title: 'How many reviews do you need?',
        lead: 'See how many new reviews it takes to reach your target rating, and how long it will take.',
        fields: {
          R: ['Current rating', '★'],
          N: ['Number of reviews', ''],
          T: ['Target rating', '★'],
          r: ['Average of new reviews', '★'],
          M: ['New reviews per month', ''],
        },
        errors: {
          rating: 'Enter a number between 1 and 5.',
          count: 'Enter a whole number, 0 or more.',
          perMonth: 'Enter 0 or more.',
        },
        neededLabel: (n) => (n === 1 ? 'new review needed' : 'new reviews needed'),
        neededSub: (r, R, T, N) => (N > 0 ? `at a ${r}★ average · now ${R} → target ${T}` : `at a ${r}★ average · target ${T}`),
        timeLabel: 'Time to target',
        months: (m) => (m === 1 ? '1 month' : `${m} months`),
        years: (y) => `≈ ${y} years`,
        timeSub: (M) => `at ${M} new review${String(M) === '1' ? '' : 's'} a month`,
        timeEmpty: 'Add the number of new reviews per month',
        offsetLabel: 'Offsetting one 1★ review',
        reviews: (k) => (k === 1 ? '1 review' : `${k} reviews`),
        offsetSub: (r, T) => `at ${r}★ each, once you're at ${T}`,
        offsetNowSub: (r, R) => `at ${r}★ each, at your current ${R}`,
        reachedTitle: "You're already at your target.",
        marginLabel: (m) => (m === 1 ? 'consecutive 1★ review would pull you below' : 'consecutive 1★ reviews would pull you below'),
        marginSub: (T) => `your target of ${T}`,
        impossible: (T) => `To reach ${T}, new reviews need to average more than ${T}★. Raise the average of new reviews or lower the target.`,
        perfect: 'A perfect 5.0 needs every single review to be 5★, so it can no longer be reached once there is a lower one. Try a target such as 4.8.',
        chartTitle: 'Projected average, month by month',
        target: (T) => `Target ${T}`,
        now: 'Now',
        month: (m) => `Month ${m}`,
        tooltipSub: (m, n) => `${m} · ${n} reviews`,
        beyond: (m) => `Target reached in month ${m}, beyond the chart.`,
        chartAria: (from, to, months, T) => `Projected average rating rises from ${from} to ${to} over ${months} months. Target ${T}. Use the arrow keys to read each month.`,
        table: 'Show as a table',
        cols: ['Month', 'Total reviews', 'Average'],
        hint: 'Review platforms show a rounded average, so aim slightly above your target.',
        ctaTitle: 'Want to get there faster?',
        ctaText: 'We set up a review system that brings in genuine reviews from your satisfied clients, and handle the negative ones.',
        cta: 'Get a free consultation',
        mailLines: (c, f) => {
          const lines = [];
          if (c.N > 0) lines.push(`Current rating: ${f(c.R, 1)} (${c.N} reviews)`);
          else lines.push('Current rating: no reviews yet');
          lines.push(`Target: ${f(c.T, 1)}`);
          if (c.status === 'ok') {
            lines.push(`Needed: ${c.needed} new reviews at a ${f(c.r, 1)}★ average`);
            if (c.months != null) lines.push(`Estimated time: ${c.months} month(s) at ${c.M} reviews a month`);
          } else if (c.status === 'reached') {
            lines.push('Already at the target – I want to protect it.');
          }
          return lines;
        },
      },
    },

    hu: {
      locale: 'hu-HU',
      brand: 'Hírnév-eszköztár',
      tabs: { check: 'Hírnév-gyorsteszt', calc: 'Értékelés-kalkulátor' },
      langLabel: 'Nyelv',
      intro: {
        title: 'Ingyenes hírnév-ellenőrzés',
        lead: 'Nézze meg, milyennek látja egy leendő ügyfél az online hírnevét, és mit érdemes először rendbe tenni.',
        points: ['100 pontos értékelés', 'A 3 legfontosabb teendő', 'Ingyenes és névtelen'],
        meta: 'Kb. 2 perc. Semmi nem kerül elküldésre, csak ha Ön úgy dönt.',
        start: 'Ellenőrzés indítása',
      },
      progress: (n, total) => `${n}. kérdés / ${total}`,
      back: 'Vissza',
      q: {
        who: { title: 'Kinek szól az ellenőrzés?', short: 'Típus',
          o: { business: ['Cégnek vagy márkának'],
            professional: ['Szakembernek vagy közszereplőnek', 'Orvos, ügyvéd, cégvezető, influenszer…'],
            private: ['Magamnak, magánszemélyként'] } },
        serp: { title: 'Keressen rá a nevére (vagy a cége nevére) a Google-ben egy inkognitó ablakban. Mi látható az első oldalon?',
          short: 'Google első oldal',
          o: { positive: ['Csak saját vagy pozitív tartalmak'],
            mixed: ['Többnyire pozitív, néhány semleges vagy nem kapcsolódó találat'],
            negative: ['Legalább egy negatív találat', 'Cikk, fórumbejegyzés vagy értékelés'],
            top3: ['Negatív tartalom az első 3 találat között'],
            unknown: ['Még nem néztem meg'] } },
        crisis: { title: 'Terjed most Önről (vagy a cégéről) negatív tartalom?', short: 'Aktív negatív tartalom',
          o: { none: ['Nem'], old: ['Volt, de egy évnél régebbi'], recent: ['Igen, az elmúlt néhány hónapból'] } },
        rating: { title: 'Mennyi az átlagos csillagos értékelése a Google-ön (vagy a fő értékelési oldalon)?', short: 'Csillagos értékelés',
          o: { high: ['4,5 – 5,0'], good: ['4,0 – 4,4'], mid: ['3,5 – 3,9'], low: ['3,5 alatt'], none: ['Még nincs értékelés / nem tudom'] } },
        count: { title: 'Hány értékelése van ott?', short: 'Értékelések száma',
          o: { many: ['50 vagy több'], some: ['10 – 49'], few: ['Kevesebb mint 10'] } },
        reply: { title: 'Milyen gyakran válaszol az értékelésekre?', short: 'Válasz az értékelésekre',
          o: { always: ['Mindig, általában 2 napon belül'], sometimes: ['Néha'], never: ['Ritkán vagy soha'] } },
        presence: { title: 'Ön kezeli és frissíti a saját online profiljait?', hint: 'Weboldal, Google Cégprofil, LinkedIn, közösségi média', short: 'Saját profilok',
          o: { full: ['Igen, mind be van állítva és naprakész'], partial: ['Részben'], none: ['Nem, vagy elavultak'] } },
      },
      result: {
        label: 'Az Ön hírnév-pontszáma',
        priorities: 'Mit tegyen először',
        service: 'Szolgáltatás',
        disclaimer: 'Ez egy gyors önértékelés, nem teljes körű audit.',
        ctaTitle: 'Szeretné, ha szakember is átnézné?',
        ctaText: 'Bizalmasan átnézzük a helyzetét, és megmondjuk, mi távolítható el, mi szorítható háttérbe és mi javítható – díjmentesen.',
        cta: 'Ingyenes, bizalmas konzultációt kérek',
        ctaNote: 'Megnyitja a levelezőprogramját, kitöltve az eredményeivel.',
        copy: 'Eredmény másolása',
        copied: 'Másolva',
        restart: 'Újrakezdés',
        openCalc: 'Értékelés-kalkulátor megnyitása',
      },
      bands: {
        good: ['Erős', 'Az online hírneve jó állapotban van. A cél most ennek megtartása, és a gyors reagálás, ha valami megjelenik.'],
        warning: ['Sebezhető', 'Többnyire rendben van, de vannak rések, amelyeket egyetlen negatív esemény is kihasználhat.'],
        serious: ['Veszélyben', 'A látható problémák valószínűleg már most ügyfeleket vagy lehetőségeket vesznek el Öntől.'],
        critical: ['Kritikus', 'Az online hírneve sürgős beavatkozást igényel. Minél hamarabb lép, annál könnyebb a helyreállítás.'],
      },
      services: {
        remove: 'Káros tartalmak eltávolítása vagy háttérbe szorítása',
        search: 'Keresési találatok javítása',
        reviews: 'Online értékelések kezelése és javítása',
        presence: 'Online jelenlét optimalizálása',
        brand: 'Márkaépítés és -védelem',
      },
      recs: {
        serp_top3: ['Szorítsa ki a negatív találatokat az első 3 helyről', 'A legtöbb kereső nem görget az első néhány találat alá. Erős, pozitív oldalakat építünk és rangsorolunk, hogy a káros tartalmak kikerüljenek a látótérből, és ahol jogi alap van, kérjük az eltávolításukat.'],
        serp_negative: ['Szorítsa le a negatív találatot az első oldalról', 'Egyetlen negatív találat is meghatározza az első benyomást. Pozitív, jól optimalizált tartalommal a második oldalra szorítható, ahová már nagyon kevesen jutnak el.'],
        serp_unknown: ['Nézze meg, mit lát az ügyfél, amikor Önre keres', 'Keressen inkognitó ablakban, mobilon is, és nézze meg a Képek és a Hírek fület is. Teljes, bizalmas keresési auditot is készítünk Önnek.'],
        crisis_recent: ['Lépjen most a friss negatív tartalom ügyében', 'Az első hetek döntik el, mennyire terjed és milyen előkelő helyen jelenik meg. Ilyenkor a higgadt válaszstratégia, az eltávolítási kérelmek és a szoros figyelés számít a legtöbbet.'],
        crisis_old: ['Kérje a régi negatív tartalom eltávolítását', 'Az elavult vagy pontatlan tartalmat gyakran a közzétevő is eltávolítja, személyes adatok esetén pedig az uniós GDPR szerinti „elfeledtetéshez való jog” alapján a keresési találatok közül is töröltethető.'],
        rating_low: ['Építse újra a csillagos értékelését', '3,5 csillag alatt sokan már egyetlen értékelés elolvasása előtt kizárják. Nézze meg pontosan, hány új értékelés kell a helyreállításhoz.'],
        rating_mid: ['Emelje 4,0 fölé az értékelését', '3,5 és 3,9 csillag között a legalább 4-es értékelésű versenytársak előnybe kerülnek. Az elégedett ügyfelektől érkező folyamatos értékelések gyorsabban javítják az átlagot, mint gondolná.'],
        rating_good: ['Célozza meg a 4,5 fölötti értékelést', 'Közel van. Egy rendszeres értékeléskérési folyamattal elérheti azt a sávot, amelyben a legtöbben megbíznak.'],
        rating_none: ['Kezdjen értékeléseket gyűjteni', 'Értékelések nélkül úgy tűnik, mintha nem lenne múltja. Kérje meg az elégedett ügyfeleket közvetlenül egy sikeres munka után, egy linkkel, hogy fél perc legyen az egész.'],
        count_few: ['Tegye stabilabbá az értékelését', '10 értékelés alatt egyetlen 1 csillagos értékelés is sokat ront az átlagon. Több értékeléssel az átlag stabilabb.'],
        count_some: ['Gondoskodjon a folyamatos új értékelésekről', 'A friss értékelések számítanak: az emberek és a platformok is figyelik, mennyire újak.'],
        reply_never: ['Válaszoljon az értékelésekre, főleg a negatívakra', 'Egy higgadt, szakszerű válasz megmutatja a leendő ügyfeleknek, hogyan kezeli a problémákat, és gyakran többet számít, mint maga a panasz.'],
        reply_some: ['Válaszoljon minden értékelésre 2 napon belül', 'A következetesség bizalmat épít. Egy egyszerű rutinnal és néhány sablonnal ez hetente csak pár perc.'],
        presence_none: ['Vegye kézbe a profiljait', 'Az Ön által kezelt tartalom a legjobb védekezés: pontos információval tölti meg az első oldalt, és kevesebb helyet hagy a káros tartalmaknak.'],
        presence_partial: ['Egészítse ki és frissítse a profiljait', 'Töltse ki minden profilját naprakész adatokkal és fotókkal, és linkelje össze őket.'],
        monitor: ['Állítson be hírnév-figyelést', 'Kapjon értesítést, ha valami új jelenik meg Önről, hogy még a terjedése előtt reagálhasson.'],
      },
      mail: {
        checkSubject: (s, b) => `Hírnév-ellenőrzés: ${s}/100 (${b})`,
        calcSubject: (R, T) => `Értékelés-kalkulátor: ${R} → ${T}`,
        hello: 'Jó napot!',
        checkIntro: 'Kitöltöttem a hírnév-ellenőrzést a weboldalukon.',
        resultLine: (s, b) => `Eredmény: ${s}/100 – ${b}`,
        answers: 'Válaszaim:',
        steps: 'Javasolt első lépések:',
        calcIntro: 'Kipróbáltam az értékelés-kalkulátort a weboldalukon.',
        ask: 'Szeretnék egy ingyenes, bizalmas konzultációt.',
        fields: ['Név:', 'Telefon:', 'Mikor kereshetnek:'],
      },
      calc: {
        title: 'Hány értékelésre van szüksége?',
        lead: 'Számolja ki, hány új értékelés kell a kívánt átlag eléréséhez, és ez mennyi ideig tart.',
        fields: {
          R: ['Jelenlegi átlag', '★'],
          N: ['Értékelések száma', 'db'],
          T: ['Cél átlag', '★'],
          r: ['Új értékelések átlaga', '★'],
          M: ['Új értékelés havonta', 'db'],
        },
        errors: {
          rating: 'Adjon meg egy 1 és 5 közötti számot.',
          count: 'Adjon meg egy egész számot (0 vagy több).',
          perMonth: 'Adjon meg 0-t vagy nagyobb számot.',
        },
        neededLabel: () => 'új értékelés szükséges',
        neededSub: (r, R, T, N) => (N > 0 ? `${r}★ átlaggal · jelenleg ${R} → cél ${T}` : `${r}★ átlaggal · cél ${T}`),
        timeLabel: 'Idő a cél eléréséig',
        months: (m) => `${m} hónap`,
        years: (y) => `≈ ${y} év`,
        timeSub: (M) => `havi ${M} új értékeléssel`,
        timeEmpty: 'Adja meg a havi új értékelések számát',
        offsetLabel: 'Egy 1★ értékelés ellensúlyozása',
        reviews: (k) => `${k} értékelés`,
        offsetSub: (r, T) => `${r}★ átlaggal, ${T} szinten`,
        offsetNowSub: (r, R) => `${r}★ átlaggal, a jelenlegi ${R} szinten`,
        reachedTitle: 'Ön már elérte a célt.',
        marginLabel: () => 'egymást követő 1★ értékelés vinné le',
        marginSub: (T) => `${huArticle(T)} ${T} cél alá`,
        impossible: (T) => `A célként megadott ${T} csillag eléréséhez az új értékelések átlagának ${T} csillag fölött kell lennie. Növelje az új értékelések átlagát, vagy csökkentse a célt.`,
        perfect: 'Tökéletes 5,0 csak akkor lehetséges, ha minden egyes értékelés 5 csillagos, így alacsonyabb értékelés után már nem érhető el. Próbáljon például 4,8-as célt.',
        chartTitle: 'Várható átlag hónapról hónapra',
        target: (T) => `Cél: ${T}`,
        now: 'Most',
        month: (m) => `${m}. hónap`,
        tooltipSub: (m, n) => `${m} · ${n} értékelés`,
        beyond: (m) => `Célba érés: ${m}. hónap (a diagramon túl).`,
        chartAria: (from, to, months, T) => `Várható átlag: jelenleg ${from}, ${months} hónap múlva ${to}. Cél: ${T}. A nyílbillentyűkkel hónaponként olvasható.`,
        table: 'Megjelenítés táblázatként',
        cols: ['Hónap', 'Összes értékelés', 'Átlag'],
        hint: 'Az értékelési oldalak kerekített átlagot mutatnak, ezért érdemes kicsit a cél fölé célozni.',
        ctaTitle: 'Gyorsabban szeretne célba érni?',
        ctaText: 'Olyan értékelési rendszert építünk, amely valódi értékeléseket hoz az elégedett ügyfeleitől, a negatívakat pedig kezeljük.',
        cta: 'Ingyenes konzultációt kérek',
        mailLines: (c, f) => {
          const lines = [];
          if (c.N > 0) lines.push(`Jelenlegi átlag: ${f(c.R, 1)} (${c.N} értékelés)`);
          else lines.push('Jelenlegi átlag: még nincs értékelés');
          lines.push(`Cél: ${f(c.T, 1)}`);
          if (c.status === 'ok') {
            lines.push(`Szükséges: ${c.needed} új értékelés ${f(c.r, 1)}★ átlaggal`);
            if (c.months != null) lines.push(`Becsült idő: ${c.months} hónap, havi ${c.M} értékeléssel`);
          } else if (c.status === 'reached') {
            lines.push('Már elértem a célt – szeretném megvédeni.');
          }
          return lines;
        },
      },
    },
  };

  /* ------------------------------------------------------------------ */
  /* Styles                                                              */
  /* ------------------------------------------------------------------ */

  const CSS = `
:host {
  display: block;
  font-family: inherit;
  line-height: 1.5;
  color: #191919;
  --accent: #0073e6;
  --accent-strong: #005bb8;
  --accent-wash: #e8f2fd;
  --ink: #191919;
  --ink-2: #666666;
  --line: #e7e7e7;
  --axis: #c2c2c2;
  --edge: rgba(11, 11, 11, 0.10);
  --surface: #ffffff;
  --series: #257de0;
}
:host([hidden]) { display: none; }
*, *::before, *::after { box-sizing: border-box; }
button { font: inherit; }
:focus-visible { outline: 3px solid rgba(0, 115, 230, 0.45); outline-offset: 2px; }

.card {
  background: var(--surface);
  border: 1px solid var(--edge);
  border-radius: 14px;
  box-shadow: 0 1px 2px rgba(0,0,0,0.04), 0 10px 30px rgba(0,0,0,0.06);
  overflow: hidden;
  text-align: left;
}
.top {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 12px 20px; background: #111; color: #fff;
}
.brand { font-weight: 700; font-size: 15px; letter-spacing: 0.2px; }
.brand span { color: #9c9c9c; font-weight: 400; margin-left: 6px; }
.lang { display: inline-flex; border: 1px solid rgba(255,255,255,0.28); border-radius: 999px; padding: 2px; }
.lang button {
  appearance: none; border: 0; background: none; cursor: pointer;
  color: #cfcfcf; font-size: 12px; font-weight: 700; letter-spacing: 0.5px;
  padding: 4px 10px; border-radius: 999px;
}
.lang button[aria-pressed="true"] { background: #fff; color: #111; }

.tabs { display: flex; gap: 4px; padding: 0 12px; border-bottom: 1px solid var(--line); overflow-x: auto; }
.tab {
  appearance: none; background: none; border: 0; cursor: pointer; white-space: nowrap;
  font-size: 15px; font-weight: 600; color: var(--ink-2);
  padding: 14px 10px 12px; border-bottom: 2px solid transparent; margin-bottom: -1px;
}
.tab:hover { color: var(--ink); }
.tab[aria-selected="true"] { color: var(--ink); border-bottom-color: var(--accent); }

.panel { padding: 24px 20px 26px; }
@media (min-width: 600px) { .panel { padding: 28px 32px 32px; } }
.panel[hidden] { display: none; }

h3 { font-size: 22px; line-height: 1.25; margin: 0 0 8px; }
h4 { font-size: 16px; margin: 0 0 4px; }
p { margin: 0; }
.muted { color: var(--ink-2); }
.small { font-size: 13px; }

.btn {
  appearance: none; cursor: pointer; text-decoration: none;
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  font-size: 15px; font-weight: 700; line-height: 1.2;
  padding: 12px 18px; border-radius: 10px; border: 1px solid transparent;
  transition: background-color .15s, border-color .15s;
}
.btn-primary { background: var(--accent); color: #fff; }
.btn-primary:hover { background: var(--accent-strong); }
.btn-ghost { background: #fff; color: var(--ink); border-color: #d0d0d0; }
.btn-ghost:hover { border-color: #8a8a8a; }
.link {
  appearance: none; background: none; border: 0; padding: 0; cursor: pointer;
  color: var(--accent); font-weight: 600; font-size: 14px;
}
.link:hover { text-decoration: underline; }

/* Intro */
.points { list-style: none; padding: 0; margin: 18px 0 20px; display: grid; gap: 8px; }
.points li { display: flex; align-items: center; gap: 10px; font-weight: 600; }
.points svg { flex: none; color: var(--accent); }
.intro-meta { margin-top: 14px; }

/* Question */
.q-meta { display: flex; justify-content: space-between; align-items: center; gap: 12px; font-size: 13px; color: var(--ink-2); }
.progress { height: 4px; background: var(--accent-wash); border-radius: 999px; overflow: hidden; margin: 8px 0 20px; }
.progress > i { display: block; height: 100%; background: var(--accent); border-radius: 999px; transition: width .25s ease; }
.q-title { font-size: 19px; line-height: 1.35; font-weight: 700; margin: 0; outline: none; }
.q-hint { margin-top: 4px; }
.options { display: grid; gap: 10px; margin-top: 18px; }
.opt {
  appearance: none; cursor: pointer; text-align: left; position: relative;
  font-size: 15px; color: var(--ink); background: #fff;
  border: 1px solid #d6d6d6; border-radius: 10px;
  padding: 13px 14px 13px 46px;
  transition: border-color .15s, background-color .15s;
}
.opt::before {
  content: ''; position: absolute; left: 15px; top: 50%;
  width: 18px; height: 18px; margin-top: -9px; border-radius: 50%;
  border: 2px solid #b5b5b5; background: #fff;
}
.opt:hover { border-color: var(--accent); background: #f6faff; }
.opt[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-wash); }
.opt[aria-pressed="true"]::before { border-color: var(--accent); background: var(--accent); box-shadow: inset 0 0 0 3px #fff; }
.opt small { display: block; color: var(--ink-2); font-size: 13px; margin-top: 2px; }

/* Result */
.result-head { display: grid; gap: 10px; }
.score { display: flex; align-items: baseline; gap: 6px; }
.score b { font-size: 56px; line-height: 1; font-weight: 700; letter-spacing: -1px; }
.score span { font-size: 18px; color: var(--ink-2); }
.score-row { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 16px; }
.status {
  display: inline-flex; align-items: center; gap: 6px;
  font-size: 14px; font-weight: 700; color: var(--ink);
  padding: 4px 12px 4px 8px; border-radius: 999px;
  background: #f3f3f3;
  background: color-mix(in srgb, var(--status) 14%, #fff);
}
.status svg { color: var(--status); flex: none; }
.meter { position: relative; height: 10px; border-radius: 999px; overflow: hidden; background: #ececec; background: color-mix(in srgb, var(--status) 22%, #fff); }
.meter > i { display: block; height: 100%; border-radius: 999px; background: var(--status); }
.meter > b { position: absolute; top: 0; bottom: 0; width: 2px; margin-left: -1px; background: var(--surface); }
.scale { position: relative; height: 16px; font-size: 12px; color: var(--ink-2); font-variant-numeric: tabular-nums; }
.scale span { position: absolute; top: 0; line-height: 16px; transform: translateX(-50%); }
.scale span:first-child { transform: none; }
.scale span:last-child { transform: translateX(-100%); }
.recs-title { margin: 26px 0 12px; font-size: 16px; }
.recs { list-style: none; padding: 0; margin: 0; display: grid; gap: 12px; }
.rec { display: grid; grid-template-columns: 28px 1fr; gap: 12px; padding: 14px; border: 1px solid var(--line); border-radius: 10px; }
.rec-n {
  width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center;
  background: var(--accent-wash); color: var(--accent-strong); font-weight: 700; font-size: 14px;
}
.rec p { font-size: 14px; color: #3a3a3a; }
.rec .tag { margin-top: 8px; font-size: 12px; color: var(--ink-2); display: flex; align-items: center; gap: 6px; }
.rec .tag::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); }
.rec .link { margin-top: 8px; }
.cta {
  margin-top: 22px; padding: 18px; border-radius: 12px;
  background: #f5f9ff; border: 1px solid #d5e6fb;
}
.cta p { margin-top: 4px; font-size: 14px; color: #3a3a3a; }
.cta-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: 14px; }
.cta-note { margin-top: 8px; }
.foot { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; margin-top: 16px; }

/* Calculator */
.fields { display: grid; grid-template-columns: 1fr 1fr; gap: 14px 16px; margin-top: 20px; }
@media (min-width: 640px) { .fields { grid-template-columns: repeat(3, 1fr); } }
.field { display: flex; flex-direction: column; }
.field label { flex: 1 0 auto; display: flex; align-items: flex-end; font-size: 13px; font-weight: 600; line-height: 1.35; color: var(--ink-2); margin-bottom: 6px; }
.input-wrap { position: relative; }
.input-wrap input {
  width: 100%; font: inherit; font-size: 17px; font-weight: 600; color: var(--ink);
  padding: 10px 36px 10px 12px; border: 1px solid #cfcfcf; border-radius: 10px; background: #fff;
  font-variant-numeric: tabular-nums; -moz-appearance: textfield;
}
.input-wrap input::-webkit-outer-spin-button,
.input-wrap input::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
.input-wrap input:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px rgba(0,115,230,0.18); }
.input-wrap input[aria-invalid="true"] { border-color: #dc3c3d; }
.input-wrap .unit { position: absolute; right: 12px; top: 50%; transform: translateY(-50%); color: var(--ink-2); font-size: 14px; pointer-events: none; }
.field .err { color: #b3261e; font-size: 12px; margin-top: 4px; }

.calc-out { margin-top: 26px; padding-top: 24px; border-top: 1px solid var(--line); }
.hero { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 12px; }
.hero b { font-size: 56px; line-height: 1; font-weight: 700; letter-spacing: -1px; }
.hero span { font-size: 18px; font-weight: 600; }
.hero-sub { margin-top: 6px; }
.notice { padding: 14px 16px; border-radius: 10px; background: #fff7e6; border: 1px solid #f6dca3; font-size: 14px; }
.tiles { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 20px; }
.tile { padding: 14px; border: 1px solid var(--line); border-radius: 10px; }
.tile .label { font-size: 13px; color: var(--ink-2); }
.tile .value { font-size: 24px; font-weight: 700; margin-top: 2px; line-height: 1.2; }
.tile .sub { font-size: 12px; color: var(--ink-2); margin-top: 2px; }
@media (max-width: 420px) { .tiles { grid-template-columns: 1fr; } }

.chart-block { margin-top: 24px; }
.chart-title { font-size: 14px; font-weight: 700; margin-bottom: 8px; }
.chart { position: relative; width: 100%; }
.chart svg { display: block; width: 100%; height: auto; overflow: visible; }
.chart svg:focus { outline: none; }
.chart svg:focus-visible { outline: 3px solid rgba(0, 115, 230, 0.45); outline-offset: 4px; border-radius: 4px; }
.chart text { font-family: inherit; }
.tip {
  position: absolute; pointer-events: none; z-index: 2;
  background: #fff; border: 1px solid var(--edge); border-radius: 8px;
  box-shadow: 0 4px 16px rgba(0,0,0,0.12);
  padding: 8px 10px; font-size: 12px; white-space: nowrap;
  opacity: 0; transition: opacity .1s;
}
.tip.on { opacity: 1; }
.tip b { display: flex; align-items: center; gap: 6px; font-size: 15px; color: var(--ink); }
.tip b::before { content: ''; width: 12px; height: 2px; border-radius: 1px; background: var(--series); }
.tip span { color: var(--ink-2); }
.beyond { margin-top: 6px; }
details { margin-top: 10px; }
summary { cursor: pointer; color: var(--accent); font-weight: 600; font-size: 14px; }
.table-wrap { max-height: 260px; overflow: auto; margin-top: 8px; border: 1px solid var(--line); border-radius: 8px; }
table { border-collapse: collapse; width: 100%; font-size: 13px; font-variant-numeric: tabular-nums; }
th, td { padding: 6px 12px; text-align: right; border-bottom: 1px solid var(--line); }
th:first-child, td:first-child { text-align: left; }
th { position: sticky; top: 0; background: #fafafa; color: var(--ink-2); font-weight: 600; }
tr:last-child td { border-bottom: 0; }
.hint { margin-top: 14px; }

@media (prefers-reduced-motion: reduce) {
  * { transition: none !important; }
}
`;

  /* ------------------------------------------------------------------ */
  /* Helpers                                                             */
  /* ------------------------------------------------------------------ */

  const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const ICONS = {
    check: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
    good: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="11"/><path d="m7 12.5 3.2 3.2L17 9" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    warning: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M10.3 3.2a2 2 0 0 1 3.4 0l8.6 15a2 2 0 0 1-1.7 3H3.4a2 2 0 0 1-1.7-3z"/><path d="M12 9v5M12 17.5v.01" stroke="#191919" stroke-width="2.2" stroke-linecap="round"/></svg>',
    serious: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="11"/><path d="M12 6.5v7M12 17v.01" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/></svg>',
    critical: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 1.5h8L22.5 8v8L16 22.5H8L1.5 16V8z"/><path d="m8.5 8.5 7 7M15.5 8.5l-7 7" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/></svg>',
    mail: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>',
  };

  function svgEl(tag, attrs, parent) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(el);
    return el;
  }

  function niceStep(span, maxTicks) {
    const steps = [0.05, 0.1, 0.2, 0.25, 0.5, 1];
    for (const s of steps) if (span / s <= maxTicks) return s;
    return 1;
  }

  /* ------------------------------------------------------------------ */
  /* The element                                                         */
  /* ------------------------------------------------------------------ */

  class IllesReputationWidget extends HTMLElement {
    static get observedAttributes() { return ['lang', 'email', 'tab']; }

    constructor() {
      super();
      this.root = this.attachShadow({ mode: 'open' });
      this.state = {
        tab: 'check',
        check: { step: 'intro', answers: {} },
        calc: { R: '3.8', N: '42', T: '4.5', r: '5', M: '8' },
      };
      this.uid = Math.random().toString(36).slice(2, 8);
      this.chartIndex = null;
      this.resizeObserver = null;
      this.rendered = false;
    }

    connectedCallback() {
      const tab = this.getAttribute('tab');
      if (tab === 'calc' || tab === 'check') this.state.tab = tab;
      this.render();
      if ('ResizeObserver' in window && !this.resizeObserver) {
        let lastW = 0;
        this.resizeObserver = new ResizeObserver((entries) => {
          const w = Math.round(entries[0].contentRect.width);
          if (w && w !== lastW) { lastW = w; this.drawChart(); }
        });
        this.resizeObserver.observe(this);
      }
    }

    disconnectedCallback() {
      if (this.resizeObserver) { this.resizeObserver.disconnect(); this.resizeObserver = null; }
    }

    attributeChangedCallback(name) {
      if (!this.rendered) return;
      if (name === 'tab') {
        const tab = this.getAttribute('tab');
        if (tab === 'calc' || tab === 'check') this.state.tab = tab;
      }
      this.render();
    }

    get uiLang() {
      const own = (this.getAttribute('lang') || '').toLowerCase().slice(0, 2);
      if (LANGS.includes(own)) return own;
      const doc = (document.documentElement.lang || '').toLowerCase().slice(0, 2);
      return LANGS.includes(doc) ? doc : 'en';
    }

    get t() { return I18N[this.uiLang]; }

    get email() {
      const e = (this.getAttribute('email') || '').trim();
      return EMAIL_RE.test(e) ? e : DEFAULT_EMAIL;
    }

    fmt(n, digits) {
      return new Intl.NumberFormat(this.t.locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
    }

    mailto(subject, body) {
      return `mailto:${this.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    }

    /* ------------------------------ shell ------------------------------ */

    render() {
      const t = this.t;
      const id = this.uid;
      const tab = this.state.tab;
      this.root.innerHTML = `
        <style>${CSS}</style>
        <div class="card" lang="${this.uiLang}">
          <div class="top">
            <div class="brand">Ille’s<span>${esc(t.brand)}</span></div>
            <div class="lang" role="group" aria-label="${esc(t.langLabel)}">
              ${LANGS.map((l) => `<button type="button" data-lang="${l}" aria-pressed="${l === this.uiLang}">${l.toUpperCase()}</button>`).join('')}
            </div>
          </div>
          <div class="tabs" role="tablist">
            ${['check', 'calc'].map((k) => `
              <button type="button" class="tab" role="tab" id="tab-${k}-${id}" data-tab="${k}"
                aria-selected="${tab === k}" aria-controls="panel-${k}-${id}" tabindex="${tab === k ? 0 : -1}">${esc(t.tabs[k])}</button>`).join('')}
          </div>
          <div class="panel" role="tabpanel" id="panel-check-${id}" aria-labelledby="tab-check-${id}" ${tab === 'check' ? '' : 'hidden'}></div>
          <div class="panel" role="tabpanel" id="panel-calc-${id}" aria-labelledby="tab-calc-${id}" ${tab === 'calc' ? '' : 'hidden'}></div>
        </div>`;

      this.root.querySelectorAll('.lang button').forEach((b) => {
        b.addEventListener('click', () => {
          const l = b.dataset.lang;
          if (l === this.uiLang) return;
          this.setAttribute('lang', l);
          const again = this.root.querySelector(`.lang button[data-lang="${l}"]`);
          if (again) again.focus();
        });
      });
      const tabs = [...this.root.querySelectorAll('.tab')];
      tabs.forEach((b, i) => {
        b.addEventListener('click', () => this.switchTab(b.dataset.tab));
        b.addEventListener('keydown', (e) => {
          let j = null;
          if (e.key === 'ArrowRight') j = (i + 1) % tabs.length;
          if (e.key === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length;
          if (e.key === 'Home') j = 0;
          if (e.key === 'End') j = tabs.length - 1;
          if (j != null) { e.preventDefault(); this.switchTab(tabs[j].dataset.tab, true); }
        });
      });

      this.renderCheck();
      this.renderCalc();
      this.rendered = true;
    }

    switchTab(tab, focusTab) {
      this.state.tab = tab;
      const id = this.uid;
      this.root.querySelectorAll('.tab').forEach((b) => {
        const on = b.dataset.tab === tab;
        b.setAttribute('aria-selected', String(on));
        b.tabIndex = on ? 0 : -1;
        if (on && focusTab) b.focus();
      });
      this.root.getElementById(`panel-check-${id}`).hidden = tab !== 'check';
      this.root.getElementById(`panel-calc-${id}`).hidden = tab !== 'calc';
      if (tab === 'calc') this.drawChart();
    }

    /* -------------------------- reputation check ------------------------ */

    renderCheck(focusTitle) {
      const panel = this.root.getElementById(`panel-check-${this.uid}`);
      const { step } = this.state.check;
      if (step === 'intro') panel.innerHTML = this.introHTML();
      else if (step === 'result') panel.innerHTML = this.resultHTML();
      else panel.innerHTML = this.questionHTML(step);
      this.bindCheck(panel);
      if (focusTitle) {
        const target = panel.querySelector('[data-focus]');
        if (target) target.focus({ preventScroll: true });
        const card = this.root.querySelector('.card');
        const rect = card.getBoundingClientRect();
        if (rect.top < 0) card.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }
    }

    introHTML() {
      const t = this.t.intro;
      return `
        <h3 tabindex="-1" data-focus>${esc(t.title)}</h3>
        <p class="muted">${esc(t.lead)}</p>
        <ul class="points">${t.points.map((p) => `<li>${ICONS.check}${esc(p)}</li>`).join('')}</ul>
        <button type="button" class="btn btn-primary" data-act="start">${esc(t.start)}</button>
        <p class="muted small intro-meta">${esc(t.meta)}</p>`;
    }

    questionHTML(index) {
      const t = this.t;
      const { answers } = this.state.check;
      const list = activeQuestions(answers);
      const q = list[index];
      const qt = t.q[q.id];
      const total = list.length;
      const pct = Math.round((index / total) * 100);
      return `
        <div class="q-meta">
          <span>${esc(t.progress(index + 1, total))}</span>
          <button type="button" class="link" data-act="back">← ${esc(t.back)}</button>
        </div>
        <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${index}" aria-label="${esc(t.progress(index + 1, total))}"><i style="width:${pct}%"></i></div>
        <h3 class="q-title" id="q-${this.uid}" tabindex="-1" data-focus>${esc(qt.title)}</h3>
        ${qt.hint ? `<p class="muted small q-hint">${esc(qt.hint)}</p>` : ''}
        <div class="options" role="group" aria-labelledby="q-${this.uid}">
          ${q.options.map((o) => {
            const [label, sub] = qt.o[o];
            return `<button type="button" class="opt" data-q="${q.id}" data-o="${o}" aria-pressed="${answers[q.id] === o}">${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ''}</button>`;
          }).join('')}
        </div>`;
    }

    resultHTML() {
      const t = this.t;
      const a = this.state.check.answers;
      const score = scoreOf(a);
      const band = bandOf(score);
      const [bandName, bandText] = t.bands[band.id];
      const recs = recommendationsFor(a);
      const mail = this.mailto(t.mail.checkSubject(score, bandName), this.checkSummary());
      return `
        <div class="result-head" style="--status:${band.color}" aria-live="polite">
          <p class="muted small" tabindex="-1" data-focus>${esc(t.result.label)}</p>
          <div class="score-row">
            <div class="score"><b>${score}</b><span>/ 100</span></div>
            <span class="status">${ICONS[band.id]}${esc(bandName)}</span>
          </div>
          <div class="meter" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${score}" aria-label="${esc(t.result.label)}: ${score} / 100, ${esc(bandName)}"><i style="width:${Math.max(score, 2)}%"></i>${[40, 60, 80].map((v) => `<b style="left:${v}%"></b>`).join('')}</div>
          <div class="scale" aria-hidden="true">${[0, 40, 60, 80, 100].map((v) => `<span style="left:${v}%">${v}</span>`).join('')}</div>
          <p>${esc(bandText)}</p>
        </div>
        <h4 class="recs-title">${esc(t.result.priorities)}</h4>
        <ol class="recs">
          ${recs.map((r, i) => {
            const [title, body] = t.recs[r.key];
            return `<li class="rec">
              <span class="rec-n" aria-hidden="true">${i + 1}</span>
              <div>
                <h4>${esc(title)}</h4>
                <p>${esc(body)}</p>
                ${r.action === 'calc' ? `<button type="button" class="link" data-act="calc">${esc(t.result.openCalc)} →</button>` : ''}
                <div class="tag">${esc(t.result.service)}: ${esc(t.services[REC_SERVICE[r.key]])}</div>
              </div>
            </li>`;
          }).join('')}
        </ol>
        <div class="cta">
          <h4>${esc(t.result.ctaTitle)}</h4>
          <p>${esc(t.result.ctaText)}</p>
          <div class="cta-actions">
            <a class="btn btn-primary" href="${esc(mail)}">${ICONS.mail}${esc(t.result.cta)}</a>
            <button type="button" class="btn btn-ghost" data-act="copy">${esc(t.result.copy)}</button>
          </div>
          <p class="muted small cta-note">${esc(t.result.ctaNote)}</p>
        </div>
        <div class="foot">
          <p class="muted small">${esc(t.result.disclaimer)}</p>
          <button type="button" class="link" data-act="restart">↺ ${esc(t.result.restart)}</button>
        </div>`;
    }

    checkSummary() {
      const t = this.t;
      const a = this.state.check.answers;
      const score = scoreOf(a);
      const bandName = t.bands[bandOf(score).id][0];
      const lines = [t.mail.hello, '', t.mail.checkIntro, '', t.mail.resultLine(score, bandName), '', t.mail.answers];
      for (const q of activeQuestions(a)) {
        const qt = t.q[q.id];
        lines.push(`- ${qt.short}: ${qt.o[a[q.id]][0]}`);
      }
      lines.push('', t.mail.steps);
      recommendationsFor(a).forEach((r, i) => lines.push(`${i + 1}. ${t.recs[r.key][0]}`));
      lines.push('', t.mail.ask, '', ...t.mail.fields);
      return lines.join('\n');
    }

    bindCheck(panel) {
      panel.querySelectorAll('[data-act]').forEach((el) => {
        el.addEventListener('click', () => this.onCheckAction(el.dataset.act, el));
      });
      panel.querySelectorAll('.opt').forEach((el) => {
        el.addEventListener('click', () => this.answer(el.dataset.q, el.dataset.o, el));
      });
    }

    answer(qid, option, el) {
      const st = this.state.check;
      if (this.pending) return;
      st.answers[qid] = option;
      el.parentElement.querySelectorAll('.opt').forEach((b) => b.setAttribute('aria-pressed', String(b === el)));
      const list = activeQuestions(st.answers);
      const index = list.findIndex((q) => q.id === qid);
      const next = index + 1 < list.length ? index + 1 : 'result';
      const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      this.pending = true;
      setTimeout(() => {
        this.pending = false;
        st.step = next;
        this.renderCheck(true);
      }, reduce ? 0 : 180);
    }

    onCheckAction(act, el) {
      const st = this.state.check;
      if (act === 'start') { st.step = 0; this.renderCheck(true); }
      if (act === 'back') { st.step = st.step === 0 ? 'intro' : st.step - 1; this.renderCheck(true); }
      if (act === 'restart') { st.step = 'intro'; st.answers = {}; this.renderCheck(true); }
      if (act === 'calc') {
        const a = st.answers;
        if (RATING_PREFILL[a.rating]) this.state.calc.R = String(RATING_PREFILL[a.rating]);
        if (COUNT_PREFILL[a.count]) this.state.calc.N = String(COUNT_PREFILL[a.count]);
        const T = parseNum(this.state.calc.T);
        const R = parseNum(this.state.calc.R);
        if (R >= T) this.state.calc.T = R < 4.5 ? '4.5' : '4.8';
        this.renderCalc();
        this.switchTab('calc', true);
      }
      if (act === 'copy') this.copy(this.checkSummary(), el);
    }

    async copy(text, button) {
      const t = this.t.result;
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch (_) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try { ok = document.execCommand('copy'); } catch (__) { ok = false; }
        ta.remove();
      }
      if (ok && button) {
        button.textContent = `✓ ${t.copied}`;
        setTimeout(() => { button.textContent = t.copy; }, 1800);
      }
    }

    /* ------------------------- rating calculator ----------------------- */

    renderCalc() {
      const t = this.t.calc;
      const panel = this.root.getElementById(`panel-calc-${this.uid}`);
      const c = this.state.calc;
      const attrs = {
        R: 'min="1" max="5" step="0.1" inputmode="decimal"',
        N: 'min="0" step="1" inputmode="numeric"',
        T: 'min="1" max="5" step="0.1" inputmode="decimal"',
        r: 'min="1" max="5" step="0.1" inputmode="decimal"',
        M: 'min="0" step="1" inputmode="decimal"',
      };
      panel.innerHTML = `
        <h3>${esc(t.title)}</h3>
        <p class="muted">${esc(t.lead)}</p>
        <div class="fields">
          ${['R', 'N', 'T', 'r', 'M'].map((k) => {
            const [label, unit] = t.fields[k];
            const fid = `f-${k}-${this.uid}`;
            return `<div class="field">
              <label for="${fid}">${esc(label)}</label>
              <div class="input-wrap">
                <input id="${fid}" type="number" data-k="${k}" value="${esc(c[k])}" ${attrs[k]} aria-describedby="${fid}-err">
                ${unit ? `<span class="unit" aria-hidden="true">${esc(unit)}</span>` : ''}
              </div>
              <div class="err" id="${fid}-err" aria-live="polite"></div>
            </div>`;
          }).join('')}
        </div>
        <div class="calc-out" aria-live="polite"></div>`;
      panel.querySelectorAll('input').forEach((input) => {
        input.addEventListener('input', () => {
          this.state.calc[input.dataset.k] = input.value;
          this.updateCalc();
        });
      });
      this.updateCalc();
    }

    updateCalc() {
      const t = this.t.calc;
      const panel = this.root.getElementById(`panel-calc-${this.uid}`);
      const out = panel.querySelector('.calc-out');
      const res = computeCalc(this.state.calc);
      this.calcResult = res;
      this.chartIndex = null;

      ['R', 'N', 'T', 'r', 'M'].forEach((k) => {
        const input = panel.querySelector(`input[data-k="${k}"]`);
        const err = panel.querySelector(`#f-${k}-${this.uid}-err`);
        const e = res.errors && res.errors[k];
        input.setAttribute('aria-invalid', e ? 'true' : 'false');
        err.textContent = e ? t.errors[e] : '';
      });

      if (res.status === 'invalid') { out.innerHTML = ''; return; }

      const f1 = (v) => this.fmt(v, 1);
      const R = f1(res.R);
      const T = f1(res.T);
      const r = f1(res.r);
      let html = '';

      if (res.status === 'impossible' || res.status === 'perfect') {
        html = `<p class="notice">${esc(res.status === 'perfect' ? t.perfect : t.impossible(T))}</p>`;
      } else if (res.status === 'reached') {
        html = `
          <p class="muted small">${esc(t.reachedTitle)}</p>
          ${res.margin != null ? `
            <div class="hero"><b>${res.margin}</b><span>${esc(t.marginLabel(res.margin))}</span></div>
            <p class="muted hero-sub">${esc(t.marginSub(T))}</p>` : ''}
          ${res.offsetNow != null ? `
          <div class="tiles">
            <div class="tile">
              <div class="label">${esc(t.offsetLabel)}</div>
              <div class="value">${esc(t.reviews(res.offsetNow))}</div>
              <div class="sub">${esc(t.offsetNowSub(r, R))}</div>
            </div>
          </div>` : ''}`;
      } else {
        html = `
          <div class="hero"><b>${res.needed.toLocaleString(this.t.locale)}</b><span>${esc(t.neededLabel(res.needed))}</span></div>
          <p class="muted hero-sub">${esc(t.neededSub(r, R, T, res.N))}</p>
          <div class="tiles">
            <div class="tile">
              <div class="label">${esc(t.timeLabel)}</div>
              <div class="value">${res.months != null ? esc(this.duration(res.months)) : '—'}</div>
              <div class="sub">${res.months != null ? esc(t.timeSub(this.fmt(res.M, Number.isInteger(res.M) ? 0 : 1))) : esc(t.timeEmpty)}</div>
            </div>
            ${res.offset != null ? `
            <div class="tile">
              <div class="label">${esc(t.offsetLabel)}</div>
              <div class="value">${esc(t.reviews(res.offset))}</div>
              <div class="sub">${esc(t.offsetSub(r, T))}</div>
            </div>` : ''}
          </div>
          ${res.series && res.series.length > 1 ? `
          <div class="chart-block">
            <div class="chart-title">${esc(t.chartTitle)}</div>
            <div class="chart"><div class="tip" aria-hidden="true"></div></div>
            ${res.months > res.horizon ? `<p class="muted small beyond">${esc(t.beyond(res.months))}</p>` : ''}
            <details>
              <summary>${esc(t.table)}</summary>
              <div class="table-wrap"><table>
                <thead><tr>${t.cols.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>
                <tbody>${res.series.map((d) => `<tr><td>${esc(d.month === 0 ? t.now : t.month(d.month))}</td><td>${d.total.toLocaleString(this.t.locale)}</td><td>${this.fmt(d.avg, 2)}</td></tr>`).join('')}</tbody>
              </table></div>
            </details>
          </div>` : ''}
          <p class="muted small hint">${esc(t.hint)}</p>`;
      }

      const subject = this.t.mail.calcSubject(res.N > 0 ? R : '–', T);
      const body = [this.t.mail.hello, '', this.t.mail.calcIntro, '', ...t.mailLines(res, (v, d) => this.fmt(v, d)), '', this.t.mail.ask, '', ...this.t.mail.fields].join('\n');
      html += `
        <div class="cta">
          <h4>${esc(t.ctaTitle)}</h4>
          <p>${esc(t.ctaText)}</p>
          <div class="cta-actions">
            <a class="btn btn-primary" href="${esc(this.mailto(subject, body))}">${ICONS.mail}${esc(t.cta)}</a>
          </div>
        </div>`;
      out.innerHTML = html;
      this.drawChart();
    }

    duration(months) {
      const t = this.t.calc;
      if (months < 24) return t.months(months);
      const years = Math.round(months / 6) / 2;
      return t.years(this.fmt(years, Number.isInteger(years) ? 0 : 1));
    }

    /* ------------------------------ chart ------------------------------ */

    drawChart() {
      const res = this.calcResult;
      const panel = this.root.getElementById(`panel-calc-${this.uid}`);
      if (!res || res.status !== 'ok' || !res.series || res.series.length < 2 || !panel || panel.hidden) return;
      const wrap = panel.querySelector('.chart');
      if (!wrap) return;
      const W = Math.round(wrap.clientWidth);
      if (!W) return;

      const t = this.t.calc;
      const data = res.series;
      const T = res.T;
      const H = 220;
      const m = { l: 38, r: 52, t: 14, b: 28 };
      const pw = W - m.l - m.r;
      const ph = H - m.t - m.b;

      // y-domain: the data and the target, padded, inside 1–5.
      const vals = data.map((d) => d.avg);
      let lo = Math.min(...vals, T);
      let hi = Math.max(...vals, T);
      const pad = Math.max(0.05, (hi - lo) * 0.12);
      lo = Math.max(1, lo - pad);
      hi = Math.min(5, hi + pad);
      const step = niceStep(hi - lo, 5);
      lo = Math.max(1, Math.floor(EPS(lo / step)) * step);
      hi = Math.min(5, Math.ceil(EPS(hi / step)) * step);
      if (hi - lo < step) hi = Math.min(5, lo + step);

      const n = data.length;
      const x = (i) => m.l + (i / (n - 1)) * pw;
      const y = (v) => m.t + ((hi - v) / (hi - lo)) * ph;
      const digits = step < 0.1 ? 2 : 1;

      const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', tabindex: '0' });
      const last = data[n - 1];
      svg.setAttribute('aria-label', t.chartAria(this.fmt(data[0].avg, 2), this.fmt(last.avg, 2), last.month, this.fmt(T, 1)));

      // Gridlines + y ticks.
      const grid = svgEl('g', {}, svg);
      for (let v = lo; v <= hi + 1e-9; v = EPS(v + step)) {
        const yy = Math.round(y(v)) + 0.5;
        svgEl('line', { x1: m.l, x2: m.l + pw, y1: yy, y2: yy, stroke: v === lo ? '#c2c2c2' : '#e7e7e7', 'stroke-width': 1 }, grid);
        const label = svgEl('text', { x: m.l - 8, y: yy + 4, 'text-anchor': 'end', 'font-size': 11, fill: '#666666', style: 'font-variant-numeric: tabular-nums' }, grid);
        label.textContent = this.fmt(v, digits);
      }

      // x ticks: "Now" then month numbers, thinned to fit.
      const maxLabels = Math.max(3, Math.floor(pw / 48));
      const xSteps = [1, 2, 3, 4, 6, 12, 24];
      const span = last.month - data[0].month;
      const xStep = xSteps.find((s) => span / s + 1 <= maxLabels) || 24;
      const labeled = data.map((d, i) => i).filter((i) => i === 0 || data[i].month % xStep === 0);
      const prev = labeled[labeled.length - 1];
      if (prev !== n - 1) {
        if (x(n - 1) - x(prev) >= 28) labeled.push(n - 1);
        else if (prev !== 0) labeled[labeled.length - 1] = n - 1;
      }
      labeled.forEach((i) => {
        const d = data[i];
        const anchor = i === 0 && d.month === 0 ? 'start' : 'middle';
        const label = svgEl('text', { x: x(i), y: H - 8, 'text-anchor': anchor, 'font-size': 11, fill: '#666666' }, svg);
        label.textContent = d.month === 0 ? t.now : String(d.month);
      });

      // Area wash + line.
      const pts = data.map((d, i) => `${x(i).toFixed(1)},${y(d.avg).toFixed(1)}`);
      svgEl('path', { d: `M${pts.join('L')}L${x(n - 1).toFixed(1)},${y(lo).toFixed(1)}L${x(0).toFixed(1)},${y(lo).toFixed(1)}Z`, fill: '#257de0', 'fill-opacity': 0.1 }, svg);

      // Target reference line (over the area, under the data line).
      const ty = y(T);
      svgEl('line', { x1: m.l, x2: m.l + pw, y1: ty, y2: ty, stroke: '#666666', 'stroke-width': 1.5, 'stroke-dasharray': '6 4' }, svg);
      const tl = svgEl('text', { x: m.l + 6, y: ty - 6, 'font-size': 11, 'font-weight': 600, fill: '#666666', stroke: '#ffffff', 'stroke-width': 3, 'paint-order': 'stroke' }, svg);
      tl.textContent = t.target(this.fmt(T, 1));

      svgEl('path', { d: `M${pts.join('L')}`, fill: 'none', stroke: '#257de0', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);

      // End dot + end label (the one direct label).
      svgEl('circle', { cx: x(n - 1), cy: y(last.avg), r: 4, fill: '#257de0', stroke: '#ffffff', 'stroke-width': 2 }, svg);
      const el = svgEl('text', { x: x(n - 1) + 9, y: y(last.avg) + 4, 'font-size': 12, 'font-weight': 700, fill: '#191919' }, svg);
      el.textContent = this.fmt(last.avg, 2);

      // Crosshair layer.
      const cross = svgEl('g', { visibility: 'hidden', 'pointer-events': 'none' }, svg);
      const cl = svgEl('line', { y1: m.t, y2: m.t + ph, stroke: '#8a8a8a', 'stroke-width': 1 }, cross);
      const cd = svgEl('circle', { r: 5, fill: '#257de0', stroke: '#ffffff', 'stroke-width': 2 }, cross);
      const hit = svgEl('rect', { x: m.l - 12, y: 0, width: pw + 24, height: H, fill: 'transparent' }, svg);

      const tip = wrap.querySelector('.tip');
      wrap.querySelectorAll('svg').forEach((s) => s.remove());
      wrap.appendChild(svg);

      const show = (i) => {
        i = Math.max(0, Math.min(n - 1, i));
        this.chartIndex = i;
        const d = data[i];
        const cx = x(i);
        const cy = y(d.avg);
        cl.setAttribute('x1', cx); cl.setAttribute('x2', cx);
        cd.setAttribute('cx', cx); cd.setAttribute('cy', cy);
        cross.setAttribute('visibility', 'visible');
        tip.textContent = '';
        const b = document.createElement('b');
        b.textContent = `${this.fmt(d.avg, 2)}★`;
        const s = document.createElement('span');
        s.textContent = t.tooltipSub(d.month === 0 ? t.now : t.month(d.month), d.total.toLocaleString(this.t.locale));
        tip.append(b, s);
        tip.classList.add('on');
        const tw = tip.offsetWidth;
        let left = cx + 14;
        if (left + tw > W) left = cx - 14 - tw;
        tip.style.left = `${Math.max(0, left)}px`;
        tip.style.top = `${Math.max(0, Math.min(H - tip.offsetHeight, cy - tip.offsetHeight - 10))}px`;
      };
      const hide = () => {
        cross.setAttribute('visibility', 'hidden');
        tip.classList.remove('on');
      };
      const indexAt = (clientX) => {
        const rect = svg.getBoundingClientRect();
        const px = ((clientX - rect.left) / rect.width) * W;
        return Math.round(((px - m.l) / pw) * (n - 1));
      };
      hit.addEventListener('pointermove', (e) => show(indexAt(e.clientX)));
      hit.addEventListener('pointerdown', (e) => show(indexAt(e.clientX)));
      hit.addEventListener('pointerleave', hide);
      svg.addEventListener('focus', () => show(this.chartIndex == null ? n - 1 : this.chartIndex));
      svg.addEventListener('blur', hide);
      svg.addEventListener('keydown', (e) => {
        const cur = this.chartIndex == null ? n - 1 : this.chartIndex;
        let next = null;
        if (e.key === 'ArrowRight') next = cur + 1;
        if (e.key === 'ArrowLeft') next = cur - 1;
        if (e.key === 'Home') next = 0;
        if (e.key === 'End') next = n - 1;
        if (next != null) { e.preventDefault(); show(next); }
      });
    }
  }

  customElements.define(TAG, IllesReputationWidget);
})();
