# GBI Live-Übersetzer

Web-App für Vorträge: Der Referent spricht Deutsch, die Zuhörer scannen einen QR-Code und lesen den Vortrag live in ihrer Sprache mit. Auf Wunsch hören sie ihn auch über Kopfhörer. Fragen stellen sie in ihrer eigenen Sprache, per Tastatur oder Diktat. Die KI übersetzt die Fragen ins Deutsche, bündelt sie zu Themen und bereitet Antwortvorschläge für den Fragenteil vor.

Erster Einsatz: KI-Vortrag am 27.01.2027, Prototyp-Test am 14.12.2026.

## So funktioniert es

| Ansicht | Adresse | Gerät |
| --- | --- | --- |
| Zuhörer | `/` (Ziel des QR-Codes) | Handy der Studierenden, ohne App oder Konto |
| Referent | `/referent` (mit PIN) | Laptop des Referenten mit Mikrofon |

- **Übersetzung:** Azure Speech (TranslationRecognizer) im Browser des Referenten. Grundsätzlich wird ins Englische, Französische und Spanische übersetzt. Wählt jemand im Publikum eine weitere Sprache, kommt sie automatisch dazu.
- **Sprachausgabe:** Azure Neural TTS. Jeder Abschnitt wird je Sprache nur einmal auf dem Server erzeugt und an alle Zuhörer dieser Sprache verteilt. Ein Abschnitt endet nach etwa 0,7 Sekunden Sprechpause.
- **Fragen:** Das Diktat läuft über Azure Speech auf dem Handy. Übersetzung und Clustering übernimmt Azure OpenAI.
- **Datenschutz:** Es werden keine Namen und keine Tonaufnahmen gespeichert. Mitschrift und Fragen liegen nur im Arbeitsspeicher des Servers und sind nach einem Neustart oder nach „Alles zurücksetzen“ weg. Über „Export“ können Sie sie vorher sichern.

## Einrichtung in Azure (einmalig)

### 1. Speech-Ressource
Die vorhandene Speech-Ressource öffnen, unter **Schlüssel und Endpunkt** „Schlüssel 1“ und die Region (`germanywestcentral`) notieren.

### 2. Azure OpenAI
1. Im Azure-Portal eine Ressource **Azure OpenAI** anlegen. Region in der EU, z. B. Sweden Central oder West Europe.
2. Im Azure AI Foundry ein Modell bereitstellen, z. B. `gpt-4.1-mini` oder `gpt-4o-mini`, möglichst mit Bereitstellungstyp „Data Zone Standard (EU)“. Den **Namen der Bereitstellung** notieren.
3. Den Endpunkt (`https://<name>.openai.azure.com`) und den Schlüssel notieren.

### 3. Web-App (App Service)
1. **App Service → Erstellen → Web-App**: Veröffentlichen „Code“, Runtime **Node 22 LTS**, Betriebssystem **Linux**, Region **Germany West Central**, Tarif **B1** (reicht für 30 bis 100 Zuhörer; nach dem Vortrag kann die App gestoppt oder gelöscht werden).
2. **Einstellungen → Konfiguration → Allgemeine Einstellungen:** **WebSockets: Ein**, **Always On: Ein**, Startbefehl `npm start`.
3. **Einstellungen → Umgebungsvariablen** (App-Einstellungen):

| Name | Wert |
| --- | --- |
| `SPEECH_KEY` | Schlüssel der Speech-Ressource |
| `SPEECH_REGION` | `germanywestcentral` |
| `AOAI_ENDPOINT` | z. B. `https://gbi-openai.openai.azure.com` |
| `AOAI_KEY` | Schlüssel von Azure OpenAI |
| `AOAI_DEPLOYMENT` | Name der Modell-Bereitstellung |
| `PRESENTER_PIN` | frei gewählte PIN für die Referentenansicht (mind. 6 Ziffern) |
| `TALK_TITLE` | Titel, der oben angezeigt wird, z. B. `KI im Ingenieurwesen` |
| `SCM_DO_BUILD_DURING_DEPLOYMENT` | `true` |

4. **Bereitstellungscenter:** Quelle **GitHub**, Repository `aza9380/gbi-live-translator`, Branch `main`. Azure legt einen GitHub-Workflow an. Danach wird jede Änderung automatisch veröffentlicht.

Schlüssel gehören nur in die App-Einstellungen, nie in den Code und nie in einen Chat.

### 4. Prüfen
- `https://<app-name>.azurewebsites.net/api/health` zeigt, ob Speech, OpenAI und PIN gesetzt sind.
- `https://<app-name>.azurewebsites.net/referent` öffnen, PIN eingeben, „Übersetzung starten“ und das Mikrofon freigeben.
- Mit dem Handy den QR-Code scannen, Sprache wählen, „Vorlesen“ antippen.

## Ablauf am Vortragstag
1. Laptop mit gutem Mikrofon (Headset oder Ansteckmikrofon), Chrome oder Edge, `/referent` öffnen.
2. QR-Code als Bild in die PPT übernehmen oder mit „QR groß anzeigen“ projizieren.
3. „Übersetzung starten“, bewusst kurze Pausen nach Sinnabschnitten.
4. Im Fragenteil: „KI: Fragen bündeln“, Cluster nacheinander beantworten und abhaken. Die Fragesteller sehen auf dem Handy, dass ihre Frage beantwortet wurde.
5. Am Ende „Export“, danach „Alles zurücksetzen“.

## Lokal starten (für Entwickler)
```
npm install
SPEECH_KEY=… SPEECH_REGION=westeurope PRESENTER_PIN=123456 npm start
```
Dann `http://localhost:8080` (Zuhörer) und `http://localhost:8080/referent` öffnen. Für das Mikrofon auf dem Handy ist HTTPS nötig, lokal klappt das nur am selben Rechner.

## Aufbau
- `server.js`: Express, WebSocket-Verteilung, Speech-Token, Sprachausgabe, Azure OpenAI
- `public/index.html`, `public/listener.js`: Zuhöreransicht
- `public/referent.html`, `public/referent.js`: Referentenansicht mit QR-Code, Mitschrift und Fragenwand
- `public/style.css`: GBI-CI (Anthrazit/Weiß, Rot #CD0E2E als Akzent, eckig)

## Einstellungen & Kosten
In der Referentenansicht oben rechts „⚙ Einstellungen & Kosten“:
- Verbrauch je Monat (Mikrofonzeit, vorgelesene Zeichen, Diktat, KI-Token), gemessen von der App selbst und dauerhaft unter `/home/data/usage.json` auf dem App Service gespeichert
- geschätzte Kosten mit anpassbaren Listenpreisen in € (werden im Browser gespeichert)
- Hochrechnung für einen Vortrag (Dauer, Sprachen, Fragen)
- Link zur Kostenanalyse im Azure-Portal mit den tatsächlichen Beträgen
