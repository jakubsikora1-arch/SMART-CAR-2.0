# OBD SMART – Car Infotainment

> **Zmrazeno (2026-12-21).** Vývoj pokračuje v nativní iPhone aplikaci OBD Native (repo `smart-car-companion`). Tahle PWA zůstává jako záloha do ověření nativní aplikace v autě, poté bude repo archivováno. Nové funkce se sem nepřidávají.

Responzivní PWA pro iPhone 16 a menší tablet. Primární zobrazení na šířku, po otočení telefonu portrait rozložení.

## Provoz na iPhonu
Aplikaci otevírej přímo v prohlížeči **Bluefy** přes HTTPS GitHub Pages. Safari ani rozšíření beacio nejsou součástí požadovaného provozního postupu. Při prvním připojení povol Bluefy přístup k Bluetooth a vyber adaptér ELM327.

Bluefy musí v dané verzi zpřístupňovat Web Bluetooth API (navigator.bluetooth). Dostupnost API a kvalita BLE spojení závisejí na verzi Bluefy, iOS a konkrétním adaptéru; nelze garantovat absolutní stabilitu.

## Přidání na plochu
Aplikace má ikonu rychloměru pro domovskou obrazovku (`icons/`, zapojenou v `manifest.json` i v hlavičce stránky).
- **iPhone (Safari):** otevři adresu aplikace v Safari, klepni na **Sdílet** a zvol **Přidat na plochu**. Na ploše se objeví ikona „OBD SMART“ a aplikace se bude otevírat celoobrazovkově. Pozor: takto přidaná aplikace běží v Safari WebView, ne v Bluefy – pro BLE připojení adaptéru dál používej Bluefy, pokud Safari Web Bluetooth nepodporuje.
- **Android (Chrome):** otevři adresu aplikace v Chromu, klepni na nabídku ⋮ a zvol **Instalovat aplikaci**, případně **Přidat na plochu**. Ikona se přidá na plochu a aplikace se otevírá jako samostatná (standalone).

## Funkce
- Dva kruhové přístroje: rychlost a otáčky.
- BLE komunikace ELM327 přes Web Bluetooth, automatické hledání GATT write/notify charakteristik.
- Sekvenční fronta ELM327, ukončení relace při timeoutu a ochrana před přiřazením opožděné odpovědi k jinému PID.
- Zjišťování podporovaných PID (bitmapy 0100/0120/0140) a dotazování jen na podporované parametry.
- Živá data: RPM, rychlost, teplota chladicí kapaliny a nasávaného vzduchu, zatížení motoru, MAF, hladina paliva, korekce směsi a další podporované PID.
- Průtok paliva PID 015E (L/h); okamžitá spotřeba v l/100 km při jízdě. Při nedostupnosti PID 015E se používá orientační odhad z MAF.
- Dotykové přepínání teploty (chladicí kapalina / nasávaný vzduch).
- Dotykové přepínání spotřeby (aktuální / klouzavý průměr / volnoběh v l/h).
- Funkční kompas (stupně + česká světová strana S/SV/V/JV/J/JZ/Z/SZ a šipka směru): za jízdy GPS směr, při stání magnetometr, vyhlazování proti cukání. Podrobnosti níže v sekci Kompas.
- Čtení a mazání standardních DTC motoru (Mode 03/04).
- Internetové rádio (KISS, Evropa 2, SPIN, Radiožurnál, ČRo Dvojka, Frekvence 1) s timeoutem a chybovými hláškami, otevření Apple Music, předání cíle do Google/Apple Maps.
- Hlasové ovládání v češtině tlačítkem mikrofonu v horní liště (navigace, rádio, Apple Music, přepínání spotřeby/teploty, dotazy na rychlost/dojezd) – bez API klíče, deterministický parser příkazů. Podrobnosti níže v sekci Hlasové ovládání.
- Dashboard se vždy vejde na obrazovku bez scrollování: landscape má budíky po stranách a jeden kompaktní řádek údajů, portrait velký rychloměr a menší otáčkoměr pod ním. Náhled s ukázkovými daty: otevři aplikaci s parametrem `?demo=1`.
- PWA manifest a Service Worker.

## Ovládání zhasnutí displeje
- V režimu Dashboard se automatické zhasnutí displeje standardně zakáže, po přepnutí do jiné sekce se obnoví.
- Pořadí mechanismů: proprietární Bluefy API `bluetooth.setScreenDimEnabled`, jinak standardní Screen Wake Lock API (`navigator.wakeLock.request("screen")`).
- Tlačítko ☀ / ◐ v horní liště umožňuje ruční přepnutí a nikdy není zašedlé: když prohlížeč ani jeden mechanismus neumí, klepnutí vysvětlí proč. Wake Lock se po návratu aplikace do popředí obnovuje automaticky.
- Jde o zákaz automatického uspání/zhasnutí displeje; nezaručuje běh JavaScriptu ani BLE komunikace na pozadí.

