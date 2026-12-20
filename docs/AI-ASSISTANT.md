# AI asistent a MCP v SMART-CAR – návrh zapojení

Cíl: hlasový asistent v autě, který rozumí živým OBD datům („Proč mi svítí
kontrolka?“, „Kolik mi zbývá dojezdu při téhle spotřebě?“, „Je teplota
chladicí kapaliny v normě?“) a osobní agent mimo auto, který z logů jízd
dělá souhrny a pomáhá s vývojem aplikace.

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
│  hlas: Web Speech API (rozpoznávání) + speechSynthesis (odpověď)       │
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
nástroje může používat ChatGPT přes MCP konektor i Drobek. Všechny nástroje
jsou **jen pro čtení**:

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
  maximálně doporučí, a vymazání vždy potvrzuje Jakub ručně v Diagnostice,
  při stojícím autě.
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

1. **Worker proxy** – endpoint `POST /ask` (dotaz + snapshot → odpověď),
   secret s API klíčem, token zařízení, rate-limit. Appka přidá tlačítko
   mikrofonu na Dashboard a čtení odpovědi přes `speechSynthesis`.
2. **MCP server ve Workeru** – čtyři read-only nástroje výše nad posledním
   snapshotem; připojit jako MCP konektor do ChatGPT i pro Drobka.
3. **Logy jízd** – appka ukládá minutové agregáty (spotřeba, rychlost,
   teploty) do Workeru (KV/D1); `get_trip_stats` a měsíční souhrny od
   Drobka nad nimi.
4. **Vylepšení podle používání** – probuzení hlasem, odpovědi v češtině
   s českými jednotkami a zaokrouhlením, offline hláška, když není signál.

## Co vědomě nedělat

- API klíč v JavaScriptu appky nebo v GitHub repu.
- AI, která sama maže DTC, mění nastavení auta nebo radí během jízdy
  dlouhými texty na displeji.
- Posílání přesné polohy do LLM – pro OBD dotazy není potřeba.
