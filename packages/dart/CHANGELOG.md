# Changelog

## 1.3.1

- No changes to the Dart runtime. Released with pubba 1.3.1, which has security
  fixes for the TypeScript server tools.

## 1.3.0

- No changes to the Dart runtime. Released with pubba 1.3.0, whose shared AI
  limits and web request handler are server-side TypeScript.

## 1.2.0

- No changes to the Dart runtime. Released with pubba 1.2.0, whose AI adapter
  is server-side TypeScript; a Flutter app reaches it through the site's
  `/ask` or `/ai` endpoint.

## 1.1.0

- No changes to the Dart runtime. Released with pubba 1.1.0, whose new exports
  (knowledge file, llms-full.txt, more JSON-LD, sitemap entries) are build-time
  TypeScript only.

## 1.0.0

- First stable release: the public API and bundle format 1 are covered by
  semantic versioning from now on (STABILITY.md in the repository). No API or
  answer changes from 0.9.0.

## 0.9.0

- Intent profiles: `pubba.intent(trail)` reads why a visit is likely happening
  from the bundle's `intents`; `next` leans towards the likely intent by
  default (`intent: null` turns it off), `related` towards a named one, and
  `Reason.intent` marks a suggestion the intent moved. Same answers as every
  other runtime (5,182 conformance cases).

## 0.7.0

- First release of the Dart runtime: loads a pubba bundle and answers like the
  TypeScript, Python, Kotlin and Swift runtimes (match, search, next, related,
  autocomplete, sentences, trail, events, the guide). Pure Dart, no
  dependencies; Dart 3.2+. Passes the shared conformance suite exactly.