## Kompas
- Kompas se spouští klepnutím na kruh kompasu na dashboardu (do té doby ukazuje „Klepni / kompas / povolit“ a nic neběží). Na iPhonu si aplikace při klepnutí vyžádá povolení senzorů pohybu/orientace (`DeviceOrientationEvent.requestPermission()`) a polohy pro GPS; obojí je potřeba povolit pro Bluefy, resp. Safari. Když jedno z povolení chybí, kompas jede z druhého zdroje a klepnutí vysvětlí proč.
- Zdroje: magnetometr přes DeviceOrientation (na iOS `webkitCompassHeading`, jinde `deviceorientationabsolute`), přepočtený na směr horní hrany displeje, takže sedí i v landscape; a GPS směr jízdy (`coords.heading`), který se používá jen při dostatečné rychlosti, protože při stání je nespolehlivý.
- Režim AUTO (výchozí): za jízdy GPS, při stání magnetometr. Další klepnutí na kompas přepíná AUTO → jen GPS → jen magnetometr. Podržením kompasu se vynuluje kalibrace držáku (viz níže). Aktuální zdroj je vidět pod světovou stranou (GPS/MAG), otazník znamená poslední známou hodnotu bez čerstvého signálu.
- Kalibrace držáku: magnetometr měří směr telefonu, ne auta. Když telefon v držáku nemíří přesně dopředu, aplikace si za rychlejší jízdy z GPS směru pomalu naučí úhlový rozdíl a uloží ho jen do prohlížeče (localStorage); při stání pak ukazuje směr auta. Po přemístění telefonu kalibraci podržením kompasu vynuluj, za jízdy se naučí znovu.
- Baterie a soukromí: senzory i GPS běží jen po klepnutí, na pozadí se pozastaví a po návratu obnoví; v režimu jen magnetometr GPS neběží vůbec. Poloha ani směr se nikam neposílají. Demo režim `?demo=1` ukazuje ukázkových 342° (SZ) a o žádná povolení nežádá.
- Přesnost magnetometru v autě ovlivňuje kov a elektronika; když kompas při stání ukazuje nesmysl, pomůže kalibrace kompasu v iOS (pohyb telefonem do osmičky) a režim jen GPS.

## Záznam jízdy
- Tlačítko „Záznam jízdy“ v horní liště (v landscape vlevo od středu, v portrait v levé části lišty) spouští a ukončuje záznam; spuštění i ukončení se vždy potvrzuje v dialogu. Šedá tečka = záznam neběží, zelená pulzující tečka + běžící čas na tlačítku = záznam běží. Stejně fungují hlasové příkazy „Spusť záznam jízdy“ / „Zastav záznam jízdy“ (potvrzení ano/ne hlasem nebo tlačítkem).
- Každou sekundu se zapíše vzorek: čas, uplynulý čas, rychlost, otáčky, teplota chladicí kapaliny a nasávaného vzduchu, spotřeba aktuální/průměrná/volnoběh, dojezd, napětí, zatížení motoru a – jen pokud už běží kompas/GPS – směr a poloha. Záznam sám o žádná nová povolení nežádá; chybějící hodnoty zůstávají prázdné. Bez připojeného adaptéru dialog před spuštěním upozorní, že hodnoty z OBD budou chybět.
- Po ukončení se aplikace zeptá „Uložit záznam do zařízení?“. Ano uloží CSV soubor `jizda-RRRR-MM-DD-HHMM.csv` (středníky a desetinné čárky pro český Excel; na iPhonu přes sdílení do Souborů, jinak stažením), Ne záznam zahodí.
- Záznam se průběžně zálohuje do prohlížeče (localStorage). Když se stránka během záznamu obnoví, aplikace zálohu najde a nabídne pokračování, nebo ukončení a uložení. Limit je 6 hodin (21 600 vzorků), pak se záznam sám ukončí a nabídne uložení.

