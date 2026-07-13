# bedrock-lan-bridge

Macht einen entfernten **Minecraft Bedrock**-Server auf Handys, Nintendo Switch, Xbox und PlayStation als **LAN-Welt** sichtbar. Kein Konto, keine App, keine Portfreigabe am Router. Auf der Synology NAS in unter einer Minute eingerichtet.

---

## Für End-User: So einfach ist es

Sobald das Image auf Docker Hub liegt, brauchen deine User **nur diese eine Zeile** (SSH auf die NAS oder Terminal auf dem PC):

```bash
docker run -d --restart unless-stopped --network host \
  -e TARGET_IP=192.168.1.100 \
  --name bedrock-lan-bridge \
  DEIN_DOCKERHUB_USER/bedrock-lan-bridge:latest
```

Nur `TARGET_IP` durch die IP des echten Bedrock-Servers ersetzen – fertig. Handy/Konsole öffnen, Minecraft starten, LAN-Tab – Welt ist da.

**Über die Synology-GUI (Container-Manager, DSM 7.2+):**

1. Container-Manager öffnen → **Registrierung** → nach `DEIN_DOCKERHUB_USER/bedrock-lan-bridge` suchen → **Herunterladen** (Tag: `latest`).
2. **Image** → auf das Image doppelklicken → **Ausführen**.
3. Container-Name egal, dann **weiter**.
4. Bei „Netzwerk": **„Dasselbe Netzwerk wie Docker Host verwenden"** anhaken.
5. Bei „Umgebung" eine Variable hinzufügen: `TARGET_IP` = IP des Bedrock-Servers.
6. Zusammenfassung → **Fertig**.

Kein Compose-Projekt, kein `.env`, keine Ports mappen – nichts.

---

## Was das Ding macht

Bedrock-Clients (Handy, Switch, Xbox, PS) suchen LAN-Welten **ausschließlich auf UDP 19132**. Wenn dein Bedrock-Server nicht im gleichen Subnetz steht (oder gar nicht mal ein Server, sondern ein Realm ist), sehen die Geräte ihn nicht.

Die Bridge macht drei Dinge parallel:

1. Sie **lauscht auf 19132** und antwortet Clients, die im LAN pingen.
2. Sie **schreit im Sekundentakt** an alle Broadcast-Adressen im LAN „hier bin ich, spielt bei mir mit" – auch das an Port 19132.
3. Sie **leitet UDP-Pakete** transparent zum echten Server weiter (`TARGET_IP:TARGET_PORT`), sodass die Verbindung durchgeht.

## Autonome Port-Logik (wichtig, wenn schon ein Bedrock-Server auf der NAS läuft)

Bedrock-Discovery kennt nur einen Port: **19132**. Handy/Konsole hören auf keinem anderen. Wir dürfen also nicht einfach woanders lauschen. Trotzdem funktioniert die Bridge, selbst wenn auf der NAS bereits ein Bedrock-Server 19132 belegt:

| Schritt | Was passiert |
|--------:|--------------|
| 1 | Bridge versucht `UDP :19132` zu binden. |
| 2 | Klappt es → alles läuft normal. Log: `OK  UDP gebunden auf 0.0.0.0:19132 (PRIMARY)`. |
| 3 | Ist 19132 belegt → automatischer Fallback auf **19150**. Log: `WARN Port 19132 belegt … Weiche auf Fallback-Port 19150 aus`. |
| 4 | **Unabhängig davon** sendet ein zweiter Socket im 1-Sekunden-Takt Pong-Broadcasts **an 255.255.255.255:19132** (und alle Subnetz-Broadcasts). Im Broadcast steckt unser tatsächlicher Port. |
| 5 | Handy/Konsole empfangen den Broadcast auf 19132, tragen die Welt in die LAN-Liste ein und verbinden sich transparent auf 19150. |

Ergebnis: **Discovery-Port ist immer 19132**, der zweite Bedrock-Server läuft unbehelligt weiter, und beide Welten stehen nebeneinander in der LAN-Liste.

## Umgebungsvariablen

| Variable | Default | Beschreibung |
|----------|---------|--------------|
| `TARGET_IP` | `127.0.0.1` | **Pflicht.** IP des echten Bedrock-Servers |
| `TARGET_PORT` | `19132` | Port des echten Servers |
| `PRIMARY_PORT` | `19132` | Bevorzugter Listen-Port (Discovery) |
| `FALLBACK_PORT` | `19150` | Ausweich-Port falls Primary belegt |
| `MOTD` / `SUB_MOTD` | `LAN Bridge` / `Bedrock` | Namen in der LAN-Liste |
| `ANNOUNCE_MS` | `1000` | Broadcast-Intervall (ms) |

## Warum `--network host`?

Docker-Bridge-Netzwerk NAT-tet UDP-Broadcasts weg – Handys sähen die Welt nicht. `host` legt den Container direkt auf den Netzwerk-Stack der NAS. Nichts konfigurieren, alles funktioniert.

---

## Für dich (Entwickler): Image bauen und auf Docker Hub veröffentlichen

### Einmalige Einrichtung

1. Repo bei GitHub anlegen (z. B. `console/bedrock-lan-bridge`) und Dateien pushen.
2. Docker-Hub-Account → **Account Settings → Security → New Access Token** (Read/Write). Token kopieren.
3. Im GitHub-Repo: **Settings → Secrets and variables → Actions → New repository secret** anlegen:
   - `DOCKERHUB_USERNAME` = dein Docker-Hub-Name
   - `DOCKERHUB_TOKEN` = das Token
4. Auf Docker Hub das Repository `bedrock-lan-bridge` anlegen (öffentlich).

### Ab jetzt automatisch

Bei jedem Push auf `main` baut GitHub Actions das Image für **amd64 + arm64 + armv7** und pusht es als `:latest`. Ein Git-Tag `v1.0.0` erzeugt zusätzlich `:1.0.0` und `:1.0`. Kein manuelles `docker build`, kein `docker push`.

```bash
git tag v1.0.0
git push origin v1.0.0
```

### Lokal testen ohne Docker Hub

```bash
docker build -t bedrock-lan-bridge:dev .
docker run --rm --network host -e TARGET_IP=192.168.1.100 bedrock-lan-bridge:dev
```

## Repo-Struktur

```
.
├── index.js                     # Bridge-Logik (UDP-Discovery + Proxy + Fallback)
├── package.json
├── Dockerfile                   # multi-arch, non-root
├── .dockerignore
├── docker-compose.yml           # optional, host networking, plug-and-play
├── docker-compose.macvlan.yml   # optional, fuer eigene LAN-IP
├── .env.example
├── .github/workflows/
│   └── docker-publish.yml       # auto-build & push auf Docker Hub
├── .gitignore
├── LICENSE
└── README.md
```

Compose-Dateien sind für User, die lieber ein Compose-File haben. **Für den 99%-Fall reicht der `docker run`-Einzeiler oben**.

## Lizenz

MIT – siehe [LICENSE](LICENSE).
