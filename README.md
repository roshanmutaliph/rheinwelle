# Rheinwelle Köln Nord

Die App zeigt für jedes Schiff, das durch euer Revier **Niehler Hafen (km 695,8) – Mülheimer Brücke (km 691,9)** fährt:
- **wann** es dort ist,
- **wie hoch** seine Welle 30, 60 und 100 m neben der Bordwand wird,
- **wie schnell** die Welle läuft, also ob sie einen Pumpfoil trägt,
- **wie viel es geladen hat** (geschätzt aus dem Tiefgang).

Zusätzlich gibt es die Ansicht **„Welle am Spot“** für einen festen Punkt am Ufer.

Aufbau wie bei SessionSpot: Ein kleiner Server sammelt laufend die AIS-Funkdaten der Schiffe, holt den Pegel Köln und rechnet. Die Webseite fragt alle 10 Sekunden das Ergebnis ab.

```
AIS-Quelle ──► Server (Node.js) ──► /api/board ──► Webseite (Handy/Laptop)
                 ▲
PEGELONLINE ─────┘  (Pegel, Abfluss, Wassertemperatur Köln)
```

## Server auf einem Mac (empfohlen)

Ein alter Mac kann die App rund um die Uhr laufen lassen. Er sammelt dann jede Durchfahrt, auch wenn keiner die Seite offen hat, und alle nutzen dieselben Bewertungen.

**Einrichten:** Auf dem Mac das Terminal öffnen (Programme → Dienstprogramme → Terminal), diese Zeile einfügen und Enter drücken:

```
curl -fsSL https://raw.githubusercontent.com/roshanmutaliph/rheinwelle/main/mac/einrichten.sh | bash
```

Das Skript (`mac/einrichten.sh`) erledigt Folgendes:
- Es legt Node.js in `~/Rheinwelle/node` ab, ohne Admin-Rechte.
- Es lädt die App nach `~/Rheinwelle/app`.
- Es richtet einen Hintergrunddienst ein. Der startet beim Anmelden, startet nach einem Absturz neu und hält den Mac am Netzteil wach.

**Daten in Google Drive:** Ist „Google Drive für Desktop“ installiert und angemeldet, landen die Daten in `Meine Ablage/Rheinwelle`:

| Datei | Inhalt |
|---|---|
| `durchfahrten-2026.csv` | jede Durchfahrt durchs Revier: Datum, Uhrzeit, Schiff, Richtung, Typ, Beladung, Maße, Tiefgang, geschätzte Ladung, Tempo über Grund und durchs Wasser, Wellentempo, Welle bei 30 m, **Punkte 0–10** (eure Bewertung, sonst die Punkte der App, mit Angabe woher), Pegel. Wird bei jeder Bewertung neu geschrieben, damit auch spätere Bewertungen drinstehen. Lässt sich direkt in Google Sheets öffnen. |
| `durchfahrten-archiv.json` | alle Durchfahrten dauerhaft (Grundlage der Tabelle) |
| `bewertungen.csv` / `bewertungen.json` | alle Bewertungen |
| `schiffe.json` | Schiffsgedächtnis (Leer- und Volltiefgang je Schiff) |
| `passagen.json`, `vorhersagen.json`, `einstellungen.json` | Arbeitsdaten der App |

Darf der Hintergrunddienst nicht in Google Drive schreiben, legt die App die Daten vorübergehend in `~/Rheinwelle/daten` ab und meldet das. Abhilfe: Systemeinstellungen → Datenschutz & Sicherheit → Festplattenvollzugriff → `~/Rheinwelle/node/bin/node` hinzufügen.

**Update:** „Rheinwelle aktualisieren“ auf dem Schreibtisch doppelklicken. Die Daten bleiben erhalten.

