# Chrome Web Store – Eintrag für „Don't Miss a Thing"

Alles, was im Developer Dashboard (https://chrome.google.com/webstore/devconsole) eingetragen werden muss. Einfach Abschnitt für Abschnitt kopieren.

- **Paket (ZIP):** `wxt-dev-wxt/dist/dont-miss-a-thing-5.0.0-chrome.zip` (auch im GitHub-Release v5.0.0)
- **Bilder:** `store/screenshot-1-1280x800.png`, `store/screenshot-2-1280x800.png`, `store/promo-small-440x280.png`
- **Symbol (128×128):** steckt schon in der ZIP (`icon/128.png`)

---

## 1. Tab „Store-Eintrag" / Store listing

**Sprache:** Deutsch (Hauptsprache). Englisch lässt sich unter „Lokalisierung" als zweite Sprache hinzufügen.

**Kategorie:** Lifestyle → „Spiele"/„Unterhaltung" (je nachdem, was die Liste anbietet). Alternativ „Shopping".

**Kurzbeschreibung:** kommt automatisch aus der Erweiterung:
- DE: „Holt dir automatisch die Gratisspiele von Epic Games Store, Steam und GOG. Einfach angemeldet bleiben."
- EN: "Claims the free games of the Epic Games Store, Steam and GOG for you. Just stay signed in."

### Ausführliche Beschreibung (Deutsch)

```
Nie wieder ein Gratisspiel verpassen.

Epic Games Store, Steam und GOG verschenken regelmäßig Spiele – oft nur für ein paar Tage. „Don't Miss a Thing" prüft das automatisch für dich und fügt die Spiele deiner Bibliothek hinzu.

So funktioniert's:
• Einmal im Browser bei Epic, Steam und/oder GOG anmelden – fertig.
• Die Erweiterung schaut regelmäßig nach neuen Gratisspielen (Häufigkeit und Uhrzeit wählst du selbst).
• Neue Gratisspiele werden im Hintergrund abgeholt; das Popup zeigt, was es gerade gibt und was schon in deiner Bibliothek ist.
• Auf Wunsch siehst du auch schon die kommenden Gratisspiele.
• „Spiele nur auflisten"-Modus, wenn du lieber selbst abholen willst.

Datenschutz:
• Keine Konten, keine Passwörter – es wird nur deine bestehende Anmeldung in den Stores genutzt.
• Alle Daten bleiben lokal in deinem Browser. Kein Tracking, keine Werbung, kein Server des Entwicklers.
• Zugriff auf GOG und die Epic-Mobile-Gratisspiele wird nur angefragt, wenn du sie einschaltest.

Open Source: https://github.com/Vontexc/dont-miss-a-thing
Basiert auf „Free Game Claimer for Steam & Epic" von spin311.
```

### Detailed description (English)

```
Never miss a free game again.

The Epic Games Store, Steam and GOG regularly give games away – often for just a few days. "Don't Miss a Thing" checks for you and adds them to your library automatically.

How it works:
• Sign in to Epic, Steam and/or GOG in your browser once – that's it.
• The extension regularly looks for new free games (you choose how often and at what time).
• New free games are claimed in the background; the popup shows what's free right now and what's already in your library.
• Optionally see upcoming free games too.
• "List only" mode if you'd rather claim them yourself.

Privacy:
• No accounts, no passwords – it only uses your existing sign-in to the stores.
• All data stays locally in your browser. No tracking, no ads, no developer server.
• Access to GOG and Epic's mobile giveaways is only requested when you turn them on.

Open source: https://github.com/Vontexc/dont-miss-a-thing
Based on "Free Game Claimer for Steam & Epic" by spin311.
```

**Screenshots:** `screenshot-1-1280x800.png`, `screenshot-2-1280x800.png`
**Kleine Werbekachel (440×280):** `promo-small-440x280.png`
**Website (optional):** https://github.com/Vontexc/dont-miss-a-thing
**Support-URL (optional):** https://github.com/Vontexc/dont-miss-a-thing/issues

---

## 2. Tab „Datenschutz" / Privacy practices

### Einzelzweck / Single purpose

```
Automatically claims the free games offered by the Epic Games Store, Steam and GOG for the signed-in user, and shows which games are currently free.
```

### Begründungen der Berechtigungen / Permission justifications

**storage**
```
Stores the user's settings (which stores, check frequency, time), the current free-game lists, which games were already claimed, a counter and a short activity log. Everything is kept locally in chrome.storage.local.
```

**alarms**
```
Schedules the regular check for new free games at the frequency and time the user chose, and schedules retries when a check failed (e.g. while offline).
```

**tabs**
```
To claim a game, the extension opens the store's game page in an inactive background tab, lets the claim step run there, and closes the tab again afterwards.
```

**scripting**
```
Runs the claim step (pressing the store's own "Get"/"Add to library" button) inside the store page that was opened in the background tab. Only on the Epic Games Store, Steam and GOG pages.
```

**Host-Berechtigungen / Host permissions** (store.steampowered.com, store-site-backend-static-ipv4.ak.epicgames.com; optional: www.gog.com, egs-platform-service.store.epicgames.com)
```
store.steampowered.com: read the list of free Steam games and add them to the user's library using their existing Steam sign-in.
store-site-backend-static-ipv4.ak.epicgames.com: read Epic's public list of current and upcoming free games.
Optional, requested only when the user turns the feature on: www.gog.com (read and claim GOG giveaways) and egs-platform-service.store.epicgames.com (read Epic's weekly free mobile games, which appear only in Epic's mobile store).
Content scripts on store.epicgames.com and store.steampowered.com detect whether the user is signed in and perform the claim on those pages. No other sites are accessed.
```

### Remote Code
**„Nein, ich verwende keinen Remote-Code."** / "No, I am not using remote code." (Alles ist in der ZIP enthalten.)

### Datennutzung / Data usage
- Bei **keiner** Datenkategorie einen Haken setzen (die Erweiterung sammelt bzw. überträgt keine Nutzerdaten an den Entwickler).
- **Alle drei Bestätigungen anhaken:**
  - Ich verkaufe oder übertrage keine Nutzerdaten an Dritte (außer in den zulässigen Anwendungsfällen).
  - Ich verwende oder übertrage keine Nutzerdaten für Zwecke, die nichts mit dem Einzelzweck zu tun haben.
  - Ich verwende oder übertrage keine Nutzerdaten, um die Kreditwürdigkeit zu bestimmen oder Kredite zu vergeben.

### Datenschutzerklärung-URL / Privacy policy URL
```
https://github.com/Vontexc/dont-miss-a-thing/blob/dont-miss-a-thing/PRIVACY.md
```

---

## 3. Tab „Vertrieb" / Distribution
- **Sichtbarkeit:** Öffentlich (oder erst „Nicht gelistet", dann kann nur installieren, wer den Link hat).
- **Länder:** Alle Regionen.
- **Preis:** kostenlos.

---

## Ablauf (Schritt für Schritt)
1. https://chrome.google.com/webstore/devconsole öffnen, mit Google-Konto anmelden.
2. Entwicklerkonto registrieren, Bedingungen lesen und zustimmen, einmalige Gebühr bezahlen (5 US-$). E-Mail-Adresse bestätigen.
3. „Neues Element" → ZIP `dont-miss-a-thing-5.0.0-chrome.zip` hochladen.
4. Tabs „Store-Eintrag", „Datenschutz", „Vertrieb" mit den Texten oben ausfüllen, Bilder hochladen.
5. „Zur Überprüfung einreichen". Die Prüfung dauert meist ein paar Tage; wegen der Berechtigungen „tabs"/„scripting" kann es länger dauern.
