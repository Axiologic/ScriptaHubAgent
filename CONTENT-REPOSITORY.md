# Repo-uri de conținut pentru ScriptaHub

Un repo de cărți publică numai metadatele și fișierele cărților. Aplicația Ploinky, catalogul compus, formularele și cititorul comun sunt în ScriptaHubAgent. Agentul citește resursele publicate prin HTTP și nu execută Git, clone sau checkout pentru aceste surse.

## Formatul de conținut: schema 2

Repo-ul [scriptaBooks-1](https://github.com/Axiologic/scriptaBooks-1) conține primele 10 cărți migrate. Structura lui este:

```text
collection.json
books/
  metacult/
    book.json
    en/
      full.html
      summary.html
      book.pdf
      Metacult.assets/
    assets/
      cover.webp
      cover-source.png
      thumbnail.webp
    animation/
      metacult-introduction.shf
  affective-calculus/
    book.json
    en/
      full.html
      summary.html
    ro/
      full.html
      summary.html
assets/shared/                   Fișiere comune între cărți diferite, când există
```

Fiecare carte are un director cu nume lizibil, derivat din titlu. Textul, rezumatele, traducerile și PDF-urile stau lângă metadatele ei. Asseturile comune limbilor și edițiilor unei cărți se păstrează o singură dată în directorul acelei cărți. Fișierele identice folosite de cărți diferite pot sta în `assets/shared/`, cu nume descriptive.

Indexul are `schemaVersion: 2`, `bookCount` și `books`. Un element conține `title`, `id`, `path` (de exemplu `books/metacult/book.json`) și `sha256` (amprenta fișierului de metadate). ID-urile și hashurile rămân câmpuri tehnice în JSON, fără să fie folosite ca nume de directoare sau fișiere brute.

O carte poate avea ediții numai în română sau în orice altă limbă acceptată; engleza nu este obligatorie. Randarea și lectura aleg limba cerută dacă formatul există, apoi engleza dacă este disponibilă, apoi prima limbă care oferă acel format. Selectorul de interfață poate rămâne în limba cerută. Legătura înapoi folosește o pagină existentă, iar PDF-ul cititorului urmează limba textului. Fiecare carte trebuie să aibă cel puțin o ediție cu pagină `book`.

Fiecare `book.json` conține:

- `id`: identitatea stabilă păstrată din ScriptaHub;
- `contentDirectory`: directorul fizic al cărții, de exemplu `books/metacult`;
- `metadata`: manifestul original, inclusiv traducerile disponibile;
- `history`: istoricul edițiilor;
- `resources`: maparea aliasurilor către fișierele actuale, relative la rădăcina repo-ului;
- `resourceChecksums`: hashurile fișierelor brute, pentru verificarea înainte de publicare;
- `provenance`: sursa și amprentele inițiale.

Exemple: `en/full_content.html` indică `books/metacult/en/full.html`; `en/cover.webp` și `ro/cover.webp` pot indica același `books/metacult/assets/cover.webp`. Un fișier fizic poate avea mai multe aliasuri, fără copii duplicate. Manifestul și istoricul păstrează căile originale, rezolvate de agent prin `resources`.

Agentul generează paginile de prezentare și Animation și servește istoricul din `book.json`. Adresa de lectură folosește ruta `/books/<bk-id>/`, iar fișierele fizice rămân în `books/<slug>/`. Cititorul, formularele, navigația, CSS-ul și scripturile comune sunt în agent.

Agentul verifică indexul și metadatele noi sau modificate prin SHA-256. Metadatele deja verificate sunt reutilizate în memorie. Textele și asseturile se cer prin HTTP la acces; agentul nu descarcă anticipat toate fișierele pentru verificarea hashurilor.

Utilitarele din ScriptaHubAgent:

```sh
python3 tools/content_repository.py migrate --source /cale/ScriptaHub/docs --output /cale/repo-nou --ids bk-id1,bk-id2 --commit <commit-sursă>
python3 tools/content_repository.py organize --root /cale/repo-cu-structura-veche
python3 tools/content_repository.py check --root /cale/repo-nou
```

`migrate` citește sursa și scrie într-un director nou, în structura lizibilă. `organize` convertește structura anterioară în același repo, păstrând conținutul și toate aliasurile vechi. `check` verifică metadatele, resursele și istoricul înainte de publicare. La editarea manuală se actualizează `resourceChecksums`, apoi amprenta `book.json` din index, în același push cu fișierele schimbate.

## Configurarea surselor

În dashboard, adaugă adresele repo-urilor GitHub:

```json
{
  "schemaVersion": 1,
  "repositories": [
    "https://github.com/ScriptaHub/fiction",
    "https://github.com/ScriptaHub/society"
  ]
}
```

Directorul care conține catalogul devine baza căilor relative către metadate și resurse. De exemplu, pentru `https://books.example.org/published/collection.json`, baza este `https://books.example.org/published/`. Catalogul folosește schema 2.

Agentul găsește `collection.json` la rădăcina ramurii implicite a repo-ului. Poți configura și o adresă HTTPS directă către catalog. Este acceptat și linkul GitHub copiat din browser, de exemplu `https://github.com/Axiologic/scriptaBooks-1/blob/master/collection.json`; agentul îl convertește în URL raw. Pentru un link explicit către catalog, agentul folosește ramura din adresă. Căile relative se rezolvă față de acest URL. La sincronizare, agentul omite sursele indisponibile sau invalide și actualizează catalogul cu sursele pe care le-a putut citi. Dacă nicio sursă configurată nu răspunde cu un catalog valid, păstrează catalogul activ.

## Publicare și actualizări

Flow-ul de publicare generează fișierele și actualizează `collection.json` în același push. Agentul verifică catalogul după o publicare confirmată. Pentru schimbări făcute direct în repo, administratorul poate folosi **Actualizează catalogul din repo-uri**. ETag evită retransmiterea catalogului când serverul răspunde cu 304. Modificarea listei sau metadatelor activează un nou catalog compus. Adăugarea unui director care nu este în catalog nu adaugă automat cartea în interfață.

La lectură, agentul transmite prin HTTP numai fișierele cerute. Acestea nu sunt păstrate în snapshot și depind de disponibilitatea serverului sursă. Pe ramuri mobile, fișierele urmează ramura publicată; pentru conținut fix, URL-ul catalogului poate indica un commit. Validarea catalogului verifică structura și rutele, fără să descarce sau să certifice anticipat toate fișierele cărții.

## Configurația curentă

Configurația implicită indică cele șapte repo-uri publice din organizația `ScriptaHub`: fiction, society, philosophy, technology, science, business și education. Agentul respinge ID-urile duplicate între sursele active.
