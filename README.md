# Heddle für VS Code

<p align="center"><img src="media/heddle-logo.png" width="360" alt="heddle: türkiser Pixel-Planet mit Bernstein-Monden"></p>

Tickets, Board und Posteingang der Heddle-Fabric in VS Code. Die Erweiterung
ist eine zweite Ansichtsschicht auf den bestehenden `heddle`-Vertrag: sie liest
und schreibt ausschließlich über die CLI, nie über `sqlite3` oder eine eigene
Datenbankverbindung. Damit läuft sie auch in Remote-Fenstern und unter Windows.

## Was die Erweiterung kann

- **Posteingang** in der Seitenleiste: Prüfungen, Fragen, Aufmerksamkeit,
  Entscheidungen, Lehren und Freigaben, jeweils mit Badge.
- **Tickets** in der Seitenleiste, gruppiert nach Status, mit Fabric-, Team-,
  Repo- und Textfilter.
- **Board** als Webview: fünf Spalten von Entwurf bis Fertig, optional
  „Verworfen“; Filtern ohne Roundtrip.
- **Ticket-Detail** als Webview: Verlauf mit Kommentaren und Wecken, Body
  bearbeiten, Status, Zuständig, Repo, Basis, Blockaden, Checks, Urteil,
  Liegezeiten, Sessions und Anhänge.
- **Änderungen und Abnahme**: Diff mit Dateien, Commits und Nachweisen;
  „Abnehmen“ wird erst nach dem Ansehen der Änderungen für den aktuellen HEAD
  aktiv. Ebenso Zurückweisen mit Feedback und Verwerfen mit Grund.
- **Abnahmekriterien mit Belegen** im Ticket-Detail (heddle mit
  `heddle criterion`): je Kriterium Zustand (erfüllt, offen, verfehlt,
  veraltet) und Beleg aus `heddle show --json` (`evidence`), „Bestätigen“ mit
  Notiz für manuelle Kriterien, Anlegen in Entwurf und Geplant (Schritt aus
  `.fabric/pipeline.json` oder manuell). Sind Kriterien offen, fragt
  „Abnehmen“ nach einem Grund und ruft `heddle accept --force --reason`.
- **Neues Ticket** als Webview: Satz, Vorlage oder GitHub-Issue, Repo-Auswahl
  und die Option, den Orchestrator sofort ausformulieren zu lassen.
- **Prüfen, Verteilen, Wecken, Worktree/Repo öffnen** über Panel und
  Kontextmenü.

## Screenshots

Die Bilder zeigen eine Demo mit synthetischen Daten. Das Skript legt dafür ein
temporäres `HEDDLE_HOME` und das Demo-Repo `/tmp/heddle-demo/aurora-web` an; das
echte `~/.local/share/heddle` bleibt unberührt.

**Seitenleiste** – Posteingang und Tickets als Baumansichten. Prüfungen, Fragen
und Entscheidungen stehen oben, die Tickets sind nach Status gruppiert.

![Heddle-Seitenleiste mit Posteingang und Tickets](docs/screenshots/seitenleiste.png)

**Board** – fünf Spalten von Entwurf bis Fertig, Filter für Fabric, Team und
Repo, Karten mit Zuständigem, Checks und Urteil.

![Heddle-Board mit Tickets in allen Spalten](docs/screenshots/board.png)

**Ticket in Prüfung** – Änderungen mit Dateien und Commits, Checks und Urteil;
die Abnahme wird erst nach dem Ansehen des Diffs für den aktuellen HEAD aktiv.

![Ticket in Prüfung mit Änderungen und Aktionen](docs/screenshots/ticket-pruefung.png)

**Neues Ticket** – Satz, Vorlage oder GitHub-Issue, Repo-Auswahl und die Option,
den Orchestrator sofort ausformulieren zu lassen.

![Neues-Ticket-Panel mit Satz, Repo und Vorlagen](docs/screenshots/neues-ticket.png)

Neu erzeugen lassen sich die Bilder mit:

```sh
npm run screenshots
```

Das Skript startet ein echtes VS Code über `@vscode/test-electron`, öffnet die
Ansichten und nimmt sie über das Chrome DevTools Protocol auf. Es braucht keine
Bildschirmaufnahme-Berechtigung und funktioniert auch unter `xvfb`. Voraussetzung
ist ein heddle-Binary wie bei den Integrationstests (`HEDDLE_TEST_BINARY` oder
`../heddle/bin/heddle`).

## Videos

Die kurzen Aufnahmen (rund 10 Sekunden) zeigen dieselben Abläufe in Bewegung.
Sie entstehen wie die Screenshots in einem echten VS Code mit synthetischen
Daten. Neben dem eingebetteten WebP liegt jeweils eine MP4-Datei (H.264) zum
Herunterladen.

**Vom Board ins Ticket bis zur Abnahme** – Karte „Ladezustand im Dashboard“
öffnen, Änderungen ansehen; erst danach wird „Abnehmen“ aktiv.

![Board, Ticket und freigeschaltete Abnahme](docs/videos/board-ticket.webp)

[MP4 herunterladen](docs/videos/board-ticket.mp4)

**Kommentar tippen** – Kommentar im Verlauf schreiben und senden.