**Damit der Server zuverlässig läuft:**
- Netzteil dranlassen und Deckel offen lassen.
- Automatische Anmeldung einschalten (Systemeinstellungen → Benutzer:innen & Gruppen). Bei aktivem FileVault geht das nicht. Dann muss man sich nach einem Neustart einmal anmelden.
- Protokoll: `~/Rheinwelle/logs/server.log`. Status: `http://localhost:8080/api/health`.

## Online ohne Server (GitHub Pages)

Die App gibt es in zwei Varianten mit derselben Oberfläche.

**1. Im Browser (GitHub Pages)**, zum Teilen mit Freunden: Der Ordner `docs/` ist eine fertige Webseite.
- Jedes Gerät holt sich die Schiffsdaten selbst live von Open Waters und den Pegel von PEGELONLINE. Gerechnet wird auf dem Gerät.
- Bewertungen, Spot und Schiffsgedächtnis speichert jeder in seinem eigenen Browser. Mit „Sicherung herunterladen / einspielen“ kann man Bewertungen austauschen.
- Die App sammelt nur, solange sie geöffnet ist. Beim Öffnen holt sie sich sofort ein Gesamtbild der Schiffe der letzten 30 Minuten.
- Zum Ausprobieren ohne echte Daten: Adresse mit `?demo` am Ende aufrufen.

*Einrichten:*
1. Repository auf GitHub anlegen und diesen Ordner hochladen.
2. Unter **Settings → Pages → Build and deployment** „Deploy from a branch“ wählen, dann Branch `main` und Ordner `/docs`.
3. Nach 1–2 Minuten ist die App unter `https://<benutzername>.github.io/<repository>/` erreichbar.

*Nach Änderungen am Code:* `npm install` (einmalig), dann `npm run build:web`, danach `docs/` hochladen.

Auf dem Handy: Seite öffnen, dann „Zum Startbildschirm hinzufügen“. So startet sie wie eine App.

**2. Mit eigenem Server (Node.js)**, wie unten beschrieben. Dieser sammelt rund um die Uhr Daten und lernt dadurch schneller.

## Schnellstart

1. **Node.js 22 oder neuer** installieren: https://nodejs.org (LTS-Version).
2. Ordner entpacken, im Terminal hineinwechseln und starten:
   ```
   node server.js
   ```
   Auf dem Mac geht auch ein Doppelklick auf **„Rheinwelle starten.command“**. Falls macOS beim ersten Mal warnt: Rechtsklick › Öffnen.
3. Im Browser **http://localhost:8080** öffnen.

Die App zeigt sofort echte Schiffe (über Open Waters AIS, siehe unten) und den echten Pegel Köln. Zum Ausprobieren ohne Internet gibt es den Demo-Modus mit simulierten Schiffen auf dem echten Rheinverlauf: `AIS_PROVIDER=demo node server.js`.

Auf dem Handy im selben WLAN: `http://<IP-des-Rechners>:8080`. Die IP steht auf dem Mac unter Systemeinstellungen › WLAN › Details.

## Echte Schiffsdaten

Die Quelle ist austauschbar und wird in `config.json` unter `"provider"` eingestellt. **Voreingestellt ist Open Waters AIS: Damit läuft die App sofort mit echten Schiffen, ohne Anmeldung.**

### Variante A: Open Waters AIS (voreingestellt, kostenlos für private Nutzung)

