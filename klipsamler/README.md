# Klipsamler

Klipsamler er en lokal webapp, der kører i browseren. Den er bygget som tre trin, Importér →
Gennemse → Eksportér, i en mørk eller lys udgave efter systemets indstilling. Den samler mange korte videoklip (fx downloadede
Snapchat-klip) til én MP4. Du kan gennemse klippene, sortere dem, fravælge dem du ikke vil have med,
trimme dem og til sidst samle dem.

**Alt foregår i din browser.** Der er ingen server, og dine videoer bliver aldrig uploadet. Selve
videobehandlingen klares af FFmpeg.wasm (FFmpeg kompileret til WebAssembly).

**Mange klip? Brug pc-appen.** Den samme app findes også til Windows (se
[Klipsamler til Windows](#klipsamler-til-windows)). Den bruger den rigtige FFmpeg med alle processorens
kerner og evt. grafikkortet. Utrimmede optagelser sættes sammen uden genkodning, og videoerne gemmes
direkte i en mappe. Starter et klips billede lidt efter lyden (det sker tit med klip fra telefon og
Snapchat), skæres den stille stump fra, så videoen ikke begynder med sort billede på fx iPhone.
Webappen er stadig god til et par klip på telefonen.

## Funktioner

- **Import:** Træk filer ind, eller vælg dem med filvælgeren. Du kan vælge mange på én gang
  (`.mp4`, `.mov`, `.m4v`, `.webm`, `.mkv` m.fl.). Filer, der ikke er video, og dubletter springes over.
- **ZIP-import (Snapchats "Download my data"):** Træk ZIP-filerne direkte ind uden at pakke dem ud.
  Videoerne pakkes ud lokalt i browseren. Overlays og billeder ignoreres. Chathistorik (JSON) og snap- og chathistorik (HTML) bruges til samtaler. Du kan trække
  flere ZIP-filer ind på én gang (fx `mydata~….zip` og `mydata~…-2.zip`). Store udtræk (ZIP64, over
  4 GB) understøttes. Snapchat-filnavne indeholder kun datoen (`2023-08-01_b~….mp4`), så klokkeslættet
  tages fra ZIP-filens tidsstempel for filen, når det ligger på samme dag.
- **"Set før":** Appen husker lokalt i browseren (localStorage, kun filnavn og størrelse) hvilke klip
  der er importeret før. Klip fra et nyt udtræk, som du allerede har haft inde, bliver markeret, og
  du kan fjerne dem fra listen med ét klik, så kun de nye står tilbage.
- **Rettelser huskes:** Navne, beskæring, fravalg, koblinger og bekræftede enkeltklip gemmes lokalt
  i browseren (genkendt på filnavn og størrelse). Importerer du de samme klip igen, er rettelserne
  der stadig. "Glem importhistorik og gemte rettelser" i menuen ⋯ nulstiller.
- **Samtaler:** Appen kobler hver video til den samtale, den blev sendt i, så du kan vælge en
  samtale øverst i sidepanelet. Så gælder listen og eksporten kun den samtale. Det sker på to måder:
  - **HTML-udtrækket** (`html/snap_history/subpage_….html` og `html/chat_history/subpage_….html`, eller
    hele ZIP-filen): siderne har afsender, type og tidspunkt for hver snap, men ingen medie-ID'er. Et
    klip kobles derfor til den afsendelse, der ligger tættest efter klippets tidsstempel (op til 2 min
    før og 10 min efter). Snaps fra samme person med højst 3 sek imellem regnes som én afsendelse, dvs.
    én optagelse. Er samme snap sendt til flere samtaler på én gang, står klippet under dem alle.
    Kendes kun datoen (filnavn uden klokkeslæt), gættes samtalen kun, hvis alle videoer den dag kom fra
    én samtale. Det valgte klip viser samtalen og hvem der sendte det. Historikken kan trækkes ind før
    eller efter klippene.
  - **`chat_history.json`** (ældre udtræk): via medie-ID'et i filnavnet. Formatet er ikke dokumenteret,
    så det er kun afprøvet på et opdigtet eksempel.
- **Samlinger ud fra historikken:** Klip fra samme afsendelse er dele af samme optagelse, også hvis der
  er mere end 15 sek imellem. Klip fra hver sin afsendelse er to optagelser, også hvis der er under
  15 sek imellem. Et klip, der blev sendt som én enkelt snap, regnes som et sikkert enkeltklip.
  Billedsammenligningen bruges stadig, og historikken ændrer ikke på den.
- **Metadata:** Hvert klip viser filnavn, varighed, opløsning, størrelse, tidsstempel og en thumbnail.
- **Kronologisk sortering:** Optagelsestidspunktet findes i denne rækkefølge:
  1. MP4/MOV-metadata (`creation_time` i `mvhd`-boksen, som læses direkte fra filen)
  2. en dato i filnavnet (fx `2024-05-12_13-45-10.mp4`, `20240512_134510.mp4` eller `2024-05-12_…`)
  3. filens ændringsdato (`lastModified`)

- **Sammenhængende optagelser (standard):** Snapchat deler lange optagelser op i flere snaps.
  Appen finder de dele, der hører sammen, ved at sammenligne det sidste billede i ét klip med det
  første billede i det næste, i forhold til hvor meget billedet i forvejen bevæger sig. Delene
  samles som "Optagelse 1, 2, …" i rigtig rækkefølge, også når de har samme tidsstempel.
  Derudover gælder en tidsregel: Klip med højst 15 sekunder mellem tidsstemplerne regnes som samme
  optagelse, også når billederne ikke afgør det. Det gælder ikke minder og ulæselige klip. Er det
  forkert, så slå "Fortsætter forrige klip" fra.
  Klip, der med sikkerhed ikke hænger sammen med andre (enkeltklip), kan eksporteres hver for sig:
  appen spørger, og siger du ja, samles de nederst og bliver til separate videoer i én ZIP (på
  iPhone deles de direkte til Fotos). Utrimmede klip bruges uændret, så det går hurtigt og uden
  kvalitetstab. Et klip regnes kun som sikkert alene, hvis hvert andet klip inden for et minut
  har en klart dårlig overgang i begge retninger. Ellers markeres det "tjek" og bliver i den
  samlede video. Du kan så enten slå "Fortsætter forrige klip" til eller trykke "Det står alene".
  Valget om enkeltklip gælder også klip, du importerer bagefter.
- **Pauser:** Mellem optagelserne i sidepanelet vises, hvor lang pause der er, når den er længere
  end tærsklen (kan ændres i menuen ⋯).
- **Flueben:** Intet er valgt til eksport fra start. Sæt flueben ved de optagelser og klip, der skal
  med (eller "Vælg alle viste"). Filtrene "Ikke valgt" og "Valgt" viser, hvor langt du er, og øverst
  står fx "12 af 276 valgt". Krydset på en optagelse fjerner den fra listen. Det kan fortrydes, og
  appen husker det, så den springes over, næste gang du importerer de samme filer.
- **Minder:** Klip over 10,5 sekunder får mærket "minde". Snapchat deler kun optagelser i stykker på
  op til ca. 10 sekunder, så et længere klip er allerede i fuld længde. Minder kobles aldrig sammen
  med andre klip, har deres eget filter og tæller ikke med under "Ikke valgt".
- **Gennemse:** Vælg en optagelse i sidepanelet. Den afspilles i ét stræk med trimningen, og
  tidslinjen under afspilleren viser klippene som blokke. Den grønne markør mellem to klip betyder
  "glidende overgang". Klik på den for at dele optagelsen op. "Med i videoen" og "Eksportér kun
  denne" gælder hele optagelsen.
- **Filtre og navigation:** Øverst i sidepanelet kan du filtrere på Alle, Optagelser, Enkeltklip og
  Tjek (klip appen ikke er sikker på). Pilene ‹ › ved titlen (eller `↑`/`↓`) går til forrige/næste
  optagelse i det valgte filter.
- **Navne:** Klik på titlen for at give en optagelse eller et enkeltklip et navn. Navnet vises i
  sidepanelet og bruges i filnavnet, når du eksporterer.
- **Det valgte klip (til højre, på telefonen under "Ret klip"):** Med i videoen, beskæring med to
  håndtag eller talfelter (gemmes, når du trykker Enter eller forlader feltet), "Fortsætter
  forrige klip", flyt tidligere/senere og fjern. "Sortér efter tid igen" i menuen ⋯ fortryder
  flytninger. Genveje: `mellemrum` afspiller (undtagen når en knap har fokus), og `←`/`→` skifter klip.
- **Eksport:** Alle klip normaliseres til samme format: H.264 (yuv420p), AAC i 48 kHz stereo,
  fast framerate og samme opløsning. Formatet "Som klippene" bruger klippenes eget billedforhold
  (fx Snapchats høje klip), så der ikke kommer sorte kanter. Hvis klippene har forskellige formater,
  beskæres kanterne som standard, så billedet fylder hele rammen ("Kanter: Fyld billedet"). Vælg
  "Vis hele billedet", hvis du hellere vil have sorte kanter end at miste noget af billedet. Klip
  uden lyd får stille lyd. Derefter samles de uden at blive kodet igen.
  Før eksporten kan du afspille hele videoen ("Afspil hele videoen først"). Som standard bliver
  hver optagelse og hvert enkeltklip til sin egen video, samlet i én ZIP med optagelsernes navne.
  Under "Resultat" kan du i stedet vælge "Én samlet video". Valget huskes.
  Undervejs vises en fremdriftsbjælke med statusbeskeder. Du kan annullere, og når videoen er færdig,
  kan du se den og downloade den. Retter du noget bagefter, forsvinder det gamle resultat, så du
  ikke kommer til at gemme en forældet video.
- **Formater browseren ikke kan afspille** (fx HEVC/H.265-`.mov` i nogle browsere): Her læser FFmpeg
  metadata og laver en thumbnail. Klippet kan stadig trimmes med talfelterne og eksporteres.

## Brug på iPhone

Appen er tilpasset telefonen. Trinene står øverst, afspilleren og tidslinjen fylder skærmen, og
optagelserne kan scrolles sidelæns nedenunder. "Ret klip" åbner det valgte klip i et vindue nedefra
med store håndtag til beskæring. Når videoen er færdig, åbner "Gem i Fotos" iPhones del-menu, hvor
"Gem video" lægger den i kamerarullen.

- **Bliv på siden under eksport.** Safari sætter siden på pause, når du skifter app eller låser
  telefonen, og så stopper eksporten. Appen holder skærmen tændt, mens eksporten kører
  (kræver iOS 16.4 eller nyere).
- **Vælg Snapchat-ZIP-filer fra Filer-appen.** Videoer valgt fra Fotos kan iOS finde på at
  konvertere og give en ny dato, så sorteringen bliver forkert.
- **Hold samlingerne mindre end på computeren.** Telefonen koder flere gange langsommere og har
  mindre hukommelse. Eksportér hellere én sektion ad gangen. Standardindstillingen på telefonen er
  "Meget hurtig".
- Læg evt. siden på hjemmeskærmen via Del → "Føj til hjemmeskærm".

## Kom i gang lokalt

Du skal bruge [Node.js](https://nodejs.org) 18 eller nyere (20/22 anbefales).

```bash
cd klipsamler
npm install
npm run dev
```

Åbn den adresse, Vite viser (normalt http://localhost:5173).

Sådan tester du produktionsudgaven, præcis som den kommer til at køre på GitHub Pages:

```bash
npm run build
npm run preview      # http://localhost:4173
```

### Sådan tester du den

1. Træk 5–10 klip ind (gerne fra forskellige dage).
2. Tjek at delene af samme optagelse er samlet, og at der er pausemarkeringer, hvor du forventer dem.
3. Klik på et klip, beskær det, og tryk "Afspil herfra".
4. Flyt et par klip, og fravælg et.
5. Gå til eksport, afspil hele videoen, og tryk "Eksportér". Første gang hentes videomotoren
   (ca. 32 MB, ca. 10 MB komprimeret). Derefter ligger den i browserens cache.

### Automatiske tests

```bash
npm test                         # unit-tests (vitest)
npm run build && npm run test:e2e   # browsertests med rigtig ffmpeg.wasm
```

Browsertestene laver syntetiske testklip med `ffmpeg` (skal være installeret) og bruger Playwright
med Chromium.

## Klipsamler til Windows

Pc-appen er den samme brugerflade pakket med Electron, men eksporten kører med en rigtig FFmpeg
(`ffmpeg-static`) i stedet for FFmpeg.wasm:

- **Uden genkodning, når det kan lade sig gøre:** Et utrimmet enkeltklip kopieres. En optagelse af
  utrimmede dele sættes sammen med `-c copy`, når opløsning og retning står til "som klippene". Før
  det tjekkes det, at alle dele har samme codec, profil, pixelformat, opløsning og lydformat. Bagefter
  kontrolleres det, at den færdige video er lige så lang som delene tilsammen. Ellers kodes den om.
- **Hurtig genkodning:** `libx264` bruger alle kerner. Et NVIDIA-, Intel- eller AMD-grafikkort bruges, hvis
  det virker (det prøves først med en lille testkodning). Med "Bedste komprimering" bruges altid processoren.
- **Gemmer i en mappe:** Du vælger hvor, og appen laver en undermappe som `Klipsamler 2026-12-06_14-30`.
  Der er ingen ZIP og ingen grænse for browserens hukommelse.

**Hent den:** under udgivelsen
[klipsamler-desktop](https://github.com/itsJulike/opskrifter/releases/tag/klipsamler-desktop). Der er to filer:

- `Klipsamler-Setup.exe` installerer appen med genvej i Start-menuen (anbefalet). **Den opdaterer sig
  selv:** ved opstart (og hver 6. time) tjekker den udgivelsen. En ny udgave hentes i baggrunden og
  installeres, når du lukker appen. En linje øverst tilbyder "Genstart nu". Versionen står i "…"-menuen.
- `Klipsamler-portable.exe` kører direkte uden installation. Den opdaterer ikke sig selv, men viser en
  besked med et link, når der er en ny udgave.

Appen er ikke kodesigneret. Første gang viser Windows derfor måske "Windows beskyttede din pc". Klik
på **Flere oplysninger** og derefter **Kør alligevel**.

**Bygning:** Workflowet `.github/workflows/klipsamler-desktop.yml` (i repoets rod) bygger appen på
Windows ved hvert push, der ændrer `klipsamler/`. Det lægger filerne på udgivelsen. Hver bygning får
versionsnummeret `1.0.<kørselsnummer>`. `latest.yml` på udgivelsen fortæller de installerede apps, hvilken
version der er den nyeste (`electron/updater.cjs`, electron-updater med en generic-kilde). Lokalt:

```bash
npm run desktop          # byg webdelen og start pc-appen
npm run dist:win         # lav installationsfilerne i release/ (skal køres på Windows)
npm run build && npm run test:desktop   # test af pc-appen (Linux uden skærm: xvfb-run -a npm run test:desktop)
```

`electron/main.cjs` åbner vinduet og håndterer mappevalg. `electron/preload.cjs` er broen
(`window.klipNative`). `electron/engine.cjs` er videomotoren. I webdelen ligger broen i
`src/lib/native.ts`, og den er `undefined` i browseren. Så kører alt som før.

## Udgiv på GitHub Pages

Appen er rene statiske filer (`dist/`). Den bruger **single-threaded** `@ffmpeg/core`, som ikke
kræver `SharedArrayBuffer`. Derfor er der ikke brug for de COOP/COEP-headers, som GitHub Pages ikke
kan sætte, og heller ikke for `coi-serviceworker`. Det hele virker direkte. `base: './'` i
`vite.config.ts` sørger for, at appen også virker fra en undermappe som `https://bruger.github.io/repo/`.

**Anbefalet: et eget repo** (ligesom Tilbud):

1. Opret et nyt repo på GitHub, fx `klipsamler`.
2. Kopiér indholdet af denne mappe til roden af repoet, også `.github/workflows/deploy.yml`, og push
   til `main`.
3. På GitHub: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. Workflowet bygger og udgiver appen ved hvert push. Adressen står under Actions-kørslen og i
   Settings → Pages.

**Uden Actions:** Kør `npm run build`, og læg indholdet af `dist/` på en hvilken som helst statisk
webhost (GitHub Pages fra en `gh-pages`-branch, Netlify, Cloudflare Pages eller en almindelig
webserver).

## Teknisk struktur

```
klipsamler/
├── index.html
├── vite.config.ts            base './', FFmpeg udelukket fra pre-bundling
├── .github/workflows/deploy.yml
├── electron/                 pc-appen: main.cjs (vindue), preload.cjs (bro), engine.cjs (FFmpeg)
├── build/icon.png            app-ikon
└── src/
    ├── main.tsx
    ├── App.tsx               tilstand, import, sortering, sektioner/tidsgab, drag-and-drop, eksport
    ├── types.ts
    ├── styles.css            mørkt redigeringstema
    ├── lib/
    │   ├── metadata.ts       mvhd-parser, dato fra filnavn, probe og thumbnail via <video>
    │   ├── zip.ts            ZIP-læser (central directory, ZIP64, deflate via DecompressionStream)
    │   ├── history.ts        lokal importhistorik til "set før"
    │   ├── engine.ts         FFmpeg.wasm: kø, WORKERFS-montering, normalisering og concat
    │   ├── native.ts         bro til pc-appens videomotor (undefined i browseren)
    │   └── format.ts         formatering af tid, datoer og størrelser
    └── components/
        ├── ImportStep.tsx    trin 1: træk filer ind
        ├── Sidebar.tsx       trin 2: optagelser, pauser og enkeltklip
        ├── Player.tsx        trin 2: afspiller + tidslinje for den valgte optagelse
        ├── Inspector.tsx     trin 2: det valgte klip (med/ikke med, beskær, sammenhæng)
        ├── ExportStep.tsx    trin 3: indstillinger, fremdrift, resultat og download
        ├── RangeSlider.tsx
        └── Icons.tsx
```

**Eksport, trin for trin** (`src/lib/engine.ts`):

1. FFmpeg-kernen (`ffmpeg-core.js` + `.wasm`) er bundlet med appen og hentes fra samme domæne, så
   der bruges intet CDN.
2. For hvert klip: Filen monteres med `WORKERFS`. Den læses dermed direkte fra disken og kopieres
   ikke ind i wasm-hukommelsen. `ffmpeg -i` fortæller, om der er et lydspor. Derefter kodes klippet:
   `-ss/-t` (trim), `scale+pad+setsar+fps+format=yuv420p`, `aresample=async=1` og
   `libx264` + `aac`. Klip uden lyd får en loopet, stille WAV.
3. Hvert færdigt segment flyttes straks ud af wasm-hukommelsen som en `Blob`.
4. Segmenterne monteres igen med `WORKERFS` og samles med concat-demuxeren og `-c copy -movflags
   +faststart`. Kun selve resultatet ligger i wasm-hukommelsen.

## Begrænsninger og gode råd

- **Hastighed:** Single-threaded x264 i WebAssembly er langsommere end FFmpeg installeret på
  computeren. Regn med mindst lige så lang behandlingstid som videoens længde ved 720p. 480p og
  "Hurtigst" er markant hurtigere.
- **Hukommelse:** Browseren giver typisk wasm 2–4 GB. Inputfilerne fylder ikke i wasm-hukommelsen,
  men den færdige video skal kunne være der. Hvis eksporten fejler med en hukommelsesfejl, så
  eksportér én sektion ad gangen, eller vælg lavere opløsning eller kvalitet. Appen advarer ved
  store samlinger.
- **Tidszoner:** `creation_time` gemmes i UTC og vises i din lokale tid. Datoer i filnavne tolkes
  som lokal tid.
- Lukker eller genindlæser du fanen, mister du listen (filerne ligger kun i hukommelsen). Appen
  spørger, før fanen lukkes.
