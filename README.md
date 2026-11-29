# Darwinci

Ein browserbasiertes Gesellschaftsspiel für Zeichen-, Deduktions- und Hidden-Role-Runden. Der Node.js-Server liefert die Website aus, synchronisiert Spielereignisse über Socket.IO und persistiert Lobbyzustände in Neon Postgres.

## Lokal starten

1. Node.js 20 oder neuer installieren.
2. `npm install` ausführen.
3. `.env.example` zu `.env` kopieren und `DATABASE_URL` mit einer Neon-Postgres-Verbindung füllen. Ohne URL läuft die Entwicklung ersatzweise im Arbeitsspeicher.
4. Für Gemini-Wörter zusätzlich `GEMINI_API_KEY` in `.env` eintragen. `GEMINI_MODEL` ist optional; standardmäßig wird `gemini-3.5-flash-lite` verwendet.
5. `npm run dev` starten.
6. `http://localhost:3000` aufrufen.

## Funktionen

- Erstellen und Beitreten über Lobby-Code
- Ohne Mindest-Spieleranzahl startbar; Einspieler-Lobbies sind für Tests nutzbar
- Namen und optische Charakterauswahl
- Persistierte Spieler-Sitzung und automatischer Wiederbeitritt
- Host-konfigurierbare Rollenanzahl, Zeichenzeit, Einschränkungen, Wörter und Siegbedingung
- Live-Zeichenfläche mit synchronisierten Strichen
- Countdown-Anzeigen anhand einer regelmäßig synchronisierten Serverzeit, unabhängig von der Geräteuhr
- Einzelspieler-Testmodus auf der Startseite ohne Zeitlimit: Werkzeuge, echte Einschränkungen und Agentenfähigkeiten live ausprobieren
- Zeichenwerkzeuge für Freihand und Füllen; die Agentenfähigkeit Formenchaos ersetzt den Stift vorübergehend durch Linien, Ellipsen, Rechtecke, Dreiecke und Bögen
- Serverseitig erzwungene Einschränkungen wie Werkzeugkontingente, begrenzte Tinte, gepunktete Linien, dicke Pinsel und symmetrisches Zeichnen
- Zufällig verteilte Formen-Kombinationen mit in der Lobby einstellbarer Mindest- und Höchstzahl (standardmäßig 5 bis 12)
- Harte Modi wie ein einziger Strich ohne Absetzen, gespiegelte Steuerung, Blindzeichnung und verkürzte Zeichenzeit
- Geheime Rollen, individuelle Antworten, offene Sabotage und abgestimmtes Ausscheiden
- Wortauflösung nach jedem Zeichenzug sowie klassische oder temporäre Ausscheidungsregeln
- Mobile Layout
- Herauslösen aus einer Lobby und automatische Host-Übergabe
- Automatisches Punkte-Soll: 4 Punkte bei bis zu 4 Spielern, danach etwa ein weiterer Punkt pro zwei weitere Spieler

Ein Bogen entsteht als Halbkreis zwischen Anfangs- und Endpunkt; die Ziehrichtung bestimmt seine Seite. Bei symmetrischem Zeichnen sieht nur die zeichnende Person eine gestrichelte Mittellinie. Begrenzte Tinte wird beim Rückgängigmachen oder Leeren wieder gutgeschrieben. Zitterhand wirkt nur auf Freihand und bleibt für einen späteren Zug verfügbar, wenn gerade kein Freihand möglich ist.

Der Spiegeltrick kann während symmetrischen Zeichnens nicht eingesetzt werden und bleibt für einen späteren Zug verfügbar.

Für jeden Zeichenzug werden einzelne Einschränkungen zufällig aus demselben Pool kombiniert. Der Schwierigkeitsgrad bestimmt nur ihre Anzahl: Standardmäßig sind es bei Sanft 1–3, bei Mittel 2–4 und bei Fies 3–5. Der Host kann für jeden Grad in der Lobby eigene Mindest- und Höchstwerte einstellen. Der Tintenvorrat wird, falls gewählt, zufällig auf 2,5 oder 4 festgelegt.

Agenten erhalten pro Runde zusätzlich zu ihrer Zeichen-Fähigkeit eine zufällige Spieler-Fähigkeit. Sie können damit einmal einen aktiven Spieler außer sich selbst und dem Zeichner auswählen, auch einen anderen Agenten. Nebelwand, Tunnelblick, Kurzsichtigkeit, Pixelchaos oder Flackerlicht verändern nur die Ansicht des ausgewählten Spielers. Der Effekt bleibt bis zur Wortauflösung bestehen und kann im Testmodus auf der eigenen Zeichenfläche ausprobiert werden. Gibt es gerade kein gültiges Ziel, bleibt die Fähigkeit für einen späteren Zug verfügbar.

Tunnelblick kann auch als Zeichen-Fähigkeit den Zeichner treffen; sein sichtbarer Bereich ist größer als bei ratenden Spielern. Bei Flackerlicht ist die Zeichnung alle sechs Sekunden für 150 Millisekunden sichtbar.

Der Farbeimer füllt eine zusammenhängende Fläche und kann durch eine Einschränkung verboten sein. Formenchaos lässt den Farbeimer verfügbar, sofern er nicht verboten ist. Das Formen-Kontingent wird beim Aktivieren zufällig gewählt und auf die verschiedenen Formen verteilt; Rückgängig und Leeren geben Formen zurück.