[Open Waters AIS](https://openwaters.io/ais/) ist ein offenes AIS-Netz und seit 2026 der Ersatz für das wegfallende aisstream.io. Die App verbindet sich mit dem Live-Stream für die Gegend um deinen Spot. Alle 10 Minuten holt sie außerdem das Gesamtbild, damit Name, Länge und Tiefgang sofort bekannt sind.

- **Ohne alles nutzbar:** Für das kleine Gebiet um Köln braucht es keinen Token.
- **Optional:** Einen kostenlosen persönlichen Token (ohne Konto) gibt es unter https://openwaters.io/ais/token/. Er gehört in `providers.openwaters.token` oder wird beim Start gesetzt: `OPENWATERS_TOKEN=… node server.js`.
- **Nutzung:** Private Nutzung ist frei, gewerbliche nur mit bezahltem Plan.
- **Geschwindigkeit:** Sie kommt direkt aus dem GPS an Bord des Schiffs (AIS „Fahrt über Grund“, auf 0,1 kn). Die App prüft sie zusätzlich an der Spur der letzten Minuten.
- **Aktualität:** Am 04.12.2026 waren die Rhein-Positionen meist zwischen wenigen Sekunden und etwa 5 Minuten alt. Die App rechnet mit dem echten Messzeitpunkt jeder Position, ältere Positionen verschieben die Vorhersage also nicht.
- **Achtung:** Am Rhein kam zuletzt etwa die Hälfte der Daten noch über aisstream.io, das am 31.12.2026 abschaltet. Danach bleibt das AISHub-Netz aus privaten Empfängern. Gut möglich, dass dann manche Schiffe seltener oder mit Lücken auftauchen. Abhilfe schafft Variante B, die du mit Open Waters kombinieren kannst.

### Variante B: Eigener AIS-Empfänger (unabhängig, kostenlos im Betrieb)

Frachtschiffe auf dem Rhein müssen AIS senden. Ein günstiger Empfänger in Rheinnähe hört sie mehrere Kilometer weit.

- **Hardware:** RTL-SDR-USB-Stick (z. B. RTL-SDR Blog V4, ca. 40 €) und eine UKW-Seefunkantenne (ca. 30–60 €). Die Antenne gehört möglichst hoch und mit freier Sicht zum Rhein. Den Stick kannst du an den Mac oder an einen Raspberry Pi anschließen.
- **Software:** [AIS-catcher](https://github.com/jvde-github/AIS-catcher) (kostenlos). Damit schickt sie die Daten an die App:
  ```
  AIS-catcher -u 127.0.0.1 10110
  ```
  Läuft die App auf einem anderen Rechner, gehört statt `127.0.0.1` dessen IP-Adresse hinein.
- In `config.json`: `"provider": "udp"`, dann `node server.js`.

Andere Empfänger, die NMEA-Daten (`!AIVDM…`) über UDP schicken, funktionieren genauso. Für Quellen über TCP: `"provider": "tcp"` sowie Host und Port unter `providers.tcp` eintragen.

Tipp: Wer seine Empfängerdaten zusätzlich an Open Waters oder AISHub weitergibt, verbessert die Rhein-Abdeckung für alle und bekommt dort erweiterten Zugang.

### Variante C: aisstream.io (nur noch bis 31.12.2026)

Nur möglich, wenn du schon einen Schlüssel hast:
```
AISSTREAM_API_KEY=dein-schlüssel AIS_PROVIDER=aisstream node server.js
```

### Variante D: Bezahlter Dienst

Kommerzielle AIS-Dienste wie VesselFinder, Datalastic oder MarineTraffic lassen sich als weitere Quelle in `src/providers.js` ergänzen. Sie müssen nur Nachrichten im selben Format an den Speicher geben.

## Wie gerechnet wird

**Zeitpunkt.** Jede Schiffsposition wird auf die Rhein-Achse projiziert. Die Achse stammt aus OpenStreetMap und liegt an den Pegeln Bonn und Düsseldorf auf 0,2 km genau beim offiziellen Rhein-km. Gerechnet wird mit **Bug und Heck**, nicht mit der AIS-Antenne: AIS meldet, wo die Antenne im Schiff sitzt (Abstand zu Bug, Heck, Backbord, Steuerbord). Die Strecke bis zum Spot wird durch die Geschwindigkeit der letzten Minuten geteilt (aus der Spur, nicht aus einem einzelnen Messwert).
- **Bugwellen** kommen kurz nach dem Bug an, weil sie schräg nach hinten auslaufen (19,5°, nahe der kritischen Geschwindigkeit breiter).
- Die **Heckwelle** rollt an, wenn das Heck auf deiner Höhe ist. Bei einem 110-m-Schiff mit 10 km/h liegen etwa 40 Sekunden zwischen beiden.

**Wellenhöhe.** Verfahren der Bundesanstalt für Wasserbau: *Grundlagen zur Bemessung von Böschungs- und Sohlensicherungen an Binnenwasserstraßen* (GBB 2010), Kapitel 5. Es ist an Naturmessungen an Rhein, Main, Elbe und Kanälen geeicht. Ein Schiff erzeugt zwei Wellensysteme.

**1. Heckwelle (Primärwellensystem)**

Das Schiff verdrängt Wasser, das an ihm vorbei nach hinten zurückströmt. Neben dem Schiff sinkt der Wasserspiegel ab (Absunk), am Heck springt er wieder hoch: die Heckquerwelle. Das ist die lange, schiebende Welle (Wellenlänge 30–60 m).

| Schritt | Formel | Herkunft |
|---|---|---|
| Einflussbreite | `b_E = 1,6 · (L + 1,75 · B)` | BAW |
| äquivalenter Kanal | `A` = benetzte Fläche des **echten Querprofils** im Band ±b_E/2 um das Schiff | Querprofil km 695 |
| Querschnittsverhältnis | `n = A / (B · T)` | T aus AIS-Tiefgang |
| kritische Geschwindigkeit | `v_krit = √(g·h_m) · (2·sin(arcsin(1 − 1/n)/3))^1,5` | Schijf, Kanaltheorie |
| Absunk, Rückströmung | Kontinuität `v_S·A = (v_S + v_r)·(A − A_M − b·Δh)` + Bernoulli, Beiwert `ξ = 1,4 − 0,4·v_S/v_krit` | GBB 5-21 … 5-25 |
| Heckwelle | `H_Heck ≈ C_H · Δh_Spot` mit `C_H` = 1,3 (T/h ≥ 0,7) … 1,5 (T/h ≤ 0,4) | GBB 5-29 |

Außerhalb der Einflussbreite klingt der Absunk mit Abstand^−½ ab. Schneller als 97 % von v_krit fährt kein Schiff, so wird auch gerechnet.

**2. Bugwellen (Sekundärwellensystem)**

```
H_Sek = A_W · f_cr · (v_S²/g)^(4/3) · u′^(−1/3)        (GBB 5-56)
```

| Größe | Bedeutung |
|---|---|
| `v_S` | Geschwindigkeit **durch das Wasser**: Bergfahrt = über Grund + Strömung, Talfahrt = über Grund − Strömung. Strömung = Abfluss Köln ÷ Querprofilfläche × 1,15 (Fahrrinne) |
| `A_W` | 0,25 Motorschiffe, Tanker, Fahrgastschiffe · 0,35 leere Schubverbände · bis 0,80 beladene mehrspurige Schubverbände und Sportboote |
| `f_cr` | 1,0 bis v_S/v_krit = 0,8, darüber steigend bis 1,7 (GBB 5-57) |
| `u′` | Abstand **Bordwand → Spot**. Die Schiffsmitte wird aus der Antennenlage berechnet: Bei Talfahrt liegt Steuerbord rechts, bei Bergfahrt links |

**3. Am Spot**

- Am Heck überlagern sich beide Systeme: `H = H_Heck + ½ · H_Sek` (GBB, auf der sicheren Seite).
- Im flachen Wasser steilen die Wellen auf: Bugwellen nach linearer Wellentheorie, die lange Heckwelle nach Green.
- Höher als 0,78 × Wassertiefe wird keine Welle, sie bricht vorher.

Daraus folgt, was Foiler aus Erfahrung kennen:
- **Bergfahrer nahe ihrer Grenzgeschwindigkeit** machen die besten Wellen, vor allem bei Niedrigwasser, weil dort v_krit sinkt.
- Schnelle Talfahrer machen oft erstaunlich kleine Wellen.

**Querprofil.** `data/querprofile.json` wurde aus der Inland ENC der WSV (via.bund.de, WMS-Abfrage im 5–20-m-Raster quer zum Fluss) ausgelesen.
- Gemessen: Uferlinien bei −200 m (Niehl) und +164 m (Stammheim), Fahrrinne von −70 bis +79 m, Tiefenzonen.
- Schematisiert: die Tiefen innerhalb der Zonen (Fahrrinnenmitte 3,6 m bei GlW).
- Der Pegel Köln wird live auf jede Tiefe aufgerechnet.

**Grenzen.** Das Verfahren ist für Uferbelastung gemacht. Nicht enthalten sind:
- Überlagerung zweier Schiffe
- Reflexion an Ufer und Hafeneinfahrt
- Wind
- Schiffe, die ihre Fahrspur ändern

Bei der Höhe ist mit ±40–50 % zu rechnen; eure Punkte-Bewertungen gleichen das für die Ankündigung aus. Die Ankunftszeit ist typischerweise auf ±1–3 Minuten genau, solange das Schiff sein Tempo hält.

## Mitsurfen im Revier

**Querprofile.** Für das Revier gibt es fünf Querprofile (km 692,6 · 693,3 · 694,0 · 694,7 · 695,2), ausgelesen aus der Inland ENC der WSV. Sie liegen in `data/querprofile.json`. Für jedes Schiff wird an allen fünf gerechnet:
- Es wird angenommen, dass das Schiff seine Lage in der Fahrrinne beibehält.
- Gerechnet wird auf der Seite, auf der mehr Wasser bis zum Ufer ist.
- Angezeigt wird der Mittelwert über das Revier und die Stelle mit der höchsten Welle.

**Wellentempo.** Entscheidend fürs Foilen ist das Tempo der Welle **gegenüber dem Wasser**, denn du treibst mit der Strömung mit:

| Welle | Tempo | Länge |
|---|---|---|
| Heckwelle (quer) | = Fahrt des Schiffs durchs Wasser | `2π·v²/g` |
| Bugwellen (schräg) | ≈ 0,82 × Fahrt durchs Wasser | `2π·(0,82·v)²/g` |

Daraus folgt: Ein Talfahrer mit 16 km/h über Grund fährt bei 4–5 km/h Strömung nur etwa 11 km/h durchs Wasser. Seine Wellen sind dann oft zu langsam für den Foil.

Deshalb zeigt die App **nur Bergfahrer**. Wer Talfahrer wieder sehen will, setzt in `config.json` den Eintrag `"directions": ["upstream", "downstream"]`.

**Bewertung „surfbar / gut / sehr gut“** kombiniert zwei Größen. Die Grenzen stehen in `config.json → wake`:
- **Höhe:** Mittel aus 30 und 60 m Abstand, ab 0,12 m zählt es, ab 0,30 m ist es gut.
- **Wellentempo:** ab 10 km/h trägt es, ab 13 km/h ist es gut.

**Zeitfenster.** Für jedes Schiff zeigt die App, wann der Bug ins Revier einfährt und wann das Heck es wieder verlässt. Bergfahrer kommen vom Niehler Hafen, Talfahrer von der Mülheimer Brücke.

**Abstand.** Die Heckwelle ist innerhalb der Einflussbreite (bei einem 110-m-Schiff etwa ±100 m) fast gleich hoch. Näher ranfahren bringt deshalb oft kaum mehr Höhe; die App weist darauf hin.

**Regeln.** § 6.17 der Rheinschifffahrtspolizeiverordnung verbietet, ohne Erlaubnis des Schiffsführers im Sogwasser mitzufahren. Außerdem müssen Wassersportler zu fahrenden Schiffen ausreichend Abstand halten. Die Rechnung beginnt deshalb erst bei 20–30 m Abstand zur Bordwand.

## Ladung

Tonnen oder Auslastung meldet AIS nicht. Die echten Ladungsdaten gehen über das Meldesystem BICS nur an die Behörden. Geschätzt wird aus dem AIS-Tiefgang:

```
Ladung ≈ Länge × Breite × (Tiefgang − Tiefgang leer) × 0,88 t/m³
Auslastung = (Tiefgang − leer) / (voll − leer)
```

- Leer- und Volltiefgang sind typische Werte nach Schiffslänge, für ein 110-m-Schiff 1,3 m und 3,3 m.
- **Schiffsgedächtnis** (`data/schiffe.json`): Die App merkt sich für jedes Schiff den kleinsten und größten Tiefgang, den es je gemeldet hat. Bei Stammgästen ersetzt das die typischen Werte.
- Der Tiefgang wird an Bord von Hand eingestellt. Werte unter 0,8 m oder über 4,5 m werden als Eingabefehler verworfen.
- Die Inland-AIS-Meldung „beladen/leer“ (Nachricht 8) kommt über Open Waters nicht an. Mit eigenem Empfänger wäre sie verfügbar.

Für die Welle zählt übrigens nicht die Tonnage, sondern der Tiefgang selbst. Er bestimmt, wie viel Querschnitt das Schiff ins Wasser drückt und wie nah es dem Grund kommt.

## Schiffe bewerten (0–10 Punkte)

Auf der Startseite stehen unter **Schiffe bewerten** alle Schiffe der letzten 3 Stunden. Bewertet wird mit einem Tipp: **0** = nichts, **10** = perfekt. Mit „ändern“ lässt sich eine Bewertung korrigieren.

Auf der Unterseite gibt es außerdem **„Tabelle herunterladen (48 h, mit Punkten)“**, dieselben Spalten wie die Drive-Tabelle. Schiffe aus Fahrtspuren bekommen dabei eine nachträgliche Wellen-Schätzung aus Tiefgang, Abmessungen und ihrer Fahrt über Grund im Revier.

Der große Knopf **„Schiffe der letzten 48 Stunden bewerten“** führt auf eine eigene Unterseite (`#bewerten`). Dort stehen alle Vorbeifahrten der letzten 48 Stunden, nach Tagen sortiert. Die Liste speist sich aus zwei Quellen:
- **Live:** Schiffe, die die App selbst durchs Revier fahren sah.
- **Nachgeladen:** Beim Öffnen der Unterseite fragt die App bei Open Waters, welche Schiffe gerade stromauf zwischen Köln und Mainz unterwegs sind oder liegen. Für bis zu 80 davon prüft sie (beim nächsten Öffnen die nächsten 80) die Fahrtspur der letzten 48 Stunden (`/v1/vessels/{mmsi}/track`). Führt die Spur durchs Revier, erscheint das Schiff in der Liste, auch wenn die App zu dem Zeitpunkt geschlossen war. Schiffe, die inzwischen weit weg sind (z. B. in den Main abgebogen und nicht mehr im Suchgebiet), findet sie so nicht.

Aus den Bewertungen entstehen die Punkte, mit denen kommende Schiffe angekündigt werden:
1. **Dieses Schiff wurde schon bewertet (★):** Sein Durchschnitt zählt am meisten.
2. **Ähnliche Schiffe** (gleiche Gruppe und Beladung) wurden bewertet: Ihr Durchschnitt zieht die Rechnung in seine Richtung. Bei wenigen Bewertungen ist der Effekt klein.
3. **Noch nichts bewertet:** Es zählt die Rechnung aus Wellenhöhe und Wellentempo, und zwar nach **Rang**: Jedes Schiff wird mit allen Schiffen der letzten 14 Tage verglichen (`src/scale.js`).

| Punkte | Schiff ist besser als … |
|---|---|
| 10 | 98,5 % aller Schiffe |
| 9 | 96 % |
| 8 | 90 % |
| 7 | 80 % |
| 6 | 65 % |
| 5 | die Hälfte (Durchschnitt) |
| 4 | 35 % |
| 3 | 20 % |
| 2 | 10 % |
| 1 | 4 % |

Bei 60–80 Bergfahrern am Tag bekommen so etwa die 3 besten eine 9 oder 10. Solange die App noch keine 40 Schiffe gesehen hat, ergänzt eine Startverteilung die eigenen Daten.

Die Bewertungen liegen im Browser (bzw. beim Server in `data/bewertungen.json`). Unter „Alle Bewertungen“ gibt es CSV-Export, Sicherung und Import, um Bewertungen von Freunden zu übernehmen.

## An deinen Spot anpassen

- **Spot setzen:** In der App unter der Karte auf **„Spot auf der Karte setzen“** tippen und dann auf die Stelle, an der du fährst. Gespeichert wird in `data/einstellungen.json`. Der voreingestellte Punkt liegt mitten in der Fahrrinne; für die Wellenhöhe zählt aber der Abstand Bordwand → du.
- Querprofile gibt es für Rhein-km 692–696. Für einen anderen Abschnitt braucht es neue Profile in `data/querprofile.json`.
- **`config.json → model.calibration`:** fester Zusatzfaktor auf alles, normalerweise 1.
- **`model.ratings`:** ab welcher Höhe eine Welle „brauchbar“, „gut“ usw. heißt.
- **`model.draughtEmpty_m` / `draughtLoaded_m`** (und `…Convoy_m`): Tiefgang leer und beladen, aus dem die Beladung geschätzt wird.

## Dateien

```
server.js                  Server (Node.js), liefert Oberfläche und /api aus
src/core.js                Kern ohne Server/Dateisystem – läuft im Server und im Browser
src/storage-node.js        Speicher als JSON-Dateien (Server)
web/app.js                 Browser-Version: Kern + localStorage, beantwortet /api im Browser
tools/build-web.mjs        baut docs/ für GitHub Pages
docs/                      fertige Webseite für GitHub Pages
config.json                alle Einstellungen
src/providers.js           Datenquellen: openwaters, demo, udp, tcp, aisstream
src/nmea.js                AIS-Decoder (Funksätze → Position, Name, Maße, Antennenlage, Tiefgang)
src/river.js               Rhein-Achse, Rhein-km, seitlicher Abstand
src/profile.js             Querprofil, Tiefen beim aktuellen Pegel
src/model.js               Wellen- und Zeitberechnung (BAW GBB 2010)
src/ratings.js             Schiffsbewertungen 0–10 und Punkte-Erwartung
src/pegel.js               Pegel Köln von PEGELONLINE
data/rhein.json            Rhein-Achse Bonn–Düsseldorf (© OpenStreetMap-Mitwirkende, ODbL)
data/querprofile.json      5 Querprofile im Revier (aus Inland ENC der WSV)
mac/einrichten.sh          Einrichtung als Server auf einem Mac (Node.js, Dienst, Google-Drive-Ordner)
src/passages.js            Durchfahrten der letzten 48 h (live + nachgeladen)
data/schiffe.json          Schiffsgedächtnis (entsteht automatisch)
src/shipmemory.js          Schiffsgedächtnis
data/logbuch.json          deine Einträge (entsteht beim ersten Eintrag)
public/index.html          Oberfläche
test/                      Tests: npm test
```

API: `GET /api/board`, `GET /api/profil`, `GET|POST /api/logbuch`, `DELETE /api/logbuch/<id>`, `GET /api/logbuch.csv`, `POST /api/spot`.

Wenn du die App ins Internet stellst (z. B. auf einem Server), schütze sie mit einem Passwort: Bewertungen und Spot sind ohne Anmeldung änderbar.

## Sicherheit

Die App ist ein Hilfsmittel, keine Freigabe. Die Berufsschifffahrt hat Vorrang. Halte Abstand zu fahrenden Schiffen und zum Fahrwasser, besonders bei Niedrigwasser und starker Strömung.