## Hlasové ovládání
- Klepnutím na mikrofon v horní liště se spustí push-to-talk poslech v češtině (`cs-CZ`); žádný always-listening. Rozpoznaný text i odpověď se ukážou v panelu, odpověď aplikace i přečte nahlas (český hlas, pokud ho systém nabízí). Poslech má timeout a na pozadí se zastaví.
- Příkazy (fungují i bez diakritiky a v různých tvarech):
  - Navigace: „Naviguj na Václavské náměstí v Praze“, „Jedeme do Brna“, „Spusť navigaci do Plzně“, „Najdi adresu Dlouhá 12, Praha“. Cíl se vyplní do Navigace a aplikace se hlasem zeptá na potvrzení („Spustit navigaci v Apple Maps?“) – odpověz „ano“/„ne“ hlasem, nebo klepni na tlačítko. Samotné vedení trasy dělají Apple Maps (ručně jde cíl poslat i do Google Maps).
  - Rádio: „Pusť rádio Spin“, „Spusť Evropu 2“, „Nalaď Radiožurnál“, „Přepni na Frekvenci 1“, „Další/předchozí stanice“, „Vypni rádio“.
  - Apple Music: „Pusť Apple Music“, „Spusť hudbu“, „Pusť Kabát na Apple Music“ – otevře Apple Music, resp. vyhledávání daného dotazu v ní. Přímé přehrávání konkrétní skladby z webu bez MusicKit vývojářského tokenu a autorizace uživatele nejde, proto přehrávání potvrzuješ v aplikaci Apple Music.
  - Spotřeba a teplota: „Zobraz aktuální spotřebu“, „Ukaž průměrnou spotřebu“, „Spotřeba při volnoběhu“, „Zobraz teplotu chladicí kapaliny / nasávaného vzduchu“ – přepne zobrazení na daný režim (ne jen cyklicky), vrátí se na dashboard a hodnotu přečte.
  - Záznam jízdy: „Spusť záznam jízdy“, „Zastav záznam jízdy“ – projde stejným potvrzovacím dialogem jako tlačítko.
  - Dotazy: „Kolik jedu?“, „Jaký je dojezd?“, „Kolik je otáček?“, „Co umíš?“.
- Bezpečnost: hlasem nejde mazat DTC ani dělat jiné nevratné akce; navigace se vždy potvrzuje; nerozpoznaný příkaz nic nespustí a nabídne příklady.
- Omezení rozpoznávání řeči: Web Speech API (`SpeechRecognition`) na iOS podporuje novější Safari, v Bluefy WebView nemusí být dostupné vůbec a i tam, kde je, může vyžadovat povolení mikrofonu a síť. Když rozpoznávání chybí nebo selže, tlačítko mikrofonu není mrtvé – otevře panel s textovým vstupem, kam příkaz napíšeš nebo nadiktuješ mikrofonem na klávesnici; parser je stejný.
- Parser příkazů je deterministický a běží lokálně bez API klíče (`js/voice-commands.js`, testy `npm test`). Je navržený jako vrstva „intent → akce“ (nástroje `navigate_to`, `play_radio`, `play_apple_music`, `set_consumption_view`, `get_obd_snapshot`…), kterou později může volat i LLM pro volné formulace – viz [docs/AI-ASSISTANT.md](docs/AI-ASSISTANT.md).

## AI asistent (návrh)
Hlasové ovládání výše je první vrstva asistenta a funguje hned. Návrh druhé vrstvy – LLM a MCP server nad OBD daty (ChatGPT v autě, osobní agent mimo auto, žádný API klíč v prohlížeči) – je v [docs/AI-ASSISTANT.md](docs/AI-ASSISTANT.md).

## Nasazení
GitHub Pages: Settings → Pages → Deploy from branch → main / root. Web Bluetooth vyžaduje zabezpečený kontext HTTPS. Service Worker cache se aktualizuje po nasazení; při staré verzi aplikace zavři kartu Bluefy a načti stránku znovu.

## Technická omezení
- Automatické hledání GATT write/notify charakteristik je heuristické; klony ELM327 mohou mít nestandardní UUID. Pokud adaptér používá neobvyklé GATT rozhraní, automatické připojení nemusí uspět.
- PID 015E není podporován všemi ECU. Odhad z MAF používá předpokládaný AFR 14,7 a hustotu benzínu 745 g/l; není to přímé měření vstřikovaného paliva.
- Napětí z příkazu ATRV je napětí hlášené adaptérem, nikoliv přesné měření baterie ani náhrada multimetru.
- Dojezd je pouze orientační odhad z hladiny paliva.
- Streamovací URL rádií se mohou měnit nebo mít omezení.
- Apple Music se otevírá externě. Plná MusicKit integrace vyžaduje Apple Developer token a autorizaci.
- Rozpoznávání řeči závisí na prohlížeči: v Bluefy nemusí být `SpeechRecognition` dostupné, pak hlasové příkazy fungují přes diktování klávesnicí do textového vstupu v panelu mikrofonu.
- Standardní OBD-II neznamená značkovou diagnostiku ABS, airbagů, převodovky ani ostatních řídicích jednotek.

Diagnostiku a mazání DTC prováděj pouze při stojícím vozidle. Před vymazáním si kódy poznamenej.