![Kommentar im Ticket tippen und senden](docs/videos/kommentar.webp)

[MP4 herunterladen](docs/videos/kommentar.mp4)

**Neues Ticket** – Satz eingeben, anlegen; das Ticket erscheint danach im Board
und in der Seitenleiste.

![Neues Ticket anlegen und im Board wiederfinden](docs/videos/neues-ticket.webp)

[MP4 herunterladen](docs/videos/neues-ticket.mp4)

Neu erzeugen lassen sich die Videos mit Docker (Image
`jrottenberg/ffmpeg:6.0-alpine`):

```sh
npm run videos
```

Das Skript nimmt die Flows über CDP als Einzelbilder auf und wandelt sie mit
ffmpeg in Docker zu animiertem WebP und MP4. Auch dabei bleiben das echte
`~/.local/share/heddle` und `~/.local/bin/heddle` unberührt.

## Voraussetzungen

- VS Code ≥ 1.90.
- Eine `heddle`-CLI mit dem Befehl `events` (die nächste Veröffentlichung nach
  v0.5.1 wird hier als v0.5.2 angenommen). Fehlt `events`, bleiben Verlauf und
  entschiedene Karten aus; die Erweiterung zeigt einmalig einen Hinweis, alles
  andere bleibt bedienbar.
- Für Lesen, Kommentieren, Status, Prüfen und Abnehmen ist Herdr **nicht**
  nötig. `dispatch` und `wake` brauchen einen laufenden Herdr-Core, weil die CLI
  dort Sessions startet.

## Installation

Die Auslieferung ist eine `.vsix`; ein Marketplace-Eintrag ist nicht Teil
dieses Projekts.

```sh
npm ci
npm run package
code --install-extension heddle-vscode-0.1.0.vsix
```

## Einstellungen

| Einstellung | Standard | Bedeutung |
|---|---|---|
| `heddle.binary` | `""` | Pfad zur heddle-CLI. Leer: `PATH`, dann `~/.local/bin/heddle`, `/usr/local/bin/heddle`, `/opt/homebrew/bin/heddle`, `/usr/bin/heddle` (Windows: `%LOCALAPPDATA%\Programs\heddle\heddle.exe`). |
| `heddle.actor` | `"mensch"` | Akteur für Schreibaktionen. |
| `heddle.pollInterval` | `5000` | Rückfall-Prüfung der Datenbank in Millisekunden, falls `fs.watch` nichts meldet. |
| `heddle.doneLimit` | `20` | Höchstens so viele fertige Tickets im Board. |

Die Datenbank wird über `HEDDLE_HOME` gefunden, das die CLI über
`heddle config show --json` meldet.

## Datenzugriff

Gelesen wird über `heddle list`, `inbox`, `roster`, `events`, `show`, `diff`,
`template list` und `issue list`; geschrieben über `new`, `comment`, `edit`,
`status`, `assign`, `link`, `dispatch`, `verify`, `accept`, `reject`, `drop`,
`wake`, `attach`, `decide` und `lesson`. Die Erweiterung öffnet die Datenbank
nie selbst und legt keine eigenen Daten außer dem Webview-Entwurf an.

## Entwicklung

```sh
npm ci
npm run build
```

Danach in VS Code F5 drücken („Extension Development Host“). `npm run watch`
baut im Hintergrund neu. Die Bundles liegen unter `dist/`, die Quellen unter
`src/`; die Webviews sind eigenständige IIFE-Bundles ohne Netzwerkzugriff.

## Prüfung

```sh
npm run check    # tsc ohne Ausgabe
npm test         # Modell-, CLI-, HTML- und Panel-Logik
npm run build
npm run package  # schreibt heddle-vscode-0.1.0.vsix
```

Die CI (`.github/workflows/ci.yml`) führt dieselben Schritte auf Ubuntu, macOS
und Windows aus; ein Tag `v*` erzeugt zusätzlich einen Release mit der `.vsix`.

### Integrationstests

`npm run test:integration` startet ein echtes VS Code (`@vscode/test-electron`
lädt es beim ersten Lauf herunter). Der Runner legt vorher ein Wegwerf-Repo und
ein temporäres `HEDDLE_HOME` an, seedet Roster, Tickets, Review- und
Inbox-Einträge über die heddle-CLI und setzt `heddle.binary` im Test-Workspace.
Danach prüft die Suite Aktivierung, beide TreeViews, Board-, Ticket- und
Neues-Ticket-Panel, den Schreibpfad über das Ticket-Panel sowie den Watcher
nach einem externen `heddle comment`.

Voraussetzung ist ein heddle-Binary mit `events`:

```sh
cd ../heddle
mkdir -p bin
go build -o bin/heddle ./cmd/heddle
cd ../heddle-vscode
npm run test:integration
```

`HEDDLE_TEST_BINARY` überschreibt den Pfad; `HEDDLE_TEST_KEEP=1` behält das
temporäre Home. Die CI baut heddle aus `thilob97/heddle` und startet die Suite
unter Linux mit `xvfb-run`.

Für Handprüfungen niemals die echte Datenbank beschreiben: `HEDDLE_HOME` auf
ein temporäres Verzeichnis setzen und ein Wegwerf-Repo anlegen.
