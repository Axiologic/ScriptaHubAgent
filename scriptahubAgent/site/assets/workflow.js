(() => {
  "use strict";

  const siteRoot = new URL("../", document.currentScript.src);
  const supportedLanguages = globalThis.ScriptaSiteLanguages || globalThis.SCRIPTA_COLLECTION?.supportedLanguages;
  const root = document.querySelector("[data-workflow-content]");
  if (!supportedLanguages || !root) return;
  const embeddedContext = document.getElementById("book-context");
  const directory = new URLSearchParams(location.search).get("book");
  let book = embeddedContext ? JSON.parse(embeddedContext.textContent) :
    globalThis.SCRIPTA_COLLECTION?.books?.find(item => item.directory === directory || item.id === document.body.dataset.animationBook);

  const text = {
    en: {
      createKicker: "Create with the community", createTitle: "Propose a book worth making.",       files: "Source documents", prompt: "Instructions for the book", promptHint: "Audience, purpose, scope, structure, viewpoints to include, quality criteria…", titles: "Proposed titles", titlesHint: "One or several possible titles", propose: "Propose book", createSubject: "ScriptaHub book proposal",
      contractTitle: "Contribution agreement", contractIntro: "Before proposing a book, you agree to these submission terms:", contractItems: ["You own the intellectual-property rights in everything you submit, have permission to submit it, or it is public-domain or compatibly licensed material.", "You give ScriptaHub a worldwide, non-exclusive permission to review, store, edit, translate, combine and adapt the submission to evaluate and create book editions.", "You agree that the portions of your contribution included in a published edition are dedicated to the public domain under CC0 1.0, to the extent permitted by law.", "You will not submit confidential, unlawfully obtained, privacy-violating or infringing material. You remain responsible for the submission and keep ownership of your original material."], contractAccept: "I have read and accept this contribution agreement.", contractLink: "Read the CC0 1.0 summary",
      feedbackKicker: "Improve this edition", feedbackTitle: "Suggest a valuable change.", feedbackLead: "Point to a stylistic, editorial, factual or conceptual improvement. Be specific enough that editors can evaluate and incorporate it.", promise: "Suggestions considered valuable by AI-assisted checks and human reviewers can be incorporated into the next edition. Collaborators who make substantial contributions may be credited in the book; acceptance and credit are editorial decisions, not automatic promises.", kind: "Type of contribution", kinds: ["Editorial structure", "Writing style", "Factual correction", "Argument or viewpoint", "Accessibility", "Other"], feedback: "Your proposed change or feedback", feedbackHint: "Quote or identify the passage when possible, explain the issue and propose a better version.", sources: "Sources or supporting context", sourcesHint: "Links, citations, examples or reasoning", send: "Send feedback", feedbackSubject: "ScriptaHub edition feedback", missingBook: "The book context is missing or invalid. Open this page from a book page so the proposal can be linked to the correct edition.",
      editionsKicker: "Publication history", editionsTitle: "Editions", editionsLead: "Publication dates, change logs and durable PDF downloads for every published edition.", current: "Current", published: "Published", changes: "What changed", download: "Download PDF", back: "View Book", loadError: "The edition history could not be loaded.",
    },
    fr: {
      createKicker: "Créer avec la communauté", createTitle: "Proposez un livre qui mérite d’exister.",       files: "Documents sources", prompt: "Instructions pour le livre", promptHint: "Public, objectif, périmètre, structure, points de vue, critères de qualité…", titles: "Titres proposés", titlesHint: "Un ou plusieurs titres possibles", propose: "Proposer le livre", createSubject: "Proposition de livre ScriptaHub",
      contractTitle: "Accord de contribution", contractIntro: "Avant de proposer un livre, vous acceptez les conditions suivantes :", contractItems: ["Vous détenez les droits de propriété intellectuelle sur tout élément envoyé, avez l’autorisation de l’envoyer, ou il appartient au domaine public ou dispose d’une licence compatible.", "Vous accordez à ScriptaHub une autorisation mondiale et non exclusive d’examiner, conserver, modifier, traduire, combiner et adapter l’envoi afin d’évaluer et de créer des éditions.", "Vous acceptez que les parties de votre contribution intégrées à une édition publiée soient placées dans le domaine public sous CC0 1.0, dans la mesure permise par la loi.", "Vous n’enverrez aucun contenu confidentiel, obtenu illégalement, portant atteinte à la vie privée ou aux droits d’autrui. Vous restez responsable de l’envoi et propriétaire de votre contenu original."], contractAccept: "J’ai lu et j’accepte cet accord de contribution.", contractLink: "Lire le résumé de la licence CC0 1.0",
      feedbackKicker: "Améliorer cette édition", feedbackTitle: "Proposez une modification utile.", feedbackLead: "Signalez une amélioration stylistique, éditoriale, factuelle ou conceptuelle, assez précise pour être évaluée et intégrée.", promise: "Les suggestions jugées utiles par les vérifications assistées par IA et les relecteurs humains pourront entrer dans la prochaine édition. Les contributions substantielles peuvent être créditées ; acceptation et crédit relèvent du choix éditorial.", kind: "Type de contribution", kinds: ["Structure éditoriale", "Style d’écriture", "Correction factuelle", "Argument ou point de vue", "Accessibilité", "Autre"], feedback: "Modification ou retour proposé", feedbackHint: "Citez ou localisez le passage, expliquez le problème et proposez une meilleure version.", sources: "Sources ou contexte", sourcesHint: "Liens, références, exemples ou raisonnement", send: "Envoyer le retour", feedbackSubject: "Retour sur une édition ScriptaHub", missingBook: "Le contexte du livre manque ou n’est pas valide. Ouvrez cette page depuis une page de livre.",
      editionsKicker: "Historique de publication", editionsTitle: "Éditions", editionsLead: "Dates, journaux des modifications et PDF durables de chaque édition publiée.", current: "Actuelle", published: "Publiée le", changes: "Modifications", download: "Télécharger le PDF", back: "Voir le livre", loadError: "Impossible de charger l’historique des éditions.",
    },
    de: {
      createKicker: "Mit der Gemeinschaft erstellen", createTitle: "Ein Buch vorschlagen, das sich lohnt.",       files: "Quelldokumente", prompt: "Anweisungen für das Buch", promptHint: "Zielgruppe, Zweck, Umfang, Struktur, Perspektiven, Qualitätskriterien…", titles: "Titelvorschläge", titlesHint: "Ein oder mehrere mögliche Titel", propose: "Buch vorschlagen", createSubject: "ScriptaHub-Buchvorschlag",
      contractTitle: "Vereinbarung für Beiträge", contractIntro: "Bevor Sie ein Buch vorschlagen, stimmen Sie diesen Bedingungen zu:", contractItems: ["Sie besitzen die Rechte an allem Eingereichten, dürfen es einreichen oder das Material ist gemeinfrei beziehungsweise kompatibel lizenziert.", "Sie erteilen ScriptaHub eine weltweite, nicht ausschließliche Erlaubnis, die Einreichung zur Prüfung und Erstellung von Buchausgaben zu prüfen, zu speichern, zu bearbeiten, zu übersetzen, zu kombinieren und anzupassen.", "Du stimmst zu, dass die in eine veröffentlichte Ausgabe aufgenommenen Teile deines Beitrags im gesetzlich zulässigen Umfang unter CC0 1.0 der Gemeinfreiheit übergeben werden.", "Sie reichen keine vertraulichen, rechtswidrig beschafften, persönlichkeits- oder rechtsverletzenden Inhalte ein. Sie bleiben verantwortlich und behalten das Eigentum an Ihrem Originalmaterial."], contractAccept: "Ich habe diese Vereinbarung gelesen und akzeptiere sie.", contractLink: "Zusammenfassung von CC0 1.0 lesen",
      feedbackKicker: "Diese Ausgabe verbessern", feedbackTitle: "Eine wertvolle Änderung vorschlagen.", feedbackLead: "Beschreiben Sie eine stilistische, redaktionelle, sachliche oder konzeptionelle Verbesserung so genau, dass sie geprüft und eingearbeitet werden kann.", promise: "Vorschläge, die KI-gestützte Prüfungen und menschliche Gutachter für wertvoll halten, können in die nächste Ausgabe einfließen. Wesentliche Mitwirkende können genannt werden; Annahme und Nennung sind redaktionelle Entscheidungen.", kind: "Art des Beitrags", kinds: ["Redaktionelle Struktur", "Schreibstil", "Sachliche Korrektur", "Argument oder Perspektive", "Barrierefreiheit", "Sonstiges"], feedback: "Vorgeschlagene Änderung oder Rückmeldung", feedbackHint: "Nennen Sie möglichst die Stelle, erklären Sie das Problem und schlagen Sie eine bessere Fassung vor.", sources: "Quellen oder Kontext", sourcesHint: "Links, Zitate, Beispiele oder Begründung", send: "Feedback senden", feedbackSubject: "Feedback zu einer ScriptaHub-Ausgabe", missingBook: "Der Buchkontext fehlt oder ist ungültig. Öffnen Sie diese Seite von einer Buchseite aus.",
      editionsKicker: "Publikationsverlauf", editionsTitle: "Ausgaben", editionsLead: "Daten, Änderungsprotokolle und dauerhafte PDF-Downloads aller veröffentlichten Ausgaben.", current: "Aktuell", published: "Veröffentlicht", changes: "Änderungen", download: "PDF herunterladen", back: "Buch ansehen", loadError: "Der Ausgabenverlauf konnte nicht geladen werden.",
    },
    es: {
      createKicker: "Crear con la comunidad", createTitle: "Propón un libro que merezca existir.",       files: "Documentos fuente", prompt: "Instrucciones para el libro", promptHint: "Público, objetivo, alcance, estructura, perspectivas, criterios de calidad…", titles: "Títulos propuestos", titlesHint: "Uno o varios títulos posibles", propose: "Proponer libro", createSubject: "Propuesta de libro para ScriptaHub",
      contractTitle: "Acuerdo de contribución", contractIntro: "Antes de proponer un libro, aceptas estas condiciones:", contractItems: ["Posees los derechos de propiedad intelectual de todo lo enviado, tienes permiso para enviarlo o es material de dominio público o con licencia compatible.", "Concedes a ScriptaHub un permiso mundial y no exclusivo para revisar, almacenar, editar, traducir, combinar y adaptar el envío con el fin de evaluarlo y crear ediciones.", "Aceptas que las partes de tu contribución incorporadas a una edición publicada se dediquen al dominio público bajo CC0 1.0, en la medida permitida por la ley.", "No enviarás material confidencial, obtenido ilegalmente, que vulnere la privacidad o infrinja derechos. Sigues siendo responsable y conservas la propiedad de tu material original."], contractAccept: "He leído y acepto este acuerdo de contribución.", contractLink: "Leer el resumen de CC0 1.0",
      feedbackKicker: "Mejorar esta edición", feedbackTitle: "Propón un cambio valioso.", feedbackLead: "Señala una mejora de estilo, editorial, factual o conceptual con suficiente precisión para evaluarla e incorporarla.", promise: "Las sugerencias que las comprobaciones asistidas por IA y los revisores humanos consideren valiosas podrán incorporarse a la próxima edición. Las contribuciones sustanciales pueden acreditarse; aceptación y crédito son decisiones editoriales.", kind: "Tipo de contribución", kinds: ["Estructura editorial", "Estilo de escritura", "Corrección factual", "Argumento o perspectiva", "Accesibilidad", "Otro"], feedback: "Cambio o comentario propuesto", feedbackHint: "Identifica el pasaje, explica el problema y propone una versión mejor cuando sea posible.", sources: "Fuentes o contexto", sourcesHint: "Enlaces, citas, ejemplos o razonamiento", send: "Enviar comentarios", feedbackSubject: "Comentarios sobre una edición de ScriptaHub", missingBook: "Falta el contexto del libro o no es válido. Abre esta página desde la página de un libro.",
      editionsKicker: "Historial de publicación", editionsTitle: "Ediciones", editionsLead: "Fechas, registros de cambios y descargas PDF duraderas de cada edición publicada.", current: "Actual", published: "Publicada", changes: "Cambios", download: "Descargar PDF", back: "Ver libro", loadError: "No se pudo cargar el historial de ediciones.",
    },
    pt: {
      createKicker: "Criar com a comunidade", createTitle: "Proponha um livro que valha a pena.",       files: "Documentos de origem", prompt: "Instruções para o livro", promptHint: "Público, objetivo, escopo, estrutura, perspectivas, critérios de qualidade…", titles: "Títulos propostos", titlesHint: "Um ou vários títulos possíveis", propose: "Propor livro", createSubject: "Proposta de livro ScriptaHub",
      contractTitle: "Acordo de contribuição", contractIntro: "Antes de propor um livro, você aceita estas condições:", contractItems: ["Você possui os direitos de propriedade intelectual de tudo o que envia, tem permissão para enviar ou o material é de domínio público ou tem licença compatível.", "Você concede ao ScriptaHub uma permissão mundial e não exclusiva para revisar, armazenar, editar, traduzir, combinar e adaptar o envio a fim de avaliá-lo e criar edições.", "Aceitas que as partes da tua contribuição incorporadas numa edição publicada sejam dedicadas ao domínio público sob CC0 1.0, na medida permitida por lei.", "Você não enviará material confidencial, obtido ilegalmente, que viole privacidade ou direitos. Continua responsável e mantém a propriedade do material original."], contractAccept: "Li e aceito este acordo de contribuição.", contractLink: "Ler o resumo da CC0 1.0",
      feedbackKicker: "Melhorar esta edição", feedbackTitle: "Sugira uma mudança valiosa.", feedbackLead: "Indique uma melhoria de estilo, editorial, factual ou conceitual com precisão suficiente para ser avaliada e incorporada.", promise: "Sugestões consideradas valiosas por verificações assistidas por IA e revisores humanos podem entrar na próxima edição. Contribuições substanciais podem receber crédito; aceitação e crédito são decisões editoriais.", kind: "Tipo de contribuição", kinds: ["Estrutura editorial", "Estilo de escrita", "Correção factual", "Argumento ou perspectiva", "Acessibilidade", "Outro"], feedback: "Mudança ou feedback proposto", feedbackHint: "Identifique a passagem, explique o problema e proponha uma versão melhor quando possível.", sources: "Fontes ou contexto", sourcesHint: "Links, citações, exemplos ou raciocínio", send: "Enviar feedback", feedbackSubject: "Feedback sobre edição ScriptaHub", missingBook: "O contexto do livro está ausente ou é inválido. Abra esta página a partir de uma página de livro.",
      editionsKicker: "Histórico de publicação", editionsTitle: "Edições", editionsLead: "Datas, registros de alterações e PDFs duradouros de todas as edições publicadas.", current: "Atual", published: "Publicada", changes: "Alterações", download: "Baixar PDF", back: "Ver livro", loadError: "Não foi possível carregar o histórico de edições.",
    },
    it: {
      createKicker: "Creare con la comunità", createTitle: "Proponi un libro che valga la pena creare.",       files: "Documenti sorgente", prompt: "Istruzioni per il libro", promptHint: "Pubblico, obiettivo, ambito, struttura, punti di vista, criteri di qualità…", titles: "Titoli proposti", titlesHint: "Uno o più titoli possibili", propose: "Proponi il libro", createSubject: "Proposta di libro ScriptaHub",
      contractTitle: "Accordo di contribuzione", contractIntro: "Prima di proporre un libro, accetti queste condizioni:", contractItems: ["Possiedi i diritti di proprietà intellettuale su tutto ciò che invii, hai il permesso di inviarlo oppure il materiale è di pubblico dominio o con licenza compatibile.", "Concedi a ScriptaHub un permesso mondiale e non esclusivo per esaminare, conservare, modificare, tradurre, combinare e adattare l’invio al fine di valutarlo e creare edizioni.", "Accetti che le parti del tuo contributo incluse in un’edizione pubblicata siano dedicate al pubblico dominio con CC0 1.0, nei limiti consentiti dalla legge.", "Non invierai materiali riservati, ottenuti illegalmente, lesivi della privacy o dei diritti altrui. Resti responsabile e conservi la proprietà del materiale originale."], contractAccept: "Ho letto e accetto questo accordo di contribuzione.", contractLink: "Leggi il riepilogo della CC0 1.0",
      feedbackKicker: "Migliora questa edizione", feedbackTitle: "Proponi una modifica utile.", feedbackLead: "Indica un miglioramento stilistico, editoriale, fattuale o concettuale con precisione sufficiente per valutarlo e integrarlo.", promise: "I suggerimenti ritenuti validi dai controlli assistiti dall’IA e dai revisori umani potranno entrare nella prossima edizione. I contributi sostanziali possono essere accreditati; accettazione e credito sono decisioni editoriali.", kind: "Tipo di contributo", kinds: ["Struttura editoriale", "Stile di scrittura", "Correzione fattuale", "Argomento o punto di vista", "Accessibilità", "Altro"], feedback: "Modifica o feedback proposto", feedbackHint: "Individua il passaggio, spiega il problema e proponi una versione migliore quando possibile.", sources: "Fonti o contesto", sourcesHint: "Link, citazioni, esempi o ragionamento", send: "Invia feedback", feedbackSubject: "Feedback su un’edizione ScriptaHub", missingBook: "Il contesto del libro manca o non è valido. Apri questa pagina dalla pagina di un libro.",
      editionsKicker: "Cronologia di pubblicazione", editionsTitle: "Edizioni", editionsLead: "Date, registri delle modifiche e PDF permanenti di ogni edizione pubblicata.", current: "Attuale", published: "Pubblicata", changes: "Modifiche", download: "Scarica PDF", back: "Vedi il libro", loadError: "Impossibile caricare la cronologia delle edizioni.",
    },
    ro: {
      createKicker: "Creează împreună cu comunitatea", createTitle: "Propune o carte care merită creată.",       files: "Documente-sursă", prompt: "Indicații pentru carte", promptHint: "Public, scop, domeniu, structură, perspective de inclus, criterii de calitate…", titles: "Titluri propuse", titlesHint: "Unul sau mai multe titluri posibile", propose: "Propune cartea", createSubject: "Propunere de carte ScriptaHub",
      contractTitle: "Acord de contribuție", contractIntro: "Înainte să propui o carte, accepți următoarele condiții:", contractItems: ["Deții drepturile de proprietate intelectuală pentru tot ce trimiți, ai permisiunea de a trimite materialul sau acesta este în domeniul public ori are o licență compatibilă.", "Acorzi ScriptaHub o permisiune neexclusivă, valabilă la nivel mondial, de a analiza, stoca, edita, traduce, combina și adapta contribuția pentru evaluare și crearea edițiilor.", "Accepți ca părțile contribuției tale preluate într-o ediție publicată să fie dedicate domeniului public prin CC0 1.0, în măsura permisă de lege.", "Nu vei trimite materiale confidențiale, obținute ilegal, care încalcă viața privată sau drepturile altora. Rămâi responsabil pentru contribuție și păstrezi proprietatea materialului original."], contractAccept: "Am citit și accept acest acord de contribuție.", contractLink: "Citește rezumatul dedicării CC0 1.0",
      feedbackKicker: "Îmbunătățește ediția", feedbackTitle: "Propune o modificare valoroasă.", feedbackLead: "Semnalează o îmbunătățire de stil, editorială, factuală sau conceptuală suficient de precisă pentru a putea fi evaluată și încorporată.", promise: "Sugestiile considerate valoroase de verificările asistate de AI și de reviewerii umani pot fi încorporate în ediția următoare. Colaboratorii care contribuie substanțial pot fi menționați; acceptarea și creditarea sunt decizii editoriale, nu promisiuni automate.", kind: "Tipul contribuției", kinds: ["Structură editorială", "Stil de scriere", "Corecție factuală", "Argument sau perspectivă", "Accesibilitate", "Altceva"], feedback: "Modificarea sau feedbackul propus", feedbackHint: "Indică pasajul când este posibil, explică problema și propune o versiune mai bună.", sources: "Surse sau context ajutător", sourcesHint: "Linkuri, citări, exemple sau argumente", send: "Trimite feedbackul", feedbackSubject: "Feedback pentru o ediție ScriptaHub", missingBook: "Contextul cărții lipsește sau nu este valid. Deschide această pagină din pagina cărții, ca propunerea să fie asociată ediției corecte.",
      editionsKicker: "Istoric de publicare", editionsTitle: "Ediții", editionsLead: "Datele publicării, jurnalele schimbărilor și PDF-urile păstrate pentru fiecare ediție publicată.", current: "Curentă", published: "Publicată", changes: "Ce s-a schimbat", download: "Descarcă PDF", back: "Vezi cartea", loadError: "Istoricul edițiilor nu a putut fi încărcat.",
    },
    pl: {
      createKicker: "Twórz ze społecznością", createTitle: "Zaproponuj książkę wartą stworzenia.",       files: "Dokumenty źródłowe", prompt: "Wytyczne do książki", promptHint: "Odbiorcy, cel, zakres, struktura, perspektywy, kryteria jakości…", titles: "Proponowane tytuły", titlesHint: "Jeden lub kilka możliwych tytułów", propose: "Zaproponuj książkę", createSubject: "Propozycja książki ScriptaHub",
      contractTitle: "Umowa dotycząca wkładu", contractIntro: "Przed zaproponowaniem książki akceptujesz następujące warunki:", contractItems: ["Posiadasz prawa własności intelektualnej do wszystkiego, co przesyłasz, masz zgodę na przesłanie albo materiał jest w domenie publicznej lub ma zgodną licencję.", "Udzielasz ScriptaHub ogólnoświatowej, niewyłącznej zgody na przeglądanie, przechowywanie, redagowanie, tłumaczenie, łączenie i adaptowanie zgłoszenia w celu oceny i tworzenia wydań.", "Zgadzasz się, aby części Twojego wkładu włączone do opublikowanego wydania przekazano do domeny publicznej na warunkach CC0 1.0, w zakresie dozwolonym przez prawo.", "Nie prześlesz materiałów poufnych, uzyskanych nielegalnie, naruszających prywatność lub cudze prawa. Odpowiadasz za zgłoszenie i zachowujesz własność oryginalnego materiału."], contractAccept: "Przeczytałem(-am) i akceptuję tę umowę.", contractLink: "Przeczytaj podsumowanie CC0 1.0",
      feedbackKicker: "Ulepsz to wydanie", feedbackTitle: "Zaproponuj wartościową zmianę.", feedbackLead: "Opisz poprawkę stylistyczną, redakcyjną, rzeczową lub koncepcyjną na tyle dokładnie, aby można ją było ocenić i włączyć.", promise: "Sugestie uznane za wartościowe przez kontrole wspomagane AI i ludzkich recenzentów mogą trafić do kolejnego wydania. Współpracownicy, którzy wnoszą istotny wkład, mogą zostać wymienieni; przyjęcie i uznanie autorstwa to decyzje redakcyjne.", kind: "Rodzaj wkładu", kinds: ["Struktura redakcyjna", "Styl pisania", "Korekta faktów", "Argument lub perspektywa", "Dostępność", "Inne"], feedback: "Proponowana zmiana lub opinia", feedbackHint: "Wskaż fragment, wyjaśnij problem i w miarę możliwości zaproponuj lepszą wersję.", sources: "Źródła lub kontekst", sourcesHint: "Linki, cytowania, przykłady lub uzasadnienie", send: "Wyślij opinię", feedbackSubject: "Opinia o wydaniu ScriptaHub", missingBook: "Brakuje kontekstu książki lub jest on nieprawidłowy. Otwórz tę stronę ze strony książki.",
      editionsKicker: "Historia publikacji", editionsTitle: "Wydania", editionsLead: "Daty, rejestry zmian i trwałe pliki PDF wszystkich opublikowanych wydań.", current: "Aktualne", published: "Opublikowano", changes: "Zmiany", download: "Pobierz PDF", back: "Zobacz książkę", loadError: "Nie udało się wczytać historii wydań.",
    },
  };

  const contractIntros = {
    en: "Before submitting a contribution, you agree to these terms:",
    fr: "Avant d’envoyer une contribution, vous acceptez les conditions suivantes :",
    de: "Bevor Sie einen Beitrag senden, stimmen Sie diesen Bedingungen zu:",
    es: "Antes de enviar una contribución, aceptas estas condiciones:",
    pt: "Antes de enviar uma contribuição, você aceita estas condições:",
    it: "Prima di inviare un contributo, accetti queste condizioni:",
    ro: "Înainte să trimiți o contribuție, accepți următoarele condiții:",
    pl: "Przed wysłaniem wkładu akceptujesz następujące warunki:",
  };
  Object.entries(contractIntros).forEach(([code, intro]) => { text[code].contractIntro = intro; });

  const agreementSteps = {
    en: ["Next", "Back to contribution", "Submit contribution", "Complete a contribution form before continuing.", "Your draft could not be saved in this tab; allow session storage and try again.", "I declare, on my own responsibility, that I hold the intellectual-property rights needed to submit this material and grant the permissions below, or that I am authorised to do so by the rights holder, public-domain status or a compatible licence."],
    fr: ["Suivant", "Retour à la contribution", "Envoyer la contribution", "Remplissez un formulaire de contribution avant de continuer.", "Votre brouillon n’a pas pu être enregistré dans cet onglet ; autorisez le stockage de session et réessayez.", "Je déclare sous ma propre responsabilité détenir les droits de propriété intellectuelle nécessaires pour soumettre ces éléments et accorder les autorisations ci-dessous, ou y être autorisé par le titulaire des droits, le domaine public ou une licence compatible."],
    de: ["Weiter", "Zurück zum Beitrag", "Beitrag senden", "Füllen Sie zuerst ein Beitragsformular aus.", "Der Entwurf konnte in diesem Tab nicht gespeichert werden; erlauben Sie Sitzungsspeicher und versuchen Sie es erneut.", "Ich erkläre in eigener Verantwortung, dass ich die erforderlichen geistigen Eigentumsrechte besitze, um dieses Material einzureichen und die folgenden Nutzungsrechte zu gewähren, oder dazu vom Rechteinhaber, aufgrund der Gemeinfreiheit oder einer kompatiblen Lizenz berechtigt bin."],
    es: ["Siguiente", "Volver a la contribución", "Enviar contribución", "Completa un formulario de contribución antes de continuar.", "No se pudo guardar el borrador en esta pestaña; permite el almacenamiento de sesión e inténtalo de nuevo.", "Declaro bajo mi propia responsabilidad que poseo los derechos de propiedad intelectual necesarios para enviar este material y conceder los permisos siguientes, o que estoy autorizado por el titular, el dominio público o una licencia compatible."],
    pt: ["Seguinte", "Voltar à contribuição", "Enviar contribuição", "Preencha um formulário de contribuição antes de continuar.", "Não foi possível guardar o rascunho nesta aba; permita o armazenamento de sessão e tente novamente.", "Declaro sob minha própria responsabilidade que detenho os direitos de propriedade intelectual necessários para enviar este material e conceder as permissões abaixo, ou que estou autorizado pelo titular dos direitos, pelo domínio público ou por uma licença compatível."],
    it: ["Avanti", "Torna al contributo", "Invia il contributo", "Compila un modulo di contribuzione prima di continuare.", "Impossibile salvare la bozza in questa scheda; consenti l’archiviazione di sessione e riprova.", "Dichiaro sotto la mia responsabilità di detenere i diritti di proprietà intellettuale necessari per inviare questo materiale e concedere le autorizzazioni seguenti, oppure di essere autorizzato dal titolare dei diritti, dal pubblico dominio o da una licenza compatibile."],
    ro: ["Înainte", "Înapoi la contribuție", "Trimite contribuția", "Completează un formular de contribuție înainte de a continua.", "Ciorna nu a putut fi salvată în această filă; permite stocarea de sesiune și încearcă din nou.", "Declar pe propria răspundere că dețin drepturile de proprietate intelectuală necesare pentru a trimite aceste materiale și a acorda permisiunile de mai jos sau că sunt autorizat să fac acest lucru de titularul drepturilor, de statutul de domeniu public ori de o licență compatibilă."],
    pl: ["Dalej", "Wróć do wkładu", "Wyślij zgłoszenie", "Najpierw wypełnij formularz wkładu.", "Nie udało się zapisać szkicu w tej karcie; zezwól na pamięć sesji i spróbuj ponownie.", "Oświadczam na własną odpowiedzialność, że posiadam prawa własności intelektualnej niezbędne do przesłania tych materiałów i udzielenia poniższych zezwoleń lub jestem do tego uprawniony przez właściciela praw, status domeny publicznej albo zgodną licencję."],
  };
  Object.entries(agreementSteps).forEach(([code, words]) => { text[code].contractItems[0] = words[5]; });

  const createFieldLabels = {
    en: { title: "Proposed title", titleHint: "A working title (optional)", chooseFiles: "Choose attachments" },
    fr: { title: "Titre proposé", titleHint: "Un titre de travail (facultatif)", chooseFiles: "Choisir les pièces jointes" },
    de: { title: "Vorgeschlagener Titel", titleHint: "Ein Arbeitstitel (optional)", chooseFiles: "Anhänge auswählen" },
    es: { title: "Título propuesto", titleHint: "Un título provisional (opcional)", chooseFiles: "Elegir adjuntos" },
    pt: { title: "Título proposto", titleHint: "Um título provisório (opcional)", chooseFiles: "Escolher anexos" },
    it: { title: "Titolo proposto", titleHint: "Un titolo provvisorio (facoltativo)", chooseFiles: "Scegli allegati" },
    ro: { title: "Titlu propus", titleHint: "Un titlu de lucru (opțional)", chooseFiles: "Alege atașamente" },
    pl: { title: "Proponowany tytuł", titleHint: "Tytuł roboczy (opcjonalnie)", chooseFiles: "Wybierz załączniki" },
  };

  const instructionFields = ["audience", "purpose", "scope", "structure", "viewpoints", "qualityCriteria"];
  const instructionPickerCopy = {
    en: ["Done", "Close", "Remove", "Custom option", "Add"],
    ro: ["Gata", "Închide", "Elimină", "Opțiune personalizată", "Adaugă"],
    fr: ["Terminé", "Fermer", "Retirer", "Option personnalisée", "Ajouter"],
    de: ["Fertig", "Schließen", "Entfernen", "Eigene Option", "Hinzufügen"],
    es: ["Listo", "Cerrar", "Quitar", "Opción personalizada", "Añadir"],
    pt: ["Concluir", "Fechar", "Remover", "Opção personalizada", "Adicionar"],
    it: ["Fatto", "Chiudi", "Rimuovi", "Opzione personalizzata", "Aggiungi"],
    pl: ["Gotowe", "Zamknij", "Usuń", "Własna opcja", "Dodaj"],
  };
  const instructionDialogHelp = {
    en: {
      audience: "You can tick more than one group of readers. If you have another audience in mind, write it below and choose Add.",
      purpose: "You can tick more than one thing you want the book to achieve. To add another goal, write it below and choose Add.",
      scope: "You can tick more than one direction for the book’s content. To suggest a particular topic or a limit on what to cover, write it below and choose Add.",
      structure: "You can tick more than one way to organize the book. If you prefer a different structure, describe it below and choose Add.",
      viewpoints: "You can tick more than one perspective to include in the book. To suggest another voice or point of view, write it below and choose Add.",
      qualityCriteria: "You can tick more than one quality you want the book to have. If something else matters to you, write it below and choose Add.",
      coverStyle: "You can tick more than one style to inspire the cover. If you have another style in mind, describe it below and choose Add.",
      coverPalette: "You can tick more than one color combination for the cover. To suggest other colors, write what you would like below and choose Add.",
      coverComposition: "You can tick more than one idea for arranging the title and artwork on the cover. If you have another idea, describe it below and choose Add.",
    },
    ro: {
      audience: "Poți bifa mai multe grupuri de cititori. Dacă ai în minte un alt public, scrie-l în câmpul de mai jos și apasă „Adaugă”.",
      purpose: "Poți bifa mai multe lucruri pe care vrei să le realizeze cartea. Pentru un alt scop, scrie ce îți dorești mai jos și apasă „Adaugă”.",
      scope: "Poți bifa mai multe opțiuni despre ce va cuprinde cartea. Dacă vrei să incluzi un anumit subiect sau să restrângi tema, scrie mai jos ce ai în minte și apasă „Adaugă”.",
      structure: "Poți bifa mai multe feluri de a organiza cartea. Dacă preferi o altă structură, descrie-o mai jos și apasă „Adaugă”.",
      viewpoints: "Poți bifa mai multe perspective de inclus în carte. Pentru o altă voce sau un alt punct de vedere, scrie ce ai în minte mai jos și apasă „Adaugă”.",
      qualityCriteria: "Poți bifa mai multe calități pe care vrei să le aibă cartea. Dacă mai este ceva important pentru tine, scrie mai jos și apasă „Adaugă”.",
      coverStyle: "Poți bifa mai multe stiluri care să inspire coperta. Dacă ai alt stil în minte, descrie-l mai jos și apasă „Adaugă”.",
      coverPalette: "Poți bifa mai multe combinații de culori pentru copertă. Pentru alte culori, scrie ce îți dorești mai jos și apasă „Adaugă”.",
      coverComposition: "Poți bifa mai multe idei pentru așezarea titlului și a imaginii pe copertă. Dacă ai altă idee, descrie-o mai jos și apasă „Adaugă”.",
    },
    fr: {
      audience: "Vous pouvez cocher plusieurs groupes de lecteurs. Si vous pensez à un autre public, indiquez-le ci-dessous, puis appuyez sur Ajouter.",
      purpose: "Vous pouvez cocher plusieurs objectifs pour le livre. Pour proposer un autre objectif, écrivez-le ci-dessous, puis appuyez sur Ajouter.",
      scope: "Vous pouvez cocher plusieurs orientations pour le contenu du livre. Pour préciser un sujet ou une limite aux thèmes abordés, écrivez votre souhait ci-dessous, puis appuyez sur Ajouter.",
      structure: "Vous pouvez cocher plusieurs façons d’organiser le livre. Si vous préférez une autre structure, décrivez-la ci-dessous, puis appuyez sur Ajouter.",
      viewpoints: "Vous pouvez cocher plusieurs perspectives à inclure dans le livre. Pour proposer une autre voix ou un autre point de vue, indiquez-le ci-dessous, puis appuyez sur Ajouter.",
      qualityCriteria: "Vous pouvez cocher plusieurs qualités que vous souhaitez pour le livre. Si autre chose vous tient à cœur, écrivez-le ci-dessous, puis appuyez sur Ajouter.",
      coverStyle: "Vous pouvez cocher plusieurs styles pour inspirer la couverture. Si vous avez un autre style en tête, décrivez-le ci-dessous, puis appuyez sur Ajouter.",
      coverPalette: "Vous pouvez cocher plusieurs associations de couleurs pour la couverture. Pour proposer d’autres couleurs, indiquez vos souhaits ci-dessous, puis appuyez sur Ajouter.",
      coverComposition: "Vous pouvez cocher plusieurs idées pour disposer le titre et l’illustration sur la couverture. Si vous avez une autre idée, décrivez-la ci-dessous, puis appuyez sur Ajouter.",
    },
    de: {
      audience: "Sie können mehrere Lesergruppen ankreuzen. Wenn Sie eine andere Zielgruppe im Sinn haben, tragen Sie diese unten ein und wählen Sie Hinzufügen.",
      purpose: "Sie können mehrere Ziele für das Buch ankreuzen. Für ein weiteres Ziel schreiben Sie Ihren Wunsch unten auf und wählen Sie Hinzufügen.",
      scope: "Sie können mehrere inhaltliche Richtungen für das Buch ankreuzen. Wenn Sie ein bestimmtes Thema oder eine Eingrenzung wünschen, beschreiben Sie dies unten und wählen Sie Hinzufügen.",
      structure: "Sie können mehrere Möglichkeiten ankreuzen, das Buch aufzubauen. Wenn Sie einen anderen Aufbau bevorzugen, beschreiben Sie ihn unten und wählen Sie Hinzufügen.",
      viewpoints: "Sie können mehrere Perspektiven für das Buch ankreuzen. Wenn Sie eine weitere Stimme oder Sichtweise wünschen, tragen Sie diese unten ein und wählen Sie Hinzufügen.",
      qualityCriteria: "Sie können mehrere Eigenschaften ankreuzen, die Ihnen am Buch wichtig sind. Falls Ihnen noch etwas am Herzen liegt, schreiben Sie es unten auf und wählen Sie Hinzufügen.",
      coverStyle: "Sie können mehrere Stile als Anregung für das Buchcover ankreuzen. Wenn Sie einen anderen Stil im Sinn haben, beschreiben Sie ihn unten und wählen Sie Hinzufügen.",
      coverPalette: "Sie können mehrere Farbkombinationen für das Buchcover ankreuzen. Wenn Sie andere Farben wünschen, schreiben Sie diese unten auf und wählen Sie Hinzufügen.",
      coverComposition: "Sie können mehrere Ideen für die Anordnung von Titel und Bild auf dem Buchcover ankreuzen. Wenn Sie eine andere Idee haben, beschreiben Sie diese unten und wählen Sie Hinzufügen.",
    },
    es: {
      audience: "Puedes marcar varios grupos de lectores. Si tienes otro público en mente, escríbelo abajo y pulsa Añadir.",
      purpose: "Puedes marcar varios objetivos para el libro. Para proponer otro, escribe lo que deseas abajo y pulsa Añadir.",
      scope: "Puedes marcar varias orientaciones para el contenido del libro. Si quieres precisar un tema o limitar lo que se tratará, escríbelo abajo y pulsa Añadir.",
      structure: "Puedes marcar varias formas de organizar el libro. Si prefieres otra estructura, descríbela abajo y pulsa Añadir.",
      viewpoints: "Puedes marcar varias perspectivas para incluir en el libro. Si quieres proponer otra voz o punto de vista, escríbelo abajo y pulsa Añadir.",
      qualityCriteria: "Puedes marcar varias cualidades que quieres para el libro. Si hay algo más que te importe, escríbelo abajo y pulsa Añadir.",
      coverStyle: "Puedes marcar varios estilos para inspirar la portada. Si tienes otro estilo en mente, descríbelo abajo y pulsa Añadir.",
      coverPalette: "Puedes marcar varias combinaciones de colores para la portada. Para proponer otros colores, escribe lo que deseas abajo y pulsa Añadir.",
      coverComposition: "Puedes marcar varias ideas para colocar el título y la ilustración en la portada. Si tienes otra idea, descríbela abajo y pulsa Añadir.",
    },
    pt: {
      audience: "Pode marcar vários grupos de leitores. Se tiver outro público em mente, escreva-o abaixo e carregue em Adicionar.",
      purpose: "Pode marcar vários objetivos para o livro. Para propor outro, escreva o que pretende abaixo e carregue em Adicionar.",
      scope: "Pode marcar várias orientações para o conteúdo do livro. Para indicar um tema específico ou limitar os assuntos a abordar, escreva abaixo e carregue em Adicionar.",
      structure: "Pode marcar várias formas de organizar o livro. Se preferir outra estrutura, descreva-a abaixo e carregue em Adicionar.",
      viewpoints: "Pode marcar várias perspetivas a incluir no livro. Para propor outra voz ou ponto de vista, escreva abaixo e carregue em Adicionar.",
      qualityCriteria: "Pode marcar várias qualidades que deseja para o livro. Se houver algo mais que considere importante, escreva abaixo e carregue em Adicionar.",
      coverStyle: "Pode marcar vários estilos para inspirar a capa. Se tiver outro estilo em mente, descreva-o abaixo e carregue em Adicionar.",
      coverPalette: "Pode marcar várias combinações de cores para a capa. Para propor outras cores, escreva o que pretende abaixo e carregue em Adicionar.",
      coverComposition: "Pode marcar várias ideias para dispor o título e a ilustração na capa. Se tiver outra ideia, descreva-a abaixo e carregue em Adicionar.",
    },
    it: {
      audience: "Puoi selezionare più gruppi di lettori. Se hai in mente un altro pubblico, scrivilo qui sotto e premi Aggiungi.",
      purpose: "Puoi selezionare più obiettivi per il libro. Per proporne un altro, scrivi ciò che desideri qui sotto e premi Aggiungi.",
      scope: "Puoi selezionare più direzioni per il contenuto del libro. Per indicare un tema preciso o delimitare gli argomenti da trattare, scrivi qui sotto e premi Aggiungi.",
      structure: "Puoi selezionare più modi di organizzare il libro. Se preferisci un’altra struttura, descrivila qui sotto e premi Aggiungi.",
      viewpoints: "Puoi selezionare più prospettive da includere nel libro. Per proporre un’altra voce o un altro punto di vista, scrivilo qui sotto e premi Aggiungi.",
      qualityCriteria: "Puoi selezionare più qualità che desideri per il libro. Se c’è qualcos’altro a cui tieni, scrivilo qui sotto e premi Aggiungi.",
      coverStyle: "Puoi selezionare più stili a cui ispirare la copertina. Se hai in mente un altro stile, descrivilo qui sotto e premi Aggiungi.",
      coverPalette: "Puoi selezionare più combinazioni di colori per la copertina. Per proporre altri colori, scrivi ciò che desideri qui sotto e premi Aggiungi.",
      coverComposition: "Puoi selezionare più idee per disporre il titolo e l’illustrazione sulla copertina. Se hai un’altra idea, descrivila qui sotto e premi Aggiungi.",
    },
    pl: {
      audience: "Możesz zaznaczyć kilka grup czytelników. Jeśli masz na myśli innych odbiorców, wpisz ich poniżej i wybierz Dodaj.",
      purpose: "Możesz zaznaczyć kilka celów książki. Aby zaproponować inny cel, opisz go poniżej i wybierz Dodaj.",
      scope: "Możesz zaznaczyć kilka kierunków dla treści książki. Aby wskazać konkretny temat lub zawęzić zakres, opisz to poniżej i wybierz Dodaj.",
      structure: "Możesz zaznaczyć kilka sposobów uporządkowania książki. Jeśli wolisz inną strukturę, opisz ją poniżej i wybierz Dodaj.",
      viewpoints: "Możesz zaznaczyć kilka perspektyw do uwzględnienia w książce. Aby zaproponować inny głos lub punkt widzenia, wpisz go poniżej i wybierz Dodaj.",
      qualityCriteria: "Możesz zaznaczyć kilka cech, na których zależy Ci w książce. Jeśli coś jeszcze jest dla Ciebie ważne, napisz o tym poniżej i wybierz Dodaj.",
      coverStyle: "Możesz zaznaczyć kilka stylów jako inspirację dla okładki. Jeśli masz na myśli inny styl, opisz go poniżej i wybierz Dodaj.",
      coverPalette: "Możesz zaznaczyć kilka zestawień kolorów na okładkę. Aby zaproponować inne kolory, wpisz je poniżej i wybierz Dodaj.",
      coverComposition: "Możesz zaznaczyć kilka pomysłów na ułożenie tytułu i ilustracji na okładce. Jeśli masz inny pomysł, opisz go poniżej i wybierz Dodaj.",
    },
  };
  const instructionPreviewCopy = {
    en: ['View all', 'selected'], ro: ['Vezi toate', 'selectate'],
    fr: ['Tout voir', 'sélectionnés'], de: ['Alle anzeigen', 'ausgewählt'],
    es: ['Ver todas', 'seleccionadas'], pt: ['Ver todas', 'selecionadas'],
    it: ['Mostra tutte', 'selezionate'], pl: ['Zobacz wszystkie', 'wybrano'],
  };
  const instructionHints = {
    en: ["Who is the book for?", "What should the book achieve?", "What should it cover?", "How should it be organized?", "Whose perspectives should it include?", "What standards should it meet?"],
    ro: ["Cui îi este destinată cartea?", "Ce vrei să realizeze cartea?", "Ce ar trebui să acopere?", "Cum ar trebui organizată?", "Ale cui perspective vrei să incluzi?", "Ce standarde ar trebui să respecte?"],
    fr: ["À qui s’adresse le livre ?", "Quel est le but du livre ?", "Que doit-il couvrir ?", "Comment doit-il être organisé ?", "Quels points de vue inclure ?", "Quels critères doit-il respecter ?"],
    de: ["Für wen ist das Buch gedacht?", "Was soll das Buch erreichen?", "Was soll es abdecken?", "Wie soll es aufgebaut sein?", "Welche Sichtweisen sollen einfließen?", "Welche Standards soll es erfüllen?"],
    es: ["¿Para quién es el libro?", "¿Qué debe lograr el libro?", "¿Qué debe abarcar?", "¿Cómo debe organizarse?", "¿Qué perspectivas debe incluir?", "¿Qué criterios debe cumplir?"],
    pt: ["A quem se destina o livro?", "Que objetivo deve cumprir?", "O que deve abranger?", "Como deve ser organizado?", "Que perspetivas deve incluir?", "Que critérios deve cumprir?"],
    it: ["A chi si rivolge il libro?", "Qual è il suo obiettivo?", "Che cosa deve trattare?", "Come deve essere organizzato?", "Quali punti di vista includere?", "Quali criteri deve rispettare?"],
    pl: ["Dla kogo jest książka?", "Jaki jest cel książki?", "Co ma obejmować?", "Jak ją uporządkować?", "Czyje perspektywy uwzględnić?", "Jakie standardy ma spełniać?"],
  };
  const instructionLabels = {
    en: ["Audience", "Purpose", "Scope", "Structure", "Viewpoints to include", "Quality criteria"],
    fr: ["Public cible", "Objectif", "Périmètre", "Structure", "Points de vue à inclure", "Critères de qualité"],
    de: ["Zielgruppe", "Zweck", "Umfang", "Struktur", "Einzubeziehende Perspektiven", "Qualitätskriterien"],
    es: ["Público objetivo", "Objetivo", "Alcance", "Estructura", "Perspectivas que incluir", "Criterios de calidad"],
    pt: ["Público-alvo", "Objetivo", "Âmbito", "Estrutura", "Perspetivas a incluir", "Critérios de qualidade"],
    it: ["Pubblico di riferimento", "Obiettivo", "Ambito", "Struttura", "Punti di vista da includere", "Criteri di qualità"],
    ro: ["Public țintă", "Scop", "Subiecte și limite", "Structură", "Perspective de inclus", "Criterii de calitate"],
    pl: ["Grupa docelowa", "Cel", "Zakres", "Struktura", "Perspektywy do uwzględnienia", "Kryteria jakości"],
  };
  const descriptionCopy = {
    en: ["Book description", "What is the book about? Describe the main topic, central idea, or story."],
    ro: ["Descrierea cărții", "Despre ce este cartea? Descrie subiectul, ideea centrală sau povestea."],
    fr: ["Description du livre", "De quoi parle le livre ? Décrivez le sujet, l’idée centrale ou l’histoire."],
    de: ["Beschreibung des Buches", "Worum geht es im Buch? Beschreiben Sie das Thema, die zentrale Idee oder die Handlung."],
    es: ["Descripción del libro", "¿De qué trata el libro? Describe el tema, la idea central o la historia."],
    pt: ["Descrição do livro", "Sobre o que é o livro? Descreva o tema, a ideia central ou a história."],
    it: ["Descrizione del libro", "Di cosa parla il libro? Descrivi il tema, l’idea centrale o la storia."],
    pl: ["Opis książki", "O czym jest książka? Opisz temat, główną ideę lub fabułę."],
  };
  // Rows follow instructionFields: audience, purpose, scope, structure, viewpoints, quality.
  const instructionOptions = {
    en: [
      ["General readers", "Beginners", "Students", "Professionals and specialists", "Children", "Teenagers", "Educators", "Researchers"],
      ["Explain a topic", "Teach a practical skill", "Explore and compare ideas", "Tell a story", "Introduce a debate", "Document an experience", "Present research", "Support a decision"],
      ["Focused topic", "Introductory overview", "In-depth treatment", "Broad survey", "Foundational concepts", "Practical applications", "Recent developments", "Selected examples"],
      ["Thematic chapters", "Step-by-step guide", "Chronological narrative", "Case studies", "Questions and answers", "Problem and solution", "Theory and practice", "Essays and reflections"],
      ["Multiple perspectives", "Expert and practitioner perspectives", "Experiences of affected people", "Historical and contemporary perspectives", "Interdisciplinary perspectives", "Different cultural contexts", "Critical perspectives", "Policy and ethics"],
      ["Clear and accessible writing", "Factual accuracy and reliable sources", "Practical examples", "Balanced analysis", "Consistent terminology", "Transparent citations", "Clear argumentation", "Useful chapter summaries"],
    ],
    ro: [
      ["Public larg", "Începători", "Elevi și studenți", "Profesioniști și specialiști", "Copii", "Adolescenți", "Cadre didactice", "Cercetători"],
      ["Explicarea unui subiect", "Predarea unei abilități practice", "Explorarea și compararea ideilor", "Spunerea unei povești", "Introducerea unei dezbateri", "Documentarea unei experiențe", "Prezentarea unei cercetări", "Sprijinirea unei decizii"],
      ["Subiect bine delimitat", "Privire de ansamblu introductivă", "Tratare aprofundată", "Panoramă amplă", "Concepte fundamentale", "Aplicații practice", "Evoluții recente", "Exemple selectate"],
      ["Capitole tematice", "Ghid pas cu pas", "Narațiune cronologică", "Studii de caz", "Întrebări și răspunsuri", "Problemă și soluție", "Teorie și practică", "Eseuri și reflecții"],
      ["Perspective diverse", "Perspective ale experților și practicienilor", "Experiențele persoanelor afectate", "Perspective istorice și contemporane", "Perspective interdisciplinare", "Contexte culturale diferite", "Perspective critice", "Politici publice și etică"],
      ["Limbaj clar și accesibil", "Acuratețe factuală și surse credibile", "Exemple practice", "Analiză echilibrată", "Terminologie consecventă", "Citări transparente", "Argumentare clară", "Rezumate utile pe capitole"],
    ],
    fr: [
      ["Grand public", "Débutants", "Étudiants", "Professionnels et spécialistes", "Enfants", "Adolescents", "Enseignants", "Chercheurs"],
      ["Expliquer un sujet", "Enseigner une compétence pratique", "Explorer et comparer des idées", "Raconter une histoire", "Introduire un débat", "Documenter une expérience", "Présenter une recherche", "Éclairer une décision"],
      ["Sujet précis", "Vue d’ensemble introductive", "Étude approfondie", "Panorama général", "Notions fondamentales", "Applications pratiques", "Évolutions récentes", "Exemples choisis"],
      ["Chapitres thématiques", "Guide pas à pas", "Récit chronologique", "Études de cas", "Questions et réponses", "Problème et solution", "Théorie et pratique", "Essais et réflexions"],
      ["Points de vue variés", "Experts et praticiens", "Expériences des personnes concernées", "Perspectives historiques et contemporaines", "Perspectives interdisciplinaires", "Contextes culturels variés", "Perspectives critiques", "Politiques publiques et éthique"],
      ["Écriture claire et accessible", "Exactitude et sources fiables", "Exemples pratiques", "Analyse équilibrée", "Terminologie cohérente", "Références transparentes", "Argumentation claire", "Résumés utiles par chapitre"],
    ],
    de: [
      ["Allgemeines Publikum", "Einsteiger", "Lernende und Studierende", "Fachleute", "Kinder", "Jugendliche", "Lehrkräfte", "Forschende"],
      ["Ein Thema erklären", "Eine praktische Fertigkeit vermitteln", "Ideen erkunden und vergleichen", "Eine Geschichte erzählen", "Eine Debatte einführen", "Eine Erfahrung dokumentieren", "Forschung vorstellen", "Eine Entscheidung unterstützen"],
      ["Eng umrissenes Thema", "Einführender Überblick", "Vertiefte Betrachtung", "Breiter Überblick", "Grundbegriffe", "Praktische Anwendungen", "Neuere Entwicklungen", "Ausgewählte Beispiele"],
      ["Thematische Kapitel", "Schritt-für-Schritt-Anleitung", "Chronologische Erzählung", "Fallstudien", "Fragen und Antworten", "Problem und Lösung", "Theorie und Praxis", "Essays und Reflexionen"],
      ["Vielfältige Perspektiven", "Fachleute und Praktiker", "Erfahrungen betroffener Personen", "Historische und heutige Sichtweisen", "Interdisziplinäre Perspektiven", "Unterschiedliche kulturelle Kontexte", "Kritische Perspektiven", "Politik und Ethik"],
      ["Klare und verständliche Sprache", "Sachliche Genauigkeit und verlässliche Quellen", "Praxisbeispiele", "Ausgewogene Analyse", "Einheitliche Terminologie", "Nachvollziehbare Quellenangaben", "Klare Argumentation", "Nützliche Kapitelzusammenfassungen"],
    ],
    es: [
      ["Público general", "Principiantes", "Estudiantes", "Profesionales y especialistas", "Niños", "Adolescentes", "Docentes", "Investigadores"],
      ["Explicar un tema", "Enseñar una habilidad práctica", "Explorar y comparar ideas", "Contar una historia", "Introducir un debate", "Documentar una experiencia", "Presentar una investigación", "Orientar una decisión"],
      ["Tema específico", "Panorama introductorio", "Análisis en profundidad", "Panorama amplio", "Conceptos fundamentales", "Aplicaciones prácticas", "Avances recientes", "Ejemplos seleccionados"],
      ["Capítulos temáticos", "Guía paso a paso", "Narración cronológica", "Estudios de caso", "Preguntas y respuestas", "Problema y solución", "Teoría y práctica", "Ensayos y reflexiones"],
      ["Perspectivas diversas", "Expertos y profesionales", "Experiencias de las personas afectadas", "Perspectivas históricas y actuales", "Perspectivas interdisciplinarias", "Contextos culturales diversos", "Perspectivas críticas", "Políticas públicas y ética"],
      ["Redacción clara y accesible", "Precisión y fuentes fiables", "Ejemplos prácticos", "Análisis equilibrado", "Terminología coherente", "Citas transparentes", "Argumentación clara", "Resúmenes útiles por capítulo"],
    ],
    pt: [
      ["Público geral", "Principiantes", "Estudantes", "Profissionais e especialistas", "Crianças", "Adolescentes", "Docentes", "Investigadores"],
      ["Explicar um tema", "Ensinar uma competência prática", "Explorar e comparar ideias", "Contar uma história", "Introduzir um debate", "Documentar uma experiência", "Apresentar uma investigação", "Apoiar uma decisão"],
      ["Tema específico", "Visão introdutória", "Abordagem aprofundada", "Panorama abrangente", "Conceitos fundamentais", "Aplicações práticas", "Desenvolvimentos recentes", "Exemplos selecionados"],
      ["Capítulos temáticos", "Guia passo a passo", "Narrativa cronológica", "Estudos de caso", "Perguntas e respostas", "Problema e solução", "Teoria e prática", "Ensaios e reflexões"],
      ["Perspetivas diversas", "Especialistas e profissionais", "Experiências das pessoas afetadas", "Perspetivas históricas e atuais", "Perspetivas interdisciplinares", "Contextos culturais distintos", "Perspetivas críticas", "Políticas públicas e ética"],
      ["Escrita clara e acessível", "Rigor factual e fontes fiáveis", "Exemplos práticos", "Análise equilibrada", "Terminologia coerente", "Citações transparentes", "Argumentação clara", "Resumos úteis por capítulo"],
    ],
    it: [
      ["Pubblico generale", "Principianti", "Studenti", "Professionisti e specialisti", "Bambini", "Adolescenti", "Docenti", "Ricercatori"],
      ["Spiegare un tema", "Insegnare una competenza pratica", "Esplorare e confrontare idee", "Raccontare una storia", "Introdurre un dibattito", "Documentare un’esperienza", "Presentare una ricerca", "Orientare una decisione"],
      ["Tema circoscritto", "Panoramica introduttiva", "Trattazione approfondita", "Panoramica ampia", "Concetti fondamentali", "Applicazioni pratiche", "Sviluppi recenti", "Esempi selezionati"],
      ["Capitoli tematici", "Guida passo passo", "Narrazione cronologica", "Casi di studio", "Domande e risposte", "Problema e soluzione", "Teoria e pratica", "Saggi e riflessioni"],
      ["Prospettive diverse", "Esperti e professionisti", "Esperienze delle persone coinvolte", "Prospettive storiche e contemporanee", "Prospettive interdisciplinari", "Contesti culturali diversi", "Prospettive critiche", "Politiche pubbliche ed etica"],
      ["Scrittura chiara e accessibile", "Accuratezza e fonti affidabili", "Esempi pratici", "Analisi equilibrata", "Terminologia coerente", "Citazioni trasparenti", "Argomentazione chiara", "Sintesi utili per capitolo"],
    ],
    pl: [
      ["Szeroka publiczność", "Początkujący", "Uczniowie i studenci", "Specjaliści", "Dzieci", "Młodzież", "Nauczyciele", "Badacze"],
      ["Wyjaśnić temat", "Nauczyć praktycznej umiejętności", "Omówić i porównać idee", "Opowiedzieć historię", "Wprowadzić do debaty", "Udokumentować doświadczenie", "Przedstawić badania", "Pomóc w podjęciu decyzji"],
      ["Wąski temat", "Przegląd wprowadzający", "Dogłębne omówienie", "Szeroki przegląd", "Podstawowe pojęcia", "Zastosowania praktyczne", "Najnowsze osiągnięcia", "Wybrane przykłady"],
      ["Rozdziały tematyczne", "Poradnik krok po kroku", "Narracja chronologiczna", "Studia przypadków", "Pytania i odpowiedzi", "Problem i rozwiązanie", "Teoria i praktyka", "Eseje i refleksje"],
      ["Różne perspektywy", "Eksperci i praktycy", "Doświadczenia osób, których dotyczy temat", "Perspektywy historyczne i współczesne", "Perspektywy interdyscyplinarne", "Różne konteksty kulturowe", "Perspektywy krytyczne", "Polityka publiczna i etyka"],
      ["Jasny i przystępny język", "Rzetelność i wiarygodne źródła", "Praktyczne przykłady", "Wyważona analiza", "Spójna terminologia", "Przejrzyste cytowania", "Jasna argumentacja", "Przydatne podsumowania rozdziałów"],
    ],
  };

  const escape = (value) => String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
  const params = () => new URLSearchParams(location.search);
  const language = () => supportedLanguages.some((item) => item.code === document.documentElement.lang) ? document.documentElement.lang : "en";
  const activeBook = () => book;
  const field = (label, name, type = "text", wide = false, placeholder = "", required = false, extraClass = "") => `<label class="form-field${wide ? " form-field-wide" : ""}${extraClass ? ` ${extraClass}` : ""}"><span>${escape(label)}</span><input type="${type}" name="${name}" placeholder="${escape(placeholder)}"${required ? " required" : ""}></label>`;
  const textarea = (label, name, placeholder, required = false, extraClass = "", maxLength) => `<label class="form-field form-field-wide${extraClass ? ` ${extraClass}` : ""}"><span>${escape(label)}</span><textarea name="${name}" placeholder="${escape(placeholder)}"${maxLength ? ` maxlength="${maxLength}"` : ""}${required ? " required" : ""}></textarea></label>`;
  const coverFields = ["coverStyle", "coverPalette", "coverComposition"];
  const pickerFields = [...instructionFields, ...coverFields];
  // Empty selections intentionally mean automatic art direction based on the book.
  const coverCopy = {
    en: ["Book cover", "Optional. AI uses the title, subject and book instructions. Leave the options empty to let it choose.", "Visual style", "Color palette", "Composition", "Choose a style, or let AI decide", "Choose colors, or let AI decide", "Guide the layout, or let AI decide", "Your cover description", "Describe imagery, symbols, mood, elements to include or avoid…"],
    ro: ["Coperta cărții", "Opțional. AI folosește titlul, subiectul și indicațiile cărții. Lasă opțiunile necompletate pentru alegere automată.", "Stil vizual", "Paletă de culori", "Compoziție", "Alege stilul sau lasă AI să decidă", "Alege culorile sau lasă AI să decidă", "Indică aranjarea sau lasă AI să decidă", "Descrierea copertei", "Descrie imagini, simboluri, atmosferă, elemente de inclus sau de evitat…"],
    fr: ["Couverture du livre", "Facultatif. L’IA utilise le titre, le sujet et les consignes. Sans sélection, elle choisit automatiquement.", "Style visuel", "Palette de couleurs", "Composition", "Choisissez un style ou laissez faire l’IA", "Choisissez les couleurs ou laissez faire l’IA", "Guidez la composition ou laissez faire l’IA", "Votre description", "Décrivez les images, symboles, l’ambiance et les éléments à inclure ou éviter…"],
    de: ["Buchcover", "Optional. Die KI nutzt Titel, Thema und Buchvorgaben. Ohne Auswahl entscheidet sie automatisch.", "Visueller Stil", "Farbpalette", "Komposition", "Stil wählen oder der KI überlassen", "Farben wählen oder der KI überlassen", "Anordnung wählen oder der KI überlassen", "Coverbeschreibung", "Beschreiben Sie Motive, Symbole, Stimmung und gewünschte oder unerwünschte Elemente…"],
    es: ["Portada del libro", "Opcional. La IA usa el título, el tema y las instrucciones. Sin selección, elige automáticamente.", "Estilo visual", "Paleta de colores", "Composición", "Elige un estilo o deja decidir a la IA", "Elige colores o deja decidir a la IA", "Guía el diseño o deja decidir a la IA", "Descripción de la portada", "Describe imágenes, símbolos, ambiente y elementos que incluir o evitar…"],
    pt: ["Capa do livro", "Opcional. A IA usa o título, o tema e as instruções. Sem seleção, escolhe automaticamente.", "Estilo visual", "Paleta de cores", "Composição", "Escolha um estilo ou deixe a IA decidir", "Escolha cores ou deixe a IA decidir", "Oriente a composição ou deixe a IA decidir", "Descrição da capa", "Descreva imagens, símbolos, ambiente e elementos a incluir ou evitar…"],
    it: ["Copertina del libro", "Facoltativo. L’IA usa titolo, tema e istruzioni. Senza selezioni sceglie automaticamente.", "Stile visivo", "Palette di colori", "Composizione", "Scegli lo stile o lascia decidere all’IA", "Scegli i colori o lascia decidere all’IA", "Indica la composizione o lascia decidere all’IA", "Descrizione della copertina", "Descrivi immagini, simboli, atmosfera ed elementi da includere o evitare…"],
    pl: ["Okładka książki", "Opcjonalnie. AI używa tytułu, tematu i wskazówek. Bez wyboru dobiera opcje automatycznie.", "Styl wizualny", "Paleta kolorów", "Kompozycja", "Wybierz styl lub pozostaw wybór AI", "Wybierz kolory lub pozostaw wybór AI", "Określ układ lub pozostaw wybór AI", "Opis okładki", "Opisz obrazy, symbole, nastrój i elementy do uwzględnienia lub pominięcia…"],
  };
  const coverOptions = {
    en: ["Minimalist;Editorial illustration;Geometric;Abstract;Botanical;Vintage;Scientific;Literary", "Warm earth tones;Cool blue and teal;Forest green;Black and white;Soft pastels;Rich jewel tones;High contrast", "Large title;Central illustration;Symbolic motif;Framed composition;Generous negative space;Full-bleed illustration"],
    ro: ["Minimalist;Ilustrație editorială;Geometric;Abstract;Botanic;Vintage;Științific;Literar", "Tonuri calde de pământ;Albastru și turcoaz;Verde de pădure;Alb și negru;Pasteluri delicate;Culori intense;Contrast puternic", "Titlu mare;Ilustrație centrală;Motiv simbolic;Compoziție în ramă;Spațiu liber generos;Ilustrație pe toată coperta"],
    fr: ["Minimaliste;Illustration éditoriale;Géométrique;Abstrait;Botanique;Vintage;Scientifique;Littéraire", "Tons terre chauds;Bleu et turquoise;Vert forêt;Noir et blanc;Pastels doux;Couleurs intenses;Contraste élevé", "Grand titre;Illustration centrale;Motif symbolique;Composition encadrée;Espace libre généreux;Illustration pleine page"],
    de: ["Minimalistisch;Editorial-Illustration;Geometrisch;Abstrakt;Botanisch;Vintage;Wissenschaftlich;Literarisch", "Warme Erdtöne;Blau und Türkis;Waldgrün;Schwarzweiß;Sanfte Pastelltöne;Kräftige Farben;Starker Kontrast", "Großer Titel;Zentrale Illustration;Symbolisches Motiv;Gerahmte Komposition;Viel Freiraum;Randfüllende Illustration"],
    es: ["Minimalista;Ilustración editorial;Geométrico;Abstracto;Botánico;Vintage;Científico;Literario", "Tonos tierra cálidos;Azul y turquesa;Verde bosque;Blanco y negro;Pasteles suaves;Colores intensos;Alto contraste", "Título grande;Ilustración central;Motivo simbólico;Composición enmarcada;Espacio libre amplio;Ilustración a sangre"],
    pt: ["Minimalista;Ilustração editorial;Geométrico;Abstrato;Botânico;Vintage;Científico;Literário", "Tons terra quentes;Azul e turquesa;Verde floresta;Preto e branco;Pastéis suaves;Cores intensas;Alto contraste", "Título grande;Ilustração central;Motivo simbólico;Composição emoldurada;Espaço livre amplo;Ilustração de ponta a ponta"],
    it: ["Minimalista;Illustrazione editoriale;Geometrico;Astratto;Botanico;Vintage;Scientifico;Letterario", "Toni caldi della terra;Blu e turchese;Verde bosco;Bianco e nero;Pastelli delicati;Colori intensi;Alto contrasto", "Titolo grande;Illustrazione centrale;Motivo simbolico;Composizione incorniciata;Ampio spazio libero;Illustrazione a tutta pagina"],
    pl: ["Minimalistyczny;Ilustracja redakcyjna;Geometryczny;Abstrakcyjny;Botaniczny;Vintage;Naukowy;Literacki", "Ciepłe kolory ziemi;Błękit i turkus;Leśna zieleń;Czerń i biel;Delikatne pastele;Intensywne kolory;Silny kontrast", "Duży tytuł;Centralna ilustracja;Motyw symboliczny;Kompozycja w ramie;Dużo wolnej przestrzeni;Ilustracja do krawędzi"],
  };
  const coverUploadCopy = {
    en: ["Use your own cover image", "Create with AI or upload your image.", "Choose an image", "Remove image", "Your chosen cover", "This image will be used as your cover. Remove it to create a new one instead.", "Choose a PNG, JPG or WebP image that opens correctly.", "Choose an image no larger than 10 MB.", "Preparing your image…", "PNG, JPG or WebP, up to 10 MB. Your image will be used as it is."],
    ro: ["Folosește o imagine proprie pentru copertă", "Creează coperta cu AI sau încarcă o imagine.", "Alege o imagine", "Elimină imaginea", "Coperta aleasă", "Această imagine va fi folosită drept copertă. Elimin-o dacă vrei să creăm o copertă nouă.", "Alege o imagine PNG, JPG sau WebP care se deschide corect.", "Alege o imagine de cel mult 10 MB.", "Se pregătește imaginea…", "PNG, JPG sau WebP, până la 10 MB. Imaginea va fi folosită ca atare."],
    fr: ["Utiliser votre propre image de couverture", "Créez avec l’IA ou importez votre image.", "Choisir une image", "Retirer l’image", "Votre couverture", "Cette image sera utilisée comme couverture. Retirez-la pour créer une nouvelle couverture.", "Choisissez une image PNG, JPG ou WebP qui s’ouvre correctement.", "Choisissez une image de 10 Mo maximum.", "Préparation de votre image…", "PNG, JPG ou WebP, jusqu’à 10 Mo. Votre image sera utilisée telle quelle."],
    de: ["Ein eigenes Coverbild verwenden", "Mit KI erstellen oder ein eigenes Bild hochladen.", "Bild auswählen", "Bild entfernen", "Ihr ausgewähltes Cover", "Dieses Bild wird als Cover verwendet. Entfernen Sie es, wenn ein neues Cover erstellt werden soll.", "Wählen Sie ein PNG-, JPG- oder WebP-Bild, das sich öffnen lässt.", "Wählen Sie ein Bild mit höchstens 10 MB.", "Ihr Bild wird vorbereitet…", "PNG, JPG oder WebP, bis zu 10 MB. Ihr Bild wird unverändert verwendet."],
    es: ["Usar tu propia imagen de portada", "Crea con IA o sube tu imagen.", "Elegir una imagen", "Quitar imagen", "Tu portada elegida", "Esta imagen se usará como portada. Quítala si quieres que creemos una nueva.", "Elige una imagen PNG, JPG o WebP que se abra correctamente.", "Elige una imagen de hasta 10 MB.", "Preparando tu imagen…", "PNG, JPG o WebP, hasta 10 MB. Tu imagen se usará tal cual."],
    pt: ["Usar uma imagem sua para a capa", "Crie com IA ou carregue a sua imagem.", "Escolher uma imagem", "Remover imagem", "A capa escolhida", "Esta imagem será usada como capa. Remova-a se quiser que seja criada uma nova.", "Escolha uma imagem PNG, JPG ou WebP que abra corretamente.", "Escolha uma imagem com até 10 MB.", "A preparar a sua imagem…", "PNG, JPG ou WebP, até 10 MB. A sua imagem será usada tal como está."],
    it: ["Usa una tua immagine per la copertina", "Crea con l’IA o carica la tua immagine.", "Scegli un’immagine", "Rimuovi immagine", "La copertina scelta", "Questa immagine sarà usata come copertina. Rimuovila se vuoi crearne una nuova.", "Scegli un’immagine PNG, JPG o WebP che si apra correttamente.", "Scegli un’immagine di massimo 10 MB.", "Preparazione dell’immagine…", "PNG, JPG o WebP, fino a 10 MB. La tua immagine sarà usata così com’è."],
    pl: ["Użyj własnego obrazu na okładkę", "Stwórz z AI lub prześlij swój obraz.", "Wybierz obraz", "Usuń obraz", "Wybrana okładka", "Ten obraz zostanie użyty jako okładka. Usuń go, jeśli chcesz utworzyć nową.", "Wybierz obraz PNG, JPG lub WebP, który otwiera się poprawnie.", "Wybierz obraz o rozmiarze do 10 MB.", "Przygotowywanie obrazu…", "PNG, JPG lub WebP, do 10 MB. Twój obraz zostanie użyty bez zmian."],
  };
  function coverUpload(lang, panelId) {
    const upload = coverUploadCopy[lang];
    return `<div class="cover-upload">
        <span class="form-file-label" id="${panelId}-cover-image-label">${escape(upload[0])}</span>
        <label class="form-file-field cover-upload-picker"><input class="form-file-input" type="file" name="coverImage" accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" aria-labelledby="${panelId}-cover-image-label" aria-describedby="${panelId}-cover-image-hint ${panelId}-cover-image-status"><span class="form-file-picker"><span id="${panelId}-cover-image-hint" class="form-file-hint">${escape(upload[9])}</span><span class="form-file-button"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M8.5 12.8 14 7.3a3.2 3.2 0 0 1 4.5 4.5l-7.1 7.1a5 5 0 0 1-7.1-7.1l7.5-7.5"/></svg>${escape(upload[2])}</span></span></label>
        <div class="cover-upload-feedback">
          <div class="cover-upload-preview" hidden><img alt="${escape(upload[4])}"><span data-cover-filename></span></div>
          <p id="${panelId}-cover-image-status" class="cover-upload-status" role="status"></p>
          <button type="button" class="cover-upload-remove" hidden>${escape(upload[3])}</button>
        </div>
      </div>`;
  }
  function bookCover(lang, panelId) {
    const copy = coverCopy[lang];
    const upload = coverUploadCopy[lang];
    return bookInstructions(copy[0], copy.slice(2, 5), lang, {
      fields: coverFields, idPrefix: panelId, options: coverOptions[lang].map(row => row.split(";")), hints: copy.slice(5, 8), cover: true,
      note: upload[1], description: textarea(copy[8], "coverDescription", copy[9], false, "cover-description-field", 4000),
      upload: coverUpload(lang, panelId),
    });
  }

  function bindCoverUpload(form, lang) {
    const input = form.elements.coverImage;
    if (!input) return;
    const copy = coverUploadCopy[lang];
    const upload = input.closest('.cover-upload');
    const preview = upload.querySelector('.cover-upload-preview');
    const image = preview.querySelector('img');
    const filename = preview.querySelector('[data-cover-filename]');
    const status = upload.querySelector('[role="status"]');
    const remove = upload.querySelector('.cover-upload-remove');
    const generated = form.querySelectorAll('[data-cover-generated]');
    const note = form.querySelector('.create-cover-field .cover-note');
    const coverMode = form.elements.coverMode;
    const defaultMode = coverMode.defaultValue;
    const uploadedMessage = defaultMode ? copy[5] : copy[4];
    const refreshValidity = () => form.dispatchEvent(new Event('input'));
    let previewUrl, version = 0;
    function setUploadedMode(uploaded) {
      for (const section of generated) {
        section.hidden = uploaded;
        for (const control of section.querySelectorAll('input, textarea, button')) {
          if (uploaded) {
            if (control.type === 'checkbox') control.checked = false;
            else if (control.matches('input, textarea')) control.value = '';
          }
          control.disabled = uploaded;
        }
        if (uploaded) {
          for (const dialog of section.querySelectorAll('dialog[open]')) dialog.close();
          for (const choices of section.querySelectorAll('.instruction-choices')) choices.dispatchEvent(new Event('change', {bubbles:true}));
        }
      }
      if (note) note.textContent = uploaded ? uploadedMessage : copy[1];
    }
    function clearPreview() {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = undefined;
      image.removeAttribute('src');
      preview.hidden = true;
    }
    async function update() {
      const current = ++version;
      clearPreview();
      const file = input.files[0];
      coverMode.value = defaultMode;
      setUploadedMode(false);
      remove.hidden = !file;
      status.textContent = '';
      input.setCustomValidity(file ? copy[8] : '');
      refreshValidity();
      if (!file) return;
      status.textContent = copy[8];
      let url;
      try {
        const policy = await import(new URL('assets/submission-policy.js', siteRoot));
        if (current !== version) return;
        policy.validateCoverImage(file);
        const { inspectFileHeader } = await import(new URL('assets/securityFirewall.js', siteRoot));
        await inspectFileHeader(file, true);
        if (current !== version) return;
        url = URL.createObjectURL(file);
        previewUrl = url;
        image.src = url;
        await image.decode();
        if (current !== version) return;
        filename.textContent = file.name;
        preview.hidden = false;
        status.textContent = uploadedMessage;
        input.setCustomValidity('');
        coverMode.value = 'upload';
        setUploadedMode(true);
      } catch {
        if (current !== version) return;
        clearPreview();
        const message = file.size > 10_000_000 ? copy[7] : copy[6];
        status.textContent = message;
        input.setCustomValidity(message);
      } finally {
        if (current === version) refreshValidity();
      }
    }
    input.addEventListener('change', update);
    remove.addEventListener('click', () => { input.value = ''; update(); input.focus(); });
    form.addEventListener('reset', () => queueMicrotask(update));
    const observer = new MutationObserver(() => {
      if (!upload.isConnected) { version++; clearPreview(); observer.disconnect(); }
    });
    observer.observe(root, {childList:true, subtree:true});
  }

  function bookInstructions(title, labels, lang, config = {}) {
    const options = config.options || instructionOptions[lang];
    const names = config.fields || instructionFields;
    const hints = config.hints || instructionHints[lang];
    const [done, close, , custom, add] = instructionPickerCopy[lang];
    const fields = names.map((name, index) => {
      const id = `${config.idPrefix || "book"}-instruction-${name}`;
      const label = escape(labels[index]);
      const choices = options[index].map(option => `<label class="instruction-choice"><input type="checkbox" name="${name}" value="${escape(option)}"><span>${escape(option)}</span></label>`).join("");
      return `<div class="instruction-picker" data-instruction-picker="${name}" data-instruction-hint="${escape(hints[index])}">
        <span id="${id}-label" class="instruction-caption">${label}</span>
        <button type="button" class="instruction-trigger" aria-haspopup="dialog" aria-controls="${id}-dialog" aria-expanded="false" aria-labelledby="${id}-label ${id}-trigger"><span id="${id}-trigger">${escape(hints[index])}</span><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4"/></svg></button>
        <div class="instruction-preview" hidden>
          <ul class="instruction-pills" aria-labelledby="${id}-label"></ul>
          <button type="button" class="instruction-view-all" aria-haspopup="dialog" aria-controls="${id}-dialog" hidden>${escape(instructionPreviewCopy[lang][0])}</button>
        </div>
        <dialog class="site-dialog instruction-dialog" id="${id}-dialog" aria-labelledby="${id}-title" aria-describedby="${id}-help">
          <header class="site-dialog-header"><div><h2 id="${id}-title">${label}</h2><p class="instruction-selection-count" role="status" aria-live="polite"></p></div><button type="button" class="site-icon-button site-dialog-close" aria-label="${escape(close)}" autofocus></button></header>
          <div class="instruction-dialog-body">
            <p class="instruction-dialog-help" id="${id}-help">${escape(instructionDialogHelp[lang][name])}</p>
            <div class="instruction-choices" role="group" aria-labelledby="${id}-title">${choices}</div>
            <div class="instruction-custom">
              <label class="form-field"><span>${escape(custom)}</span><input type="text" maxlength="200"></label>
              <button type="button" class="instruction-add">${escape(add)}</button>
            </div>
          </div>
          <footer class="site-dialog-footer site-dialog-actions"><button type="button" class="workflow-submit instruction-done">${escape(done)}</button></footer>
        </dialog>
      </div>`;
    });
    const content = `<div class="create-instructions-grid">${fields.join("")}</div>${config.cover ? "" : config.description || ""}`;
    const coverLayout = config.cover ? `<div class="create-cover-layout"><div class="create-cover-description" data-cover-generated>${config.description || ""}</div><div class="cover-choice-divider" data-cover-generated aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="M4 12h16M8 8l-4 4 4 4m8-8 4 4-4 4"/></svg></div>${config.upload || ""}<div class="create-cover-preferences" data-cover-generated>${content}</div></div>` : "";
    return `<fieldset class="${config.cover ? "create-cover-field" : "create-instructions-field"} create-instructions"><legend>${escape(title)}</legend><div class="create-instructions-body">${config.note ? `<p class="workflow-note cover-note">${escape(config.note)}</p>` : ""}${config.cover ? coverLayout : content}</div></fieldset>`;
  }
  function bindInstructionPickers(form, lang, saved = {}) {
    const [, , remove] = instructionPickerCopy[lang];
    for (const picker of form.querySelectorAll("[data-instruction-picker]")) {
      const name = picker.dataset.instructionPicker;
      const panel = picker.querySelector("dialog");
      const trigger = picker.querySelector(".instruction-trigger");
      const pills = picker.querySelector(".instruction-pills");
      const preview = picker.querySelector(".instruction-preview");
      const more = picker.querySelector(".instruction-view-all");
      const count = picker.querySelector(".instruction-selection-count");
      const caption = trigger.querySelector("span");
      const hint = picker.dataset.instructionHint;
      const [viewAll, selectedLabel] = instructionPreviewCopy[lang];
      let opener = trigger;
      function fitPreview() {
        const items = [...pills.children];
        for (const item of items) item.hidden = false;
        more.hidden = true;
        if (!items.length || !preview.clientWidth) return;
        const widths = items.map(item => item.offsetWidth);
        const totalWidth = widths.reduce((sum, width) => sum + width, 0) + Math.max(0, items.length - 1) * 6;
        if (items.length <= 3 && totalWidth <= preview.clientWidth) return;
        more.textContent = `${viewAll} (+${items.length})`;
        more.hidden = false;
        const available = Math.max(0, preview.clientWidth - more.offsetWidth - 8);
        let used = 0, visible = 0;
        items.forEach((item, index) => {
          const width = widths[index] + (visible ? 6 : 0);
          if (visible >= 3 || used + width > available) item.hidden = true;
          else { used += width; visible++; }
        });
        more.textContent = `${viewAll} (+${items.length - visible})`;
      }
      const menu = panel.querySelector(".instruction-choices");
      const choices = [...menu.querySelectorAll("input")];
      const customInput = panel.querySelector(".instruction-custom input");
      const addButton = panel.querySelector(".instruction-add");
      function appendChoice(value) {
        const row = menu.firstElementChild.cloneNode(true);
        const choice = row.querySelector("input");
        choice.value = value;
        choice.checked = true;
        row.querySelector("span").textContent = value;
        choices.push(choice);
        menu.append(row);
        return choice;
      }
      const prior = saved[name];
      if (typeof prior === "string" && prior) {
        const selected = prior.split("; ");
        for (const value of selected) {
          const choice = choices.find(choice => choice.value === value) || appendChoice(value);
          choice.checked = true;
        }
      }

      function render() {
        const selected = choices.filter(choice => choice.checked);
        preview.hidden = !selected.length;
        caption.textContent = selected.length ? `${hint} (${selected.length})` : hint;
        count.textContent = `${selected.length} ${selectedLabel}`;
        pills.replaceChildren(...selected.map(choice => {
          const pill = document.createElement("li");
          const caption = document.createElement("span");
          const button = document.createElement("button");
          caption.textContent = choice.value;
          button.type = "button";
          button.textContent = "×";
          button.setAttribute("aria-label", `${remove}: ${choice.value}`);
          button.addEventListener("click", () => {
            choice.checked = false;
            choice.dispatchEvent(new Event("change", { bubbles: true }));
            trigger.focus();
          });
          pill.title = choice.value;
          pill.append(caption, button);
          return pill;
        }));
        fitPreview();
      }
      function open(event) {
        if (panel.open) return;
        opener = event?.currentTarget || trigger;
        panel.showModal();
        trigger.setAttribute("aria-expanded", "true");
      }
      function addCustom() {
        const value = customInput.value.trim();
        if (!value) return;
        const key = value.toLocaleLowerCase(lang);
        const choice = choices.find(item => item.value.toLocaleLowerCase(lang) === key) || appendChoice(value);
        choice.checked = true;
        customInput.value = "";
        choice.dispatchEvent(new Event("change", { bubbles: true }));
      }
      addButton.addEventListener("click", () => { addCustom(); customInput.focus(); });
      customInput.addEventListener("keydown", event => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        if (!event.isComposing) addCustom();
      });
      trigger.addEventListener("click", open);
      more.addEventListener("click", open);
      if (typeof ResizeObserver === "function") {
        const observer = new ResizeObserver(() => {
          if (picker.isConnected) fitPreview();
          else observer.disconnect();
        });
        observer.observe(picker);
      }
      document.fonts?.ready.then(() => { if (picker.isConnected) fitPreview(); });
      panel.querySelector(".site-dialog-close").addEventListener("click", () => panel.close());
      panel.querySelector(".instruction-done").addEventListener("click", () => { addCustom(); panel.close(); });
      panel.addEventListener("click", event => { if (event.target === panel) panel.close(); });
      panel.addEventListener("close", () => {
        trigger.setAttribute("aria-expanded", "false");
        (opener.hidden ? trigger : opener).focus({ preventScroll: true });
      });
      menu.addEventListener("change", render);
      form.addEventListener("reset", () => queueMicrotask(render));
      render();
    }
  }
  const pageHero = (kicker, title, lead = "") => `<section class="workflow-hero"><div><p class="eyebrow">${escape(kicker)}</p><h1 title="${escape(title)}">${escape(title)}</h1></div>${lead ? `<p class="lead">${escape(lead)}</p>` : ""}</section>`;
  const backLabels = { en: "Back to book", fr: "Retour au livre", de: "Zurück zum Buch", es: "Volver al libro", pt: "Voltar ao livro", it: "Torna al libro", ro: "Înapoi la carte", pl: "Powrót do książki" };
  const backToBook = (book, lang) => {
    const href = book && ScriptaBookView.model(book, lang).href;
    return href ? `<nav class="workflow-back"><a class="button button-quiet" href="${escape(href)}">${escape(backLabels[lang])}</a></nav>` : "";
  };
  const bookWorkflowHeader = (title, book, lang) => `<div class="book-workflow-header"><p class="eyebrow">${escape(title)}</p>${backToBook(book, lang)}</div>`;
  const workflowCover = (presentation, className) => `<img class="${className}" data-book-cover data-book-id="${escape(presentation.id)}" ${presentation.thumbnail ? `src="${escape(presentation.thumbnail)}"` : ""} alt="" decoding="async">`;
  const agreementTerms = (words) => `<p>${escape(words.contractIntro)}</p><ol>${words.contractItems.map(item => `<li>${escape(item)}</li>`).join("")}</ol><a href="https://creativecommons.org/publicdomain/zero/1.0/" target="_blank" rel="noopener noreferrer">${escape(words.contractLink)}</a>`;
  const submitLabels = {en:'Submit proposal',ro:'Trimite propunerea',fr:'Soumettre la proposition',de:'Vorschlag einreichen',es:'Enviar propuesta',pt:'Enviar proposta',it:'Invia proposta',pl:'Prześlij propozycję'};
  function prepareContributionForm(form, lang) {
    const words=text[lang], section=document.createElement('section');
    section.className='inline-contribution-agreement';
    section.innerHTML=`<details><summary>${escape(words.contractTitle)}</summary><div class="contribution-agreement">${agreementTerms(words)}</div></details><label class="contract-accept"><input type="checkbox" data-contract-accept required><span>${escape(words.contractAccept)}</span></label>`;
    const button=form.querySelector('button[type="submit"]');
    form.insertBefore(section,form.querySelector('.create-form-footer, .animation-contribution-actions') || button);
    button.textContent=submitLabels[lang];
    ScriptaContributionBridge.bindFormValidity(form);
  }

  const bookContext = (book, lang, words) => {
    if (!book) return `<aside class="workflow-context"><p>${escape(words.missingBook)}</p></aside>`;
    return ScriptaBookView.markup(book, {variant: "context", language: lang, actionLabel: words.back});
  };
  const compactBookContext = (book, lang, words, showDescription = true) => {
    if (!book) return `<aside class="workflow-context"><p>${escape(words.missingBook)}</p></aside>`;
    return ScriptaBookView.markup(book, {variant: "compact-context", language: lang, actionLabel: words.back, showDescription});
  };

  const draftPrefix = "scripta-contribution-draft:";
  function readDraft() {
    try {
      const draft = JSON.parse(sessionStorage.getItem(draftPrefix + params().get("draft")));
      if (!draft || typeof draft.subject !== "string" || !Array.isArray(draft.lines) || !Array.isArray(draft.files) || !draft.values || typeof draft.values !== "object") return null;
      const back = new URL(draft.returnUrl);
      if (back.origin !== siteRoot.origin || !back.pathname.startsWith(siteRoot.pathname) || Date.now() - draft.createdAt > 86400000) return null;
      return draft;
    } catch { return null; }
  }
  function restoreDraft(form) {
    const draft = readDraft();
    if (!draft) return;
    const back = new URL(draft.returnUrl);
    if (back.pathname !== location.pathname || back.searchParams.get("book") !== params().get("book")) return;
    const hasInstructionPickers = form.querySelector(".create-instructions");
    for (const [name, value] of Object.entries(draft.values)) {
      if (hasInstructionPickers && pickerFields.includes(name)) continue;
      const input = form.elements.namedItem(name);
      if (input && input.type !== "file" && name !== 'coverMode') input.value = value;
    }
    form._draftFiles = draft.files;
    return draft.values;
  }
  async function submitContribution(subject, lines, lang, form, expectedNames = [], data, kind) {
    if(!form.reportValidity())return;
    const status=form.querySelector('[data-workflow-status]'),button=form.querySelector('button[type="submit"]');
    const accepted=form.querySelector('[data-contract-accept]')?.checked===true;
    if(!accepted)return;
    try {
      let files=[...(form.elements.documents?.files || [])];
      if(!files.length && expectedNames.length) files=await ScriptaContributionBridge.loadDraftFiles(params().get('draft'),expectedNames);
      const values=Object.fromEntries([...(data || new FormData(form))].filter(([,value])=>typeof value==='string'));
      const coverInput = form.elements.coverImage;
      const coverImage = coverInput && !coverInput.matches(':disabled') ? coverInput.files[0] : undefined;
      const submitted=await ScriptaContributionBridge.submitContribution({subject,lines,values,language:lang,returnUrl:location.href,agreementAccepted:accepted,coverImage,kind},files,status,button);
      if(submitted && params().get('draft')) {
        sessionStorage.removeItem(draftPrefix+params().get('draft'));
        await ScriptaContributionBridge.deleteDraftFiles(params().get('draft')).catch(()=>{});
      }
      return submitted;
    } catch(error) {status.textContent=error.message;return false;}
  }
  // This URL remains a read-only destination for existing agreement links.
  // Contributions are submitted exclusively from their original form.
  function renderAgreement(lang) {
    const words=text[lang],draft=readDraft();
    document.title=`${words.contractTitle} · ScriptaHub`;
    root.innerHTML=`${pageHero("ScriptaHub",words.contractTitle)}${draft?`<nav class="workflow-back"><a class="button button-quiet" href="${escape(draft.returnUrl)}">${escape(agreementSteps[lang][1])}</a></nav>`:''}<section class="agreement-page"><div class="contribution-agreement">${agreementTerms(words)}</div></section>`;
  }

  const proposalLabels = {
    en: ["Propose a derived book", "Build on this book with a new direction, audience or perspective.", "What should the derived book retain, change or add?", "Describe the new purpose, audience, scope and relationship to the source book.", "Suggest an animation", "This book has no animation yet. Help shape its introduction.", "Improve this presentation", "What would make this book introduction clearer or more compelling?", "Your suggestion", "Suggest the opening, distinctive ideas, visual approach or changes to a scene; include a timestamp if useful."],
    ro: ["Propune o carte derivată", "Pornește de la această carte cu o nouă direcție, perspectivă sau un alt public.", "Ce ar trebui păstrat, schimbat sau adăugat?", "Descrie scopul, publicul, conținutul și legătura cu această carte.", "Propune o animație", "Această carte nu are încă o animație. Ajută la conturarea prezentării.", "Îmbunătățește prezentarea", "Cum ar putea această introducere să fie mai clară sau mai convingătoare?", "Sugestia ta", "Propune deschiderea, ideile distinctive, stilul vizual sau modificarea unei scene; indică momentul dacă este util."],
    fr: ["Proposer un livre dérivé", "Développez ce livre pour un nouveau public, une autre direction ou perspective.", "Que faut-il conserver, modifier ou ajouter ?", "Décrivez l’objectif, le public, le périmètre et le lien avec le livre source.", "Proposer une animation", "Ce livre n’a pas encore d’animation. Aidez à concevoir son introduction.", "Améliorer cette présentation", "Comment rendre cette introduction plus claire ou plus convaincante ?", "Votre suggestion", "Proposez une ouverture, des idées distinctives, une approche visuelle ou une modification de scène ; précisez le moment si utile."],
    de: ["Ein abgeleitetes Buch vorschlagen", "Entwickeln Sie dieses Buch für eine neue Zielgruppe, Richtung oder Perspektive weiter.", "Was soll erhalten, geändert oder ergänzt werden?", "Beschreiben Sie Zweck, Zielgruppe, Umfang und Bezug zum Ausgangsbuch.", "Eine Animation vorschlagen", "Dieses Buch hat noch keine Animation. Gestalten Sie seine Einführung mit.", "Diese Präsentation verbessern", "Wie könnte diese Bucheinführung klarer oder überzeugender werden?", "Ihr Vorschlag", "Schlagen Sie einen Einstieg, besondere Ideen, eine Bildsprache oder Szenenänderungen vor; nennen Sie bei Bedarf einen Zeitpunkt."],
    es: ["Proponer un libro derivado", "Desarrolla este libro con otra dirección, público o perspectiva.", "¿Qué debería conservar, cambiar o añadir?", "Describe el propósito, público, alcance y relación con el libro original.", "Proponer una animación", "Este libro aún no tiene animación. Ayuda a diseñar su introducción.", "Mejorar esta presentación", "¿Cómo podría esta introducción ser más clara o convincente?", "Tu sugerencia", "Propón la apertura, ideas distintivas, enfoque visual o cambios en una escena; indica el momento si resulta útil."],
    pt: ["Propor um livro derivado", "Desenvolva este livro para outro público, direção ou perspectiva.", "O que deve ser mantido, alterado ou acrescentado?", "Descreva o objetivo, público, âmbito e relação com o livro original.", "Propor uma animação", "Este livro ainda não tem animação. Ajude a criar a sua introdução.", "Melhorar esta apresentação", "Como tornar esta introdução mais clara ou convincente?", "A sua sugestão", "Sugira a abertura, ideias distintivas, abordagem visual ou alterações numa cena; indique o momento se for útil."],
    it: ["Proponi un libro derivato", "Sviluppa questo libro per un nuovo pubblico, una direzione o una prospettiva diversa.", "Cosa dovrebbe conservare, cambiare o aggiungere?", "Descrivi scopo, pubblico, ambito e rapporto con il libro di origine.", "Proponi un’animazione", "Questo libro non ha ancora un’animazione. Aiuta a idearne l’introduzione.", "Migliora questa presentazione", "Come rendere questa introduzione più chiara o convincente?", "Il tuo suggerimento", "Proponi l’apertura, idee distintive, stile visivo o modifiche a una scena; indica il momento se utile."],
    pl: ["Zaproponuj książkę pochodną", "Rozwiń tę książkę dla nowych odbiorców, w nowym kierunku lub z innej perspektywy.", "Co należy zachować, zmienić lub dodać?", "Opisz cel, odbiorców, zakres i związek z książką źródłową.", "Zaproponuj animację", "Ta książka nie ma jeszcze animacji. Pomóż zaplanować jej wprowadzenie.", "Ulepsz tę prezentację", "Jak uczynić to wprowadzenie jaśniejszym lub bardziej przekonującym?", "Twoja sugestia", "Zaproponuj początek, wyróżniające idee, oprawę wizualną lub zmiany sceny; w razie potrzeby podaj czas."],
  };

  function creationData(form, lang) {
    const data = new FormData(form);
    const description = String(data.get("description") || "").trim();
    if (data.has("description")) data.set("description", description);
    const sections = pickerFields.flatMap((name, index) => {
      const value = data.getAll(name).join("; ");
      if (!value) return [];
      data.set(name, value);
      return index < instructionFields.length ? [`${instructionLabels[lang][index]}:\n${value}`] : [];
    });
    if (data.get('coverMode') === 'upload') {
      for (const name of [...coverFields, 'coverDescription']) data.delete(name);
    } else data.set("coverDescription", String(data.get("coverDescription") || "").trim());
    if (data.has("description")) data.set("prompt", [description, ...sections].join("\n\n"));
    return data;
  }
  const creationCopy = {
    en: {
      title: "Create a book", manuscript: "Upload a manuscript", prompt: "Generate with AI",
      manuscriptHint: "Publish a PDF or DOCX manuscript. Adjust its presentation and earn credits after publication.",
      promptHint: "Describe your book and give the AI editorial direction. Generation uses credits.",
      layout: "Reader layout", sourceLayout: "Standard reader layout", reflow: "Fit tables and images to the screen",
      typography: "Typography", sourceType: "Standard reader typography", readable: "Use reader-friendly spacing and type size",
      displayedTitle: "Display title (optional)", creditCost: count => `Cost to generate: ${count} ${count === 1 ? 'credit' : 'credits'}`,
      unavailable: "The credit cost is unavailable. Reload to try again.", loading: "Loading credit cost…",
      sendManuscript: "Submit manuscript", sendPrompt: "Generate book",
    },
    ro: {
      title: "Creează o carte", manuscript: "Încarcă un manuscris", prompt: "Generează cu AI",
      manuscriptHint: "Publică un manuscris PDF sau DOCX. Ajustează afișarea și primești credite după publicare.",
      promptHint: "Descrie cartea și dă-i modelului indicații editoriale. Generarea consumă credite.",
      layout: "Afișarea în cititor", sourceLayout: "Aranjare standard", reflow: "Adaptează tabelele și imaginile la ecran",
      typography: "Tipografie", sourceType: "Tipografie standard", readable: "Folosește caractere și spațiere pentru citire pe ecran",
      displayedTitle: "Titlu afișat (opțional)", creditCost: count => `Cost de generare: ${count} ${count === 1 ? 'credit' : 'credite'}`,
      unavailable: "Costul în credite nu este disponibil. Reîncarcă pagina.", loading: "Se încarcă costul în credite…",
      sendManuscript: "Trimite manuscrisul", sendPrompt: "Generează cartea",
    }
  };
  const costNotice = (form, lang, key) => {
    const copy = creationCopy[lang] || creationCopy.en;
    const notice = form.querySelector('[data-creation-cost]');
    let cost;
    async function load() {
      form.dataset.contributionReady = 'false';
      form.updateContributionState?.();
      notice.textContent = copy.loading;
      try {
        const response = await fetch(new URL('api/dashboard/points-policy',siteRoot),{cache:'no-store'});
        if (!response.ok) throw Error();
        cost = (await response.json())[key];
        if (!Number.isSafeInteger(cost) || cost < 0) throw Error();
        notice.textContent = key === 'animationCost'
          ? (lang === 'ro' ? `Costul sugestiei: ${cost} ${cost === 1 ? 'credit' : 'credite'}`
            : `Suggestion cost: ${cost} ${cost === 1 ? 'credit' : 'credits'}`)
          : copy.creditCost(cost);
        form.dataset.contributionReady = 'true';
      } catch {
        cost = undefined;
        notice.textContent = copy.unavailable;
      }
      form.updateContributionState?.();
    }
    void load();
    return {value: () => cost, load};
  };
  const creationForm = (contents, label, lang, attrs = '') =>
    `<section class="workflow-layout create-workflow-layout" ${attrs}><form class="workflow-form create-workflow-form" data-workflow-form><div class="form-grid create-form-grid">${contents}</div><div class="create-form-footer"><p class="workflow-note">${escape(ScriptaContributionBridge.note(lang))}</p><button class="workflow-submit" type="submit">${escape(label)}</button></div><p class="workflow-status" data-workflow-status aria-live="polite"></p></form></section>`;
  const sourceDocuments = (lang, id, required = false) => `<label class="form-file-field">
    <input class="form-file-input" type="file" name="documents" accept=".pdf,.docx" multiple${required ? ' required' : ''} aria-labelledby="${id}-file-label" aria-describedby="${id}-file-formats">
    <span class="manuscript-file-caption">
      <span class="form-file-label" id="${id}-file-label">${escape(text[lang].files)}${required ? '<span class="required-indicator" aria-hidden="true"> *</span>' : ''}</span>
      <span class="form-file-hint" id="${id}-file-formats">PDF, DOCX</span>
    </span>
    <span class="form-file-picker">${escape(createFieldLabels[lang].chooseFiles)}</span>
    <span class="form-file-selection" data-file-selection aria-live="polite"></span>
  </label>`;

  function showSelectedDocuments(form) {
    const documents = form.elements.documents;
    const selection = form.querySelector('[data-file-selection]');
    documents.addEventListener('change', () => {
      const list = document.createElement('ul');
      for (const file of documents.files) {
        const item = document.createElement('li');
        item.textContent = file.name;
        list.append(item);
      }
      selection.replaceChildren(...(list.childElementCount ? [list] : []));
    });
  }

  const bookLanguageLabels = {
    en: "Book language", fr: "Langue du livre", de: "Buchsprache", es: "Idioma del libro",
    pt: "Idioma do livro", it: "Lingua del libro", ro: "Limba cărții", pl: "Język książki",
  };

  function renderCreate(lang) {
    const words = text[lang], copy = creationCopy[lang] || creationCopy.en, fields = createFieldLabels[lang];
    const [descriptionLabel, descriptionHint] = descriptionCopy[lang];
    const kinds = ['manuscript','book-proposal'];
    const covers = kind => `<input type="hidden" name="coverMode" value="generate"><section class="create-cover-panel">${bookCover(lang,kind)}</section>`;
    const select = (name, label, options, {selected, fieldClass = ''} = {}) => `<label class="form-field${fieldClass ? ' ' + fieldClass : ''}"><span>${escape(label)}</span><select name="${name}">${options.map(([value,caption]) => `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(caption)}</option>`).join('')}</select></label>`;
    const manuscript = `<div class="create-book-brief">
      ${field(copy.displayedTitle,"titles","text",false,fields.titleHint,false,"create-title-field")}
      ${sourceDocuments(lang, 'manuscript', true)}
      ${select('readerLayout',copy.layout,[['source',copy.sourceLayout],['reflow',copy.reflow]])}
      ${select('readerTypography',copy.typography,[['source',copy.sourceType],['readable',copy.readable]])}
    </div>
      ${covers('manuscript')}`;
    const prompt = `<div class="create-book-brief">
      ${field(fields.title,"titles","text",false,fields.titleHint,false,"create-title-field")}
      ${select('bookLanguage', bookLanguageLabels[lang], supportedLanguages.map(({code,name}) => [code,name]), {selected:lang,fieldClass:'create-language-field'})}
      ${textarea(descriptionLabel,"description",descriptionHint,true,"create-description-field")}
    </div>
      <section class="create-preferences-panel">${bookInstructions(words.prompt,instructionLabels[lang],lang)}</section>${covers('book-proposal')}<p class="workflow-note create-cost" data-creation-cost role="status"></p>`;
    document.title = `${copy.title} · ScriptaHub`;
    const choices = [[copy.manuscript,copy.manuscriptHint,'<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"/>'],
      [copy.prompt,copy.promptHint,'<path d="M12 2l2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5z"/>']];
    root.innerHTML = `<section class="workflow-hero"><h1>${escape(copy.title)}</h1></section><div class="create-methods">${choices.map(([title,hint,icon],index) =>
      `<button type="button" class="create-method" data-method="${kinds[index]}" aria-controls="create-${kinds[index]}" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg><span><strong>${escape(title)}</strong><span>${escape(hint)}</span></span></button>`).join('')}</div>
      ${creationForm(manuscript,copy.sendManuscript,lang,'id="create-manuscript" data-create-mode="manuscript" hidden')}
      ${creationForm(prompt,copy.sendPrompt,lang,'id="create-book-proposal" data-create-mode="book-proposal" hidden')}`;
    const cards = [...root.querySelectorAll('[data-method]')];
    const sections = [...root.querySelectorAll('[data-create-mode]')];
    function selectMode(kind) {
      for (const card of cards) card.setAttribute('aria-expanded',String(card.dataset.method === kind));
      for (const section of sections) section.hidden = section.dataset.createMode !== kind;
    }
    for (const card of cards) card.onclick = () => selectMode(card.dataset.method);
    for (const section of sections) {
      const kind = section.dataset.createMode, form = section.querySelector('form');
      bindInstructionPickers(form,lang);
      bindCoverUpload(form,lang);
      prepareContributionForm(form,lang);
      form.querySelector('[type="submit"]').textContent = kind === 'manuscript' ? copy.sendManuscript : copy.sendPrompt;
      const cost = kind === 'book-proposal' ? costNotice(form,lang,'promptBookCost') : null;
      if (form.elements.documents) showSelectedDocuments(form);
      form.addEventListener('submit',async event => {
        event.preventDefault();
        if (section.hidden || form.dataset.contributionReady === 'false') return;
        const data = creationData(form,lang);
        if (cost) data.set('confirmedCost',String(cost.value()));
        const received = await submitContribution(words.createSubject,[],lang,form,[],data,kind);
        if (!received?.duplicateOf && (received?.bookId || received?.state === 'waiting_for_security_firewall')) {
          const destination = new URL('account/dashboard.html',siteRoot);
          destination.search = new URLSearchParams({lang,tab:'books',...(received.bookId ? { book:received.bookId } : {})});
          location.assign(destination.href);
        } else if (cost && form.dataset.refreshContributionCost === 'true') {
          delete form.dataset.refreshContributionCost;
          await cost.load();
        }
      });
    }
    selectMode('manuscript');
  }

  function renderFork(lang) {
    const book = activeBook(), labels = proposalLabels[lang], fields = createFieldLabels[lang];
    const header = bookWorkflowHeader(labels[0], book, lang);
    if (!book) { root.innerHTML = `${header}<p class="workflow-message">${escape(text[lang].missingBook)}</p>`; return; }
    document.title = `${labels[0]} · ScriptaHub`;
    const inputs = field(fields.title,"titles","text",true,fields.titleHint,false,"create-title-field")
      + textarea(labels[2],"prompt",labels[3],true,"create-instructions-field")
      + '<p data-creation-cost class="workflow-note" role="status"></p>';
    root.innerHTML = header + `<p class="fork-guidance">${escape(labels[1])}</p>`
      + `<div class="fork-source">${compactBookContext(book,lang,text[lang],false)}</div>`
      + creationForm(inputs,submitLabels[lang],lang);
    const form = root.querySelector('form');
    restoreDraft(form);
    prepareContributionForm(form,lang);
    const cost = costNotice(form,lang,'forkCost');
    form.onsubmit = async event => {
      event.preventDefault();
      if (cost.value() === undefined) return;
      const data = new FormData(form);
      data.set('sourceEdition',book.currentEdition || book.animation?.edition || 'edition-1');
      data.set('confirmedCost',String(cost.value()));
      await submitContribution('ScriptaHub derived book proposal',[`Source book ID: ${book.id}`],lang,form,[],data);
      if (form.dataset.refreshContributionCost === 'true') {
        delete form.dataset.refreshContributionCost;
        await cost.load();
      }
    };
  }

  const revisionLabels = {
    en: ['Propose changes', 'Annotate passages', 'General changes', 'Describe broader edits to the book, such as a new section or a revised chapter.'],
    ro: ['Propune modificări', 'Adnotează pasaje', 'Modificări generale', 'Descrie schimbările de ansamblu, de exemplu o secțiune nouă sau rescrierea unui capitol.'],
    fr: ['Proposer des modifications', 'Annoter des passages', 'Modifications générales', 'Décrivez les changements d’ensemble, par exemple une nouvelle section ou la révision d’un chapitre.'],
    de: ['Änderungen vorschlagen', 'Textstellen kommentieren', 'Allgemeine Änderungen', 'Beschreibe größere Änderungen, etwa einen neuen Abschnitt oder ein überarbeitetes Kapitel.'],
    es: ['Proponer cambios', 'Anotar pasajes', 'Cambios generales', 'Describe cambios amplios, como una sección nueva o la revisión de un capítulo.'],
    pt: ['Propor alterações', 'Anotar passagens', 'Alterações gerais', 'Descreva alterações mais amplas, como uma nova secção ou a revisão de um capítulo.'],
    it: ['Proponi modifiche', 'Annota i passaggi', 'Modifiche generali', 'Descrivi interventi più ampi, come una nuova sezione o la revisione di un capitolo.'],
    pl: ['Zaproponuj zmiany', 'Dodaj uwagi do fragmentów', 'Zmiany ogólne', 'Opisz szersze zmiany, na przykład nową sekcję lub przeredagowanie rozdziału.'],
  };
  const changeCoverLabels = {
    en:'Change the cover', ro:'Schimbă coperta', fr:'Modifier la couverture', de:'Cover ändern',
    es:'Cambiar la portada', pt:'Alterar a capa', it:'Cambia la copertina', pl:'Zmień okładkę',
  };
  function renderRevisionProposal(book, lang) {
    const words = text[lang];
    const [title, annotate, general, generalHint] = revisionLabels[lang];
    const header = bookWorkflowHeader(title, book, lang);
    if (!book) { root.innerHTML = `${header}<p class="workflow-message">${escape(words.missingBook)}</p>`; return; }
    document.title = `${title} · ScriptaHub`;
    const presentation = ScriptaBookView.model(book, lang);
    const reader = ScriptaReading.readingUrl(book, lang, 'read', lang, siteRoot);
    const bookLanguage = reader?.searchParams.get('language')
      || (book.editions?.[lang] ? lang : book.editions?.en ? 'en' : Object.keys(book.editions || {})[0]) || lang;
    const annotations = reader ? `<button type="button" class="button button-quiet button-no-icon revision-annotation-trigger" aria-expanded="false" aria-controls="revision-annotation-editor">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v16l4-4h8m-2-6 6-6 3 3-6 6-4 1 1-4Z"/></svg>
        <span>${escape(annotate)} <span data-annotation-count aria-live="polite"></span></span>
        <svg class="revision-annotation-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
      </button>` : '';
    const inputs = `<section class="create-cover-panel">
      <label class="contract-accept"><input type="checkbox" data-replace-cover aria-controls="revision-cover-options"> <span>${escape(changeCoverLabels[lang])}</span></label>
      <fieldset id="revision-cover-options" class="revision-cover-options" hidden disabled>
        <input type="hidden" name="coverMode" value="generate">
        ${bookCover(lang, 'revision')}
      </fieldset>
    </section>
    <div class="create-book-brief">
      ${textarea(general, 'feedback', generalHint, false, 'create-description-field', 16000)}
      ${textarea(words.sources, 'sources', words.sourcesHint, false, 'revision-sources-field', 16000)}
      <div class="revision-documents">
        ${sourceDocuments(lang, 'revision')}
        ${annotations}
      </div>
      ${reader ? '<div id="revision-annotation-editor" data-annotation-editor hidden></div>' : ''}
    </div>`;
    const cover = workflowCover(presentation, "revision-current-cover");
    const description = presentation.description ? `<p class="revision-hero-description">${escape(presentation.description)}</p>` : '';
    root.innerHTML = header + `<section class="workflow-hero revision-hero">${cover}<div class="revision-hero-copy">
      <h1 title="${escape(presentation.title)}">${escape(presentation.title)}</h1>${description}
    </div></section>`
      + creationForm(inputs, submitLabels[lang], lang);
    const form = root.querySelector('form');
    showSelectedDocuments(form);
    const changeCover = form.querySelector('[data-replace-cover]');
    const coverOptions = form.querySelector('#revision-cover-options');
    changeCover.addEventListener('change', () => {
      coverOptions.disabled = coverOptions.hidden = !changeCover.checked;
    });
    function updateReady() {
      form.dataset.contributionReady = String(Boolean(form.elements.feedback.value.trim() || form.elements.annotations?.value || changeCover.checked));
    }
    form.addEventListener('input', updateReady);
    form.addEventListener('change', updateReady);
    updateReady();
    prepareContributionForm(form, lang);
    bindInstructionPickers(form, lang);
    bindCoverUpload(form, lang);
    const editor = root.querySelector('[data-annotation-editor]');
    if (editor) {
      const trigger = form.querySelector('.revision-annotation-trigger');
      trigger.addEventListener('click', () => {
        const opening = editor.hidden;
        editor.hidden = !opening;
        trigger.setAttribute('aria-expanded', String(opening));
      });
      import('./suggest.js?v=book-styles-1').then(({renderSuggest}) => {
        if (editor.isConnected) return renderSuggest({root:editor,form,book,lang,siteRoot,words});
      }).catch(() => { editor.textContent = 'Could not open the annotation editor. Reload to try again.'; });
    }
    form.onsubmit = async event => {
      event.preventDefault();
      updateReady();
      if (form.dataset.contributionReady === 'false') return;
      const data = creationData(form, lang);
      if (!changeCover.checked) data.delete('coverDescription');
      const received = await submitContribution(words.feedbackSubject, [`Book ID: ${book.id}`], form.dataset.annotationLanguage || bookLanguage, form, [], data, 'edit');
      if (!received?.duplicateOf && (received?.bookId || received?.state === 'waiting_for_security_firewall')) {
        const destination = new URL('account/dashboard.html', siteRoot);
        destination.search = new URLSearchParams({lang, tab:'books', ...(received.bookId ? { book:received.bookId } : {})});
        location.assign(destination.href);
      }
    };
  }

  async function renderAnnotationRecheck(book,lang) {
    const [{dashboardText}, {renderSuggest}] = await Promise.all([
      import('./dashboard-copy.js?v=edition-recheck-1'), import('./suggest.js?v=book-styles-1'),
    ]);
    const t = key => dashboardText(lang,key);
    const title = t('Confirm correction');
    root.innerHTML = bookWorkflowHeader(title,book,lang);
    const status = document.createElement('p');
    status.className = 'workflow-status';
    status.setAttribute('role','status');
    root.append(status);
    const endpoint = new URL('api/dashboard/recheck-annotation',siteRoot);
    const changeId = params().get('recheck'), annotationId = params().get('annotation');
    const request = async (url,options) => {
      const response = await fetch(url,{credentials:'same-origin',cache:'no-store',...options});
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw Error(t(result.error || 'Request failed'));
      return result;
    };
    try {
      const lookup = new URL(endpoint);
      lookup.search = new URLSearchParams({changeId,annotationId});
      const {bookId,item} = await request(lookup);
      if (!book || book.id !== bookId) throw Error(text[lang].missingBook);
      const form = document.createElement('form');
      form.className = 'workflow-form create-workflow-form';
      const editor = document.createElement('section');
      form.append(editor);
      root.append(form);
      await renderSuggest({root:editor,form,book,lang,siteRoot,words:text[lang],recheck:{
        item,
        async confirm(selection,revision) {
          await request(endpoint,{method:'POST',headers:{'content-type':'application/json'},
            body:JSON.stringify({changeId,annotationId,selection,revision})});
          const destination = new URL('account/dashboard.html',siteRoot);
          destination.search = new URLSearchParams({lang,tab:'books',book:bookId,dialog:'requests'});
          location.assign(destination.href);
        }
      }});
    } catch (error) {
      status.textContent = error.message;
    }
  }

  function renderFeedback(lang, animation = false) {
    if (!animation) {
      if (params().has('recheck')) void renderAnnotationRecheck(activeBook(),lang);
      else renderRevisionProposal(activeBook(), lang);
      return;
    }
    const labels = proposalLabels[lang];
    const existing = Boolean(activeBook()?.animation);
    const words = {...text[lang], feedbackTitle: labels[existing ? 6 : 4], promise: labels[existing ? 7 : 5], feedback: labels[8], feedbackHint: labels[9], feedbackSubject: existing ? "ScriptaHub animation improvement" : "ScriptaHub animation proposal"};
    const book = activeBook();
    if (!document.body.dataset.animationBook) document.title = `${words.feedbackTitle} · ScriptaHub`;
    const embedded = Boolean(document.body.dataset.animationBook);
    const bookTitle = book ? ScriptaBookView.model(book, lang).title : "";
    const animationContext = book ? ScriptaBookView.markup(book, {variant: "compact-context", language: lang, showTitle: false, showCategory: true, scrollDescription: true}) : "";
    root.classList.add("animation-contribution");
    root.innerHTML = `${embedded ? `<h2>${escape(words.feedbackTitle)}</h2>` : bookWorkflowHeader(words.feedbackTitle, book, lang)}
      <section class="workflow-layout animation-contribution-layout">
        ${bookTitle ? `<h${embedded ? 3 : 2} class="book-workflow-title">${escape(bookTitle)}</h${embedded ? 3 : 2}>` : ""}
        ${animationContext ? `<div class="animation-book-reminder">${animationContext}</div>` : ""}
        <form class="workflow-form" data-workflow-form>
          <p class="animation-contribution-question">${escape(words.promise)}</p>
          <div class="form-grid animation-contribution-fields">
            ${textarea(words.feedback, "feedback", words.feedbackHint, true)}
            ${textarea(words.sources, "sources", words.sourcesHint)}
          </div>
          <div class="animation-contribution-actions">
            ${book ? '<p class="animation-contribution-cost" data-creation-cost role="status"></p>' : ''}
            <button class="workflow-submit" type="submit"${book ? "" : " disabled"}>${escape(submitLabels[lang])}</button>
          </div>
          <p class="workflow-status" data-workflow-status aria-live="polite"></p>
        </form>
      </section>`;
    const form = root.querySelector("form");
    restoreDraft(form);
    form.dataset.contributionReady=String(Boolean(book));
    prepareContributionForm(form,lang);
    const cost = book ? costNotice(form,lang,'animationCost') : null;
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (!book || cost?.value() === undefined || !form.reportValidity()) return;
      const data = new FormData(form);
      data.set('confirmedCost',String(cost.value()));
      const lines = [
        `Book ID: ${book.id}`, `Book: ${book.title[lang] || book.title.en}`, `Book directory: ${book.directory}`, `Edition language: ${lang}`,
        `Contribution type: ${existing ? "Animation improvement" : "Animation proposal"}`,
        `Animation source edition: ${book.animation?.edition || "Not yet produced"}`, `Animation file: ${book.animation?.shf || "None"}`,
        "PROPOSED CHANGE / FEEDBACK", data.get("feedback") || "", "", "SOURCES / CONTEXT", data.get("sources") || "",
      ];
      await submitContribution(`${words.feedbackSubject}: ${book.title[lang] || book.title.en}`, lines, lang, form, [], data, 'animation');
      if (form.dataset.refreshContributionCost === 'true') {
        delete form.dataset.refreshContributionCost;
        await cost.load();
      }
    });
  }

  const editionLanguageLabels = {
    en:'Edition language', ro:'Limba ediției', fr:'Langue de l’édition', de:'Sprache der Ausgabe',
    es:'Idioma de la edición', pt:'Idioma da edição', it:'Lingua dell’edizione', pl:'Język wydania',
  };
  function editionDownloads(book, edition, lang) {
    const words = text[lang], readingWords = ScriptaReading.labels[lang];
    const languages = [...new Set([...Object.keys(edition.pdf || {}), ...Object.keys(edition.readers || {})])]
      .filter(code => edition.pdf?.[code] || Object.values(edition.readers?.[code] || {}).some(Boolean));
    if (!languages.length) return '';
    const selected = languages.includes(lang) ? lang : languages.includes('en') ? 'en' : languages[0];
    const languageName = code => supportedLanguages.find(item => item.code === code)?.name || code;
    const selector = languages.length > 1
      ? `<select data-edition-language aria-label="${escape(editionLanguageLabels[lang])}">${languages.map(code =>
        `<option value="${escape(code)}"${code === selected ? ' selected' : ''}>${escape(languageName(code))}</option>`).join('')}</select>`
      : `<span class="workflow-note">${escape(languageName(selected))}</span>`;
    const path = file => `../${escape(book.directory)}/${escape(file)}`;
    const actions = languages.map(code => {
      const pdf = edition.pdf?.[code];
      const downloads = pdf ? `<a href="${path(pdf)}" download="${escape(ScriptaReading.pdfDownloadName(ScriptaBookView.model(book, code).title, edition.number))}">${escape(words.download)}</a>` : '';
      const readers = Object.entries(edition.readers?.[code] || {}).filter(([, file]) => file).map(([format, file]) =>
        `<a href="${path(file)}">${escape(format === 'shortContent' ? readingWords.short : readingWords.full)}</a>`).join('');
      return `<div class="edition-language-actions" data-edition-actions="${escape(code)}"${code === selected ? '' : ' hidden'}>${downloads}${readers}</div>`;
    }).join('');
    return `<div class="edition-downloads">${selector}${actions}</div>`;
  }

  async function renderEditions(lang) {
    const words = text[lang];
    const book = activeBook();
    const presentation = book && ScriptaBookView.model(book, lang);
    const bookTitle = presentation?.title;
    const header = bookWorkflowHeader(words.editionsTitle, book, lang);
    document.title = `${words.editionsTitle} · ${bookTitle || "ScriptaHub"}`;
    if (!book) {
      root.innerHTML = `${header}<p class="workflow-message">${escape(words.missingBook)}</p>`;
      return;
    }
    root.innerHTML = `${header}<h2 class="book-workflow-title">${escape(bookTitle)}</h2><section class="editions-list" data-editions-list><p class="workflow-message">…</p></section>`;
    const list = root.querySelector("[data-editions-list]");
    try {
      const response = await fetch(`../${book.directory}/book.json`);
      if (!response.ok) throw new Error(String(response.status));
      const {history} = await response.json();
      if (!list.isConnected) return;
      list.innerHTML = [...history.editions].sort((a, b) => Number(b.number) - Number(a.number)).map((edition) => {
        const preparing = edition.status === "preparing";
        const isCurrent = edition.id === history.currentEdition;
        const current = preparing ? `<span class="publication-status">${escape(globalThis.ScriptaReading.preparationLabels[lang])}</span>` : isCurrent ? `<span class="edition-date">${escape(words.current)}</span>` : "";
        const label = edition.label?.[lang] || edition.label?.en || `Edition ${edition.number}`;
        const changes = edition.changes?.[lang] || edition.changes?.en || "";
        const date = preparing ? "" : edition.datePrecision === "year" ? edition.publishedAt.slice(0, 4) : new Intl.DateTimeFormat(lang, { dateStyle: "long" }).format(new Date(`${edition.publishedAt}T12:00:00`));
        const coverPath = edition.covers?.[lang] || edition.covers?.en || Object.values(edition.covers || {}).find(Boolean);
        const coverUrl = coverPath ? `../${book.directory}/${coverPath}` : isCurrent ? presentation.thumbnail : '';
        const cover = `<img class="edition-history-cover" data-book-cover data-book-id="${escape(book.id)}" ${coverUrl ? `src="${escape(coverUrl)}"` : ""} alt="${escape(`${bookTitle} · ${label}`)}" loading="lazy">`;
        return `<article class="edition-card">${cover}
          <div class="edition-card-details">
            <div class="edition-card-toolbar">
              <div class="edition-card-meta">${current}${date ? `<time class="edition-date" datetime="${escape(edition.publishedAt)}">${escape(date)}</time>` : ""}</div>
              ${editionDownloads(book, edition, lang)}
            </div>
            <h3>${escape(label)}</h3>
            <p class="edition-changes"><strong>${escape(words.changes)}:</strong> ${escape(changes)}</p>
          </div>
        </article>`;
      }).join("");
      list.addEventListener('change', ({target}) => {
        if (!target.matches('[data-edition-language]')) return;
        for (const actions of target.parentElement.querySelectorAll('[data-edition-actions]')) {
          actions.hidden = actions.dataset.editionActions !== target.value;
        }
      });
    } catch {
      list.innerHTML = `<p class="workflow-message">${escape(words.loadError)}</p>`;
    }
  }

  const contributionLink = (name, href) => {
    try { const url = new URL(href); if (!["https:", "http:"].includes(url.protocol)) return escape(name); return `<a href="${escape(url.href)}" rel="noopener noreferrer">${escape(name)}</a>`; }
    catch { return escape(name); }
  };
  function contributionDescription(value) {
    return (Array.isArray(value) ? value : [value || ""]).map(part => typeof part === "string" ? escape(part) : contributionLink(part.label, part.url)).join("");
  }
  function contributionCard(release, lang) {
    const label = release.label?.[lang] || release.label?.en || release.edition;
    const entries = release.entries.map(entry => `<li class="contributor-entry">
      <strong>${contributionLink(entry.name, entry.url)}</strong>
      <p>${contributionDescription(entry.description?.[lang] || entry.description?.en)}</p>
    </li>`).join("");
    return `<article class="contribution-edition" data-contribution-edition="${escape(release.edition)}">
      <h3>${escape(label)}</h3>
      <ul class="contribution-entries" role="list">${entries}</ul>
    </article>`;
  }

  async function renderCollaborators(lang) {
    const [{dashboardText}, {creditedEditions, revealCollaboratorManagement}] = await Promise.all([
      import(new URL("assets/dashboard-copy.js?v=published-contributions-1", siteRoot)),
      import(new URL("assets/book-collaborators.js", siteRoot)),
    ]);
    const book = activeBook(), words = text[lang], title = dashboardText(lang, "Collaborators");
    const presentation = book && ScriptaBookView.model(book, lang);
    const bookTitle = presentation?.title;
    const header = bookWorkflowHeader(title, book, lang);
    document.title = `${title} · ${bookTitle || "ScriptaHub"}`;
    if (!book) { root.innerHTML = `${header}<p class="workflow-message">${escape(words.missingBook)}</p>`; return; }
    const releases = creditedEditions(book).sort((a,b) => Number(b.number) - Number(a.number));
    const credits = releases.map(release => contributionCard(release, lang)).join("");
    root.innerHTML = `${header}
      <div class="collaborators-book">
        ${workflowCover(presentation, "collaborators-cover")}
        <div class="collaborators-book-copy">
          <h1 class="book-workflow-title">${escape(bookTitle)}</h1>
          ${presentation.description ? `<p class="collaborators-description">${escape(presentation.description)}</p>` : ""}
        </div>
      </div>
      <section class="contributors-list" aria-labelledby="published-contributions">
        <div class="contributors-heading">
          <h2 id="published-contributions">${escape(dashboardText(lang, "Published contributions"))}</h2>
          <a class="button button-quiet" data-manage-book-collaborators hidden>${escape(dashboardText(lang, "Manage collaborator access"))}</a>
        </div>
        ${credits
          ? `<p class="contributors-scope">${escape(dashboardText(lang, "People and organizations credited in each published edition."))}</p>${credits}`
          : `<p class="contributors-scope">${escape(dashboardText(lang, "No published contributions listed."))}</p>`}
      </section>`;
    void revealCollaboratorManagement(root.querySelector("[data-manage-book-collaborators]"), siteRoot, book.id, lang);
  }

  function renderTranslation(lang) {
    const reading = globalThis.ScriptaReading;
    const words = reading.labels[lang];
    const book = activeBook();
    document.title = `${words.title} · ScriptaHub`;
    if (!book) {
      root.innerHTML = `${pageHero("ScriptaHub", words.title, words.lead)}<p class="workflow-message">${escape(words.missing)}</p><a class="button" href="../index.html?lang=${lang}">ScriptaHub</a>`;
      return;
    }
    const target = reading.locale(params().get("target") || lang);
    const format = reading.formatName(params().get("format"));
    root.innerHTML = `${backToBook(book, lang)}${pageHero("ScriptaHub", words.title, words.lead)}<section class="workflow-layout"><form class="workflow-form" data-translation-form><div class="form-grid"><label class="form-field"><span>${escape(words.target)}</span><select name="target">${supportedLanguages.map(({ code, name }) => `<option value="${code}"${code === target ? " selected" : ""}>${escape(name)}</option>`).join("")}</select></label><label class="form-field"><span>${escape(words.format)}</span><select name="format"><option value="read"${format === "read" ? " selected" : ""}>${escape(words.full)}</option><option value="short"${format === "short" ? " selected" : ""}>${escape(words.short)}</option></select></label>${textarea(words.note, "note", "")}</div><div data-translation-available hidden><p>${escape(words.available)}</p><a class="button" data-translation-read>${escape(words.read)}</a></div><button class="workflow-submit" type="submit">${escape(submitLabels[lang])}</button><p class="workflow-note" data-translation-mail-note>${escape(ScriptaContributionBridge.note(lang))}</p><p class="workflow-status" data-workflow-status aria-live="polite"></p></form>${bookContext(book, lang, { ...text[lang], back: words.back })}</section>`;
    const form = root.querySelector("[data-translation-form]");
    restoreDraft(form);
    prepareContributionForm(form,lang);
    const update = () => {
      const data = new FormData(form);
      const selected = data.get("target");
      const selectedFormat = data.get("format");
      const present = reading.available(book, selected, selectedFormat);
      form.querySelector("[data-translation-available]").hidden = !present;
      form.querySelector('[type="submit"]').hidden = present;
      form.querySelector("[data-translation-mail-note]").hidden = present;
      form.querySelector(".inline-contribution-agreement").hidden = present;
      const availableUrl = present ? reading.readingUrl(book, selected, selectedFormat, lang, new URL("../", location.href)) : null;
      if (availableUrl) form.querySelector("[data-translation-read]").href = availableUrl.href;
      else form.querySelector("[data-translation-read]").removeAttribute("href");
      const url = new URL(location.href);
      url.searchParams.set("target", selected);
      url.searchParams.set("format", selectedFormat);
      history.replaceState({}, "", url);
    };
    form.querySelectorAll("select").forEach((select) => select.addEventListener("change", update));
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!form.reportValidity()) return;
      const data = new FormData(form);
      if (reading.available(book, data.get("target"), data.get("format"))) { update(); return; }
      submitContribution(`ScriptaHub translation request: ${book.title.en}`, [`Book ID: ${book.id}`, `Target language: ${data.get("target")}`, `Reading format: ${data.get("format")}`, `Source edition: ${book.currentEdition || "current"}`, `Note: ${data.get("note") || ""}`], lang, form);
    });
    update();
  }

  function render(lang = language()) {
    const page = document.body.dataset.workflowPage;
    root.toggleAttribute('data-revision-workflow', page === 'feedback' && !document.body.dataset.animationBook);
    document.body.toggleAttribute("data-book-workflow", ["feedback","editions","contributors","translate","fork","animation-request","agreement"].includes(page));
    if (page === "agreement") renderAgreement(lang);
    else if (page === "animation-request" || document.body.dataset.animationBook) renderFeedback(lang, true);
    else if (page === "contributors") void renderCollaborators(lang);
    else if (page === "fork") renderFork(lang);
    else if (page === "translate") renderTranslation(lang);
    else if (page === "create") renderCreate(lang);
    else if (page === "feedback") renderFeedback(lang);
    else renderEditions(lang);
  }

  const initialize = () => {
    document.addEventListener("scriptahub:language", event => render(event.detail.language));
    render();
  };
  if (!directory || book || document.body.dataset.workflowPage === "create") initialize();
  else import(new URL("assets/catalogue-client.js", siteRoot))
    .then(({ catalogue }) => catalogue("book", { directory }))
    .then(result => { book = result.book; })
    .catch(error => console.error(error))
    .finally(initialize);
})();
