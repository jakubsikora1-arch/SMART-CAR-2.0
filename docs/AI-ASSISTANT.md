# AI asistent a MCP v SMART-CAR – návrh zapojení

Hlavní účel asistenta je **hlasové ovládání funkcí aplikace za jízdy**:
zadání a vyhledání adresy pro navigaci, spuštění konkrétní rozhlasové
stanice, spuštění hudby na Apple Music a přepínání zobrazení spotřeby
(„zobraz aktuální spotřebu“). Vedle toho má rozumět živým OBD datům
(„Kolik mi zbývá dojezdu při téhle spotřebě?“) a osobní agent mimo auto
z logů jízd dělá souhrny a pomáhá s vývojem aplikace.

## Dvě vrstvy: lokální parser hned, LLM později

**Vrstva 1 – lokální parser příkazů (hotová, funguje bez klíče).**
Tlačítko mikrofonu v appce: push-to-talk rozpoznávání řeči v češtině
(Web Speech API, `cs-CZ`), deterministický parser českých příkazů
(`js/voice-commands.js`, testy v `tests/voice-commands.test.mjs`) a
registr nástrojů v `js/app.js`, které příkazy vykonávají. Odpovědi čte
`speechSynthesis`. Žádný backend, žádný API klíč, žádné náklady; kde
prohlížeč rozpoznávání řeči neumí (možné v Bluefy WebView), funguje
stejný parser nad textem nadiktovaným klávesnicí. Parser rozumí jen
známým formulacím – to je záměr: za jízdy má být chování předvídatelné.

**Vrstva 2 – LLM přes proxy pro volné formulace (návrh níže).**
Když parser příkaz nerozpozná, pošle se přepis přes Cloudflare Worker
na LLM (ChatGPT), které si vybere ze **stejných nástrojů** jako lokální
parser a vrátí volání nástroje + krátkou odpověď. LLM tedy nikdy
neovládá appku přímo – jen vybírá z povolených akcí se stejnými
bezpečnostními hranicemi (potvrzení navigace, žádné mazání DTC).

### Nástroje, které obě vrstvy sdílejí

| Nástroj | Argumenty | Co dělá |
|---|---|---|
| `navigate_to` | `destination` | vyplní cíl, zeptá se na potvrzení a spustí navigaci v Apple Maps |
| `play_radio` | `station` (název, nebo `null` = poslední/první) | spustí internetové rádio |
| `stop_radio`, `next_station`, `previous_station` | – | ovládání rádia |
| `play_apple_music` | `query` (může být prázdný) | otevře Apple Music, resp. vyhledávání dotazu v ní (bez MusicKit tokenu nejde přehrávání spustit přímo z webu) |
| `set_consumption_view` | `mode`: `current`/`average`/`idle` | přepne zobrazení spotřeby a přečte hodnotu |
| `set_temperature_view` | `mode`: `coolant`/`intake` | přepne zobrazení teploty a přečte hodnotu |
| `get_obd_snapshot` | volitelně `field` | vrátí živá OBD data / odpověď na dotaz (rychlost, dojezd…) |

V appce jsou nástroje vystavené jako `window.OBDSmartVoice.tools`
(spolu s `parse` a `execute`), takže je LLM most může volat beze změny
kódu akcí. MCP server ve Workeru (níže) vystaví tytéž nástroje i
Drobkovi – s tím rozdílem, že akce v autě (`navigate_to`, rádio…)
dává smysl volat jen z appky v autě, zatímco Drobek zvenčí používá
hlavně čtecí nástroje nad daty a logy.

## Základní pravidlo: žádný API klíč v prohlížeči

SMART-CAR je statická stránka na GitHub Pages. Cokoli v jejím JavaScriptu je
veřejné – API klíč OpenAI/Anthropic vložený do appky by si kdokoli mohl
zkopírovat a používat na Jakubův účet. Proto mezi appkou a LLM musí být
malý backend, který klíč drží na serveru.

## Architektura

```
┌──────────────────────────── iPhone (Bluefy) ───────────────────────────┐
│ SMART-CAR PWA                                                          │
│  OBD data (BLE/ELM327) ──► snapshot JSON                               │
│  hlas: lokální parser příkazů (vrstva 1) + speechSynthesis; LLM jen pro nerozpoznané       │
└───────────────┬────────────────────────────────────────────────────────┘
                │ HTTPS + token zařízení (ne API klíč LLM)
┌───────────────▼────────────────────────────────────────────────────────┐
│ Cloudflare Worker (zdarma, ~100 řádků)                                 │
│  • drží API klíč LLM jako secret                                       │
│  • ověřuje token zařízení, rate-limit, limit délky odpovědi            │
│  • MCP server: nástroje nad OBD daty (viz níže)                        │
│  • volá LLM API (ChatGPT / Muse) s nástroji                          │
└───────────────┬────────────────────────────────────────────────────────┘
                │
        ┌───────▼────────┐        ┌──────────────────────────────────────┐
        │ ChatGPT (API)  │        │ Drobek (Muse, osobní agent)          │
        │ hlas v autě    │        │ repo, logy jízd, souhrny, vývoj      │
        └────────────────┘        └──────────────────────────────────────┘
```