Im Testmodus stehen unter „Alle Werkzeuge frei“ auch alle Formen ohne Kontingent zur Verfügung. Einzelne Einschränkungen und die bisherigen Kombinationen lassen sich auswählen; Fähigkeiten lassen sich ein- und ausschalten. Der Zeitdieb ist dort nicht verfügbar, da kein Countdown läuft; im normalen Spiel zieht er 20 Sekunden ab. Mit „Zeichenfläche zurücksetzen“ lässt sich auch bei verbotener Korrektur neu anfangen.

Während jedes Zeichenzugs geben alle aktiven Spieler außer dem Zeichner eine eigene Antwort ab; auch Agenten antworten. Im Einspieler-Spiel antwortet der Zeichner selbst. Der Zug endet automatisch, sobald alle geantwortet haben oder die Zeichenzeit abgelaufen ist. Fehlende Antworten, auch bei getrennten Spielern, zählen als falsch. Nur wenn alle Antworten richtig sind, erhält die Crew einen Punkt. Danach werden das Wort und alle Antworten aufgedeckt; nach kurzer Zeit beginnt automatisch der nächste Zeichenzug oder die Abstimmung. Agenten erhalten erst zu Beginn der nächsten vollständigen Runde neue Fähigkeiten. Erreicht die Crew das Punkteziel, gewinnt sie sofort; die Zielzahl wird beim Start anhand der gesamten Teilnehmerzahl festgelegt und sinkt nicht durch Ausscheiden.

Ältere gespeicherte Spielstände werden beim nächsten Zugriff auf die neue Wortauflösung umgestellt; bereits abgeschlossene gemeinsame Antworten behalten ihre bisherige Wertung. Eine alte Antwortphase wird mit den vorhandenen Antworten und einem neuen Zeichen-Countdown fortgesetzt.

Die Abstimmung dauert höchstens 60 Sekunden und endet früher, sobald alle aktiven Spieler abgestimmt haben. Alle Spieler werden angezeigt; eigene Stimmen sind nicht möglich. Die Charaktere der Abstimmenden erscheinen sofort bei ihrer gewählten Person oder bei „Überspringen“. Wer die meisten Stimmen hat, scheidet aus; erhält Überspringen mindestens so viele Stimmen wie jede Person, wird niemand entfernt. Bei Gleichstand zwischen Personen oder ohne Stimmen scheidet ebenfalls niemand aus. Nach einer eindeutigen Rauswahl wird die betroffene Person mit Name und Charakter kurz für alle angezeigt. Im Aussetzen-Modus weist die Anzeige darauf hin, dass sie nur die nächste Runde aussetzt.

## Auf Render über GitHub

1. Dieses Verzeichnis als GitHub-Repository veröffentlichen.
2. In Neon eine Postgres-Datenbank erstellen.
3. Auf Render **New → Blueprint** wählen, das GitHub-Repository verbinden und `render.yaml` nutzen. Der Blueprint setzt Region **Frankfurt** und Servicename `darwinci`.
4. Im Render-Dienst `DATABASE_URL` auf die von Neon angegebene Verbindungs-URL setzen und für Gemini `GEMINI_API_KEY` als geheime Umgebungsvariable hinzufügen.
5. Deploy starten. `/health` dient als Health-Check.

Der Blueprint strebt nach erfolgreichem Deployment die URL `https://darwinci.onrender.com` an. Die Tabelle wird beim ersten Serverstart automatisch angelegt. Der Free-Tier-Standby von Render ist unproblematisch, solange Neon die persistenten Lobbydaten enthält. Offene Voice-Chats werden von einem externen Dienst wie Discord verwaltet; die Seite liefert bewusst keine Audioübertragung.

Die Begriffe werden für jeden Zeichenzug von Gemini erzeugt. In der Lobby kann optional ein Wunschthema eingetragen werden; ohne Thema werden verschiedene Themen verwendet. Das Thema und bereits generierte Begriffe werden an Google gesendet; im kostenlosen Gemini-Tarif kann Google diese Daten zur Produktverbesserung verwenden. Bei Fehlern oder ausgeschöpftem Limit kann der Host die Generierung erneut versuchen. Für ein normales Spiel ist ein Gemini-Schlüssel erforderlich; der Zeichen-Testmodus benötigt keinen.

Gemini soll ausschließlich deutsche, konkrete, kurze und zeichnbare Begriffe ohne Sonderzeichen vorschlagen; daraus wird zufällig ein neuer Begriff ausgewählt. Schreibvarianten bereits verwendeter Wörter werden ausgeschlossen. Die letzten 100 Begriffe bleiben auch beim Neustart eines Spiels in derselben Lobby gespeichert. Die KI kann trotz dieser Vorgaben fremdsprachige, ungeeignete oder nicht zum Thema passende Begriffe liefern; Wiederholungen zwischen unterschiedlichen Lobbys sind nicht ausgeschlossen.

## Hinweis zu Sicherheitsgrenzen

Der Spielerzugriff basiert auf einem zufälligen, lokal gespeicherten Sitzungstoken. Für ein öffentliches Turnier oder große fremde Gruppen sollten zusätzlich Ratenbegrenzung, CAPTCHA, Benutzerkonten und regelmäßige Lobby-Bereinigung ergänzt werden.
#   D a r w i n c i  
 