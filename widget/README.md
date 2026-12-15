# Ille's hírnév-widget

Két eszköz egyetlen, bárhová beágyazható kártyában, magyarul és angolul.

1. **Hírnév-gyorsteszt** – 4–7 kérdés (kb. 2 perc). A látogató 0–100 pontos
   értékelést és a 3 legfontosabb teendőjét kapja, mindegyik mellett azzal a
   szolgáltatásunkkal, amely megoldja. A végén egy gombnyomással előre kitöltött
   e-mailt küldhet nekünk konzultációkéréssel (pontszám, válaszok, teendők), vagy
   kimásolhatja az eredményt.
2. **Értékelés-kalkulátor** – kiszámolja, hány új értékelés kell a cél átlaghoz,
   mennyi ideig tart, és hány jó értékelés kell egyetlen 1 csillagos
   ellensúlyozásához. Hónapról hónapra mutatja a várható átlagot. Ügyfélmegbeszélésen
   is jól használható: „3,8-ról 4,5-re 59 db 5★ értékelés kell, havi 8-cal ez 8 hónap.”

## Beágyazás

```html
<script src="widget/reputation-widget.js" defer></script>
<illes-reputation-widget lang="hu"></illes-reputation-widget>
```

Másik oldalon (pl. WordPress, Wix) a `src` legyen a fájl teljes webcíme. A widget
stílusa el van szigetelve (Shadow DOM), nem zavarja az oldal többi részét.

| Attribútum | Értékek | Alapértelmezés |
|---|---|---|
| `lang` | `hu`, `en` | az oldal nyelve, különben `en` |
| `email` | e-mail-cím | `reputationmanagementilles@gmail.com` |
| `tab` | `check` (gyorsteszt), `calc` (kalkulátor) | `check` |

Csak a kalkulátor egy külön oldalon: `<illes-reputation-widget lang="hu" tab="calc"></illes-reputation-widget>`

## Pontozás

A pontszám a látogatóra vonatkozó kérdések súlyozott összege, 0–100 közé arányosítva.
Magánszemélynél kimaradnak az értékelésekre vonatkozó kérdések, és ha valakinek
még nincs értékelése, nem kérdezzük, hány van és válaszol-e rájuk.

| Kérdés | Súly |
|---|---|
| Mi látható a Google első oldalán | 30 |
| Terjed-e most negatív tartalom | 20 |
| Csillagos átlag | 20 |
| Értékelések száma | 10 |
| Válasz az értékelésekre | 10 |
| Saját profilok kezelése | 10 |

Felső korlátok: ha negatív tartalom van az első 3 találatban, vagy friss negatív
tartalom terjed, legfeljebb 59 pont („Veszélyben”). Ha negatív találat van az első
oldalon, legfeljebb 79 pont. Sávok: 80+ Erős, 60–79 Sebezhető, 40–59 Veszélyben,
40 alatt Kritikus.

A súlyok, szövegek és javaslatok a `reputation-widget.js` elején találhatók
(`QUESTIONS`, `recommendationsFor`, `I18N`).

## Adatvédelem

A widget semmit nem küld szerverre és nem használ sütiket. Az e-mail csak akkor
készül el, ha a látogató megnyomja a gombot, és akkor is a saját levelezőprogramjában
nyílik meg, elküldés előtt szerkeszthető formában.