Proč Cloudflare Worker: běží zdarma v limitu 100 000 požadavků/den, umí
secrets, nasazení jedním příkazem (`wrangler deploy`) a nepotřebuje server,
který by Jakub musel udržovat. Alternativa je stejný kód na Vercelu/Netlify
functions – princip se nemění.

## MCP nástroje nad OBD daty

Worker zároveň vystaví MCP server (Streamable HTTP transport), takže stejné
nástroje může používat ChatGPT přes MCP konektor i Drobek. Vedle akčních
nástrojů hlasového ovládání výše (které vykonává appka v autě) jsou tohle
čtecí nástroje nad daty – všechny **jen pro čtení**:

| Nástroj | Co vrací |
|---|---|
| `get_obd_snapshot` | aktuální rychlost, otáčky, teploty (chladicí/nasávaný), spotřeba aktuální/průměrná/volnoběh, dojezd, napětí, zatížení motoru, čas a stáří dat |
| `get_dtc_codes` | uložené chybové kódy (Mode 03) + jejich český popis, pokud je známý |
| `get_trip_stats` | statistika aktuální/poslední jízdy: délka, čas, průměrná rychlost a spotřeba, max. teplota |
| `get_fuel_economy` | dlouhodobá spotřeba z logů, odhad dojezdu, cena za 100 km při zadané ceně paliva |

Data do nástrojů dodává appka: při dotazu pošle čerstvý snapshot na Worker,
ten ho uloží do krátkodobé paměti (KV / Durable Object) a MCP nástroje nad
ním odpovídají. Logy jízd (agregáty po minutách, ne surová poloha) se
ukládají pro `get_trip_stats` a pro Drobka.

### Bezpečnostní hranice

- **Mazání DTC (Mode 04) není MCP nástroj.** AI ho nesmí provést sama;
  maximálně doporučí, a vymazání vždy potvrzuje Jakub ručně v Diagnostice.
  Podmínka mazání jen při stojícím autě neplatí (zrušena Jakubem
  2026-12-20); potvrzení zůstává.
- Žádný nástroj neovládá auto (žádné zápisy do ECU, žádné ovládání
  klimatizace apod.). AI jen čte a radí.
- Token zařízení lze kdykoli zneplatnit; Worker má rate-limit a strop
  nákladů na den, aby zneužití tokenu nemohlo vygenerovat velký účet.
- Do LLM se posílají jen OBD hodnoty a dotaz – žádná poloha, žádný
  identifikátor vozidla (VIN se nečte).

## ChatGPT v autě vs. Drobek v garáži

**ChatGPT přes API/MCP (v autě).** Nejrychlejší cesta k hlasovému
asistentovi přímo v appce: appka pošle dotaz + snapshot na Worker, Worker
zavolá ChatGPT s MCP nástroji a vrátí krátkou odpověď, kterou telefon
přečte nahlas. Za jízdy platí pravidla: jen hlasový vstup, odpověď max.
dvě věty, žádné čtení z displeje, při rychlosti nad 0 se nezobrazují
dlouhé texty. Model stačí malý/levný (např. řada mini), dotazy jsou
jednoduché a kontext krátký – náklady budou haléřové na jízdu.

**Drobek / Muse (mimo auto).** Osobní agent, který už má přístup
k tomuto repu, Messengeru a dalším Jakubovým službám. Jeho role není
řízení, ale „garáž“: analýza logů jízd („spotřeba ti za měsíc stoupla
o 0,4 l/100 km, nejspíš krátké trasy v mrazu“), měsíční souhrny,
příprava oprav a nových funkcí SMART-CAR, hlídání termínů (STK, servis,
pojištění). K datům se dostane přes stejný MCP server, takže obě AI
vidí stejná čísla a neodporují si.

**Doporučená kombinace:** v autě ChatGPT přes Worker proxy (hlas,
okamžité odpovědi), Drobek jako agent nad repem a logy (vývoj a
vyhodnocení). Obě cesty sdílejí MCP nástroje, takže se nic nedělá dvakrát.

## Kroky implementace

1. ~~Tlačítko mikrofonu, lokální parser příkazů a čtení odpovědí~~ –
   hotovo (vrstva 1 výše), funguje bez backendu.
2. **Worker proxy** – endpoint `POST /ask` (nerozpoznaný přepis + snapshot
   → volání nástroje + odpověď), secret s API klíčem, token zařízení,
   rate-limit. Appka na něj pošle jen příkazy, které lokální parser
   nerozpoznal.
3. **MCP server ve Workeru** – akční nástroje hlasového ovládání i čtyři
   read-only nástroje výše nad posledním snapshotem; připojit jako MCP
   konektor do ChatGPT i pro Drobka.
4. **Logy jízd** – appka ukládá minutové agregáty (spotřeba, rychlost,
   teploty) do Workeru (KV/D1); `get_trip_stats` a měsíční souhrny od
   Drobka nad nimi.
5. **Vylepšení podle používání** – probuzení hlasem, odpovědi v češtině
   s českými jednotkami a zaokrouhlením, offline hláška, když není signál.

## Co vědomě nedělat

- API klíč v JavaScriptu appky nebo v GitHub repu.
- AI, která sama maže DTC, mění nastavení auta nebo radí během jízdy
  dlouhými texty na displeji.
- Posílání přesné polohy do LLM – pro OBD dotazy není potřeba.
